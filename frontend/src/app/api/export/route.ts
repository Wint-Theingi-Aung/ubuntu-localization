import { NextRequest, NextResponse } from 'next/server'
import { generatePoContent } from '@/lib/po-parser'
import { describeEntryTranslationIssues } from '@/lib/translate'
import { partitionExportEntries, validateExportRequest } from '@/lib/export-gate'
import { checkRequestRateLimit, isSupportedTranslationLang, rateLimitResponse } from '@/lib/api-guard'

export async function POST(request: NextRequest) {
  try {
    const rate = checkRequestRateLimit(request, {
      scope: 'export',
      limit: 30,
      windowMs: 60_000,
    })
    if (!rate.ok) {
      const limited = rateLimitResponse(rate.resetAt)
      return NextResponse.json(limited.body, { status: limited.status, headers: limited.headers })
    }

    const body = await request.json()

    // Server-side gate: the request must carry an explicit review
    // acknowledgement, and only entries marked `confirmed` may be exported.
    const validation = validateExportRequest(body)
    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.error },
        { status: 400 }
      )
    }

    const { language_code, filename, po_headers, ordered_blocks } = body
    if (language_code !== undefined && !isSupportedTranslationLang(language_code)) {
      return NextResponse.json(
        { error: `Unsupported language code "${String(language_code)}". Supported: my, shn, mnw, ksw.` },
        { status: 400 }
      )
    }
    const partition = partitionExportEntries(validation.entries)

    if (partition.confirmed.length === 0) {
      return NextResponse.json(
        { error: 'No confirmed translations to export.' },
        { status: 400 }
      )
    }

    const entries = partition.confirmed

    // Validate placeholders and protected technical tokens before writing.
    // A translation that dropped %s, en_US or a tag is not exported as-is.
    const mismatchIndices = new Set<number>()
    for (const entry of entries) {
      if (entry.msgid && describeEntryTranslationIssues(entry, language_code)) {
        mismatchIndices.add(entry.index)
      }
    }

    // Clear msgstr on entries with mismatches so they remain untranslated
    if (mismatchIndices.size > 0) {
      for (const entry of entries) {
        if (mismatchIndices.has(entry.index)) {
          entry.msgstr = ''
          if (Array.isArray(entry.msgstr_plural)) {
            entry.msgstr_plural = entry.msgstr_plural.map(() => '')
          }
        }
      }
    }

    // Preserve original headers from uploaded file, fall back to defaults
    const defaultHeaders: Record<string, string> = {
      'Project-Id-Version': 'Ubuntu',
      'Report-Msgid-Bugs-To': '',
      'POT-Creation-Date': new Date().toISOString(),
      'PO-Revision-Date': new Date().toISOString(),
      'Last-Translator': 'Ubuntu Localization Tool',
      'Language': language_code || 'my',
      'MIME-Version': '1.0',
      'Content-Type': 'text/plain; charset=UTF-8',
      'Content-Transfer-Encoding': '8bit',
    }
    const headers: Record<string, string> = { ...defaultHeaders, ...(po_headers || {}) }

    // Generate .po content — preserve entry metadata and obsolete blocks from upload.
    const poContent = generatePoContent(
      entries.map((e) => ({
        index: e.index,
        msgid: e.msgid,
        msgid_plural: e.msgid_plural,
        msgstr: e.msgstr,
        msgstr_plural: e.msgstr_plural,
        msgctxt: e.msgctxt || undefined,
        flags: e.flags || [],
        occurrences: e.occurrences || [],
        tcomment: e.tcomment || undefined,
        translatorComments: e.translatorComments,
        previousComments: e.previousComments,
        commentOrder: e.commentOrder,
      })),
      headers,
      { orderedBlocks: Array.isArray(ordered_blocks) ? ordered_blocks : undefined }
    )

    // Build timestamped filename
    const now = new Date()
    const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
    // Strip .po/.pot extension and any existing timestamp suffixes (e.g. -2026-09-24-230125)
    const baseName = (filename || 'messages.po')
      .replace(/\.pot?$/, '')
      .replace(/-\d{4}-\d{2}-\d{2}-\d{6}/g, '')

    const exportedCount = entries.filter(e =>
      Array.isArray(e.msgstr_plural)
        ? e.msgstr_plural.length > 0 && e.msgstr_plural.every(f => f.trim().length > 0)
        : e.msgstr && e.msgstr.trim().length > 0
    ).length

    // Return as downloadable file
    return new NextResponse(poContent, {
      headers: {
        'Content-Type': 'text/x-gettext-translation; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}-${ts}.po"`,
        'X-Export-Total': String(partition.confirmed.length + partition.reviewing.length + partition.pending.length + partition.confirmedEmpty.length + partition.unconfirmed.length),
        'X-Export-Exported': String(exportedCount),
        'X-Export-Excluded': String(partition.reviewing.length + partition.pending.length + partition.confirmedEmpty.length + partition.unconfirmed.length),
      },
    })
  } catch (error) {
    console.error('Export error:', error)
    return NextResponse.json(
      { error: 'Failed to generate .po file' },
      { status: 500 }
    )
  }
}
