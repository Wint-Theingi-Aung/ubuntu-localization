import { NextRequest, NextResponse } from 'next/server'
import { parsePoFile } from '@/lib/po-parser'
import { checkRequestRateLimit, isSupportedTranslationLang, rateLimitResponse } from '@/lib/api-guard'

const MAX_FILE_SIZE = 50 * 1024 * 1024 // 50MB

export async function POST(request: NextRequest) {
  try {
    const rate = checkRequestRateLimit(request, {
      scope: 'upload',
      limit: 20,
      windowMs: 60_000,
    })
    if (!rate.ok) {
      const limited = rateLimitResponse(rate.resetAt)
      return NextResponse.json(limited.body, { status: limited.status, headers: limited.headers })
    }

    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const targetLang = formData.get('target_lang') as string || 'my'

    if (!isSupportedTranslationLang(targetLang)) {
      return NextResponse.json(
        { error: `Unsupported language code "${String(targetLang)}". Supported: my, shn, mnw, ksw.` },
        { status: 400 }
      )
    }

    // Validate file presence
    if (!file || !file.name) {
      return NextResponse.json(
        { error: 'No file selected. Please choose a .po file to upload.' },
        { status: 400 }
      )
    }

    // Validate file type
    if (!file.name.endsWith('.po')) {
      return NextResponse.json(
        { error: 'Only .po files are supported.' },
        { status: 400 }
      )
    }

    // Validate file size
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `File too large. Maximum size is ${MAX_FILE_SIZE / (1024 * 1024)} MB.` },
        { status: 400 }
      )
    }

    // Read and parse
    const content = await file.text()
    const parsed = parsePoFile(content, file.name)

    // Detect language from headers or use target
    const langCode = targetLang

    // Return parsed data
    return NextResponse.json({
      filename: file.name,
      language_code: langCode,
      metadata: parsed.metadata,
      entries: parsed.untranslated.map(e => ({
        index: e.index,
        msgid: e.msgid,
        msgid_plural: e.msgid_plural,
        msgstr: '',
        msgstr_plural: e.msgstr_plural?.map(() => ''),
        msgctxt: e.msgctxt,
        flags: e.flags,
        occurrences: e.occurrences,
        tcomment: e.tcomment,
        translatorComments: e.translatorComments,
        previousComments: e.previousComments,
        status: 'pending',
      })),
      all_entries: parsed.all_entries.map(e => ({
        index: e.index,
        msgid: e.msgid,
        msgid_plural: e.msgid_plural,
        msgstr: e.msgstr,
        msgstr_plural: e.msgstr_plural,
        msgctxt: e.msgctxt,
        flags: e.flags,
        occurrences: e.occurrences,
        tcomment: e.tcomment,
        translatorComments: e.translatorComments,
        previousComments: e.previousComments,
      })),
      po_headers: parsed.po_headers,
      ordered_blocks: parsed.ordered_blocks || [],
    })
  } catch (error) {
    console.error('Upload error:', error)
    return NextResponse.json(
      { error: `Failed to parse .po file: ${error instanceof Error ? error.message : 'Unknown error'}` },
      { status: 500 }
    )
  }
}
