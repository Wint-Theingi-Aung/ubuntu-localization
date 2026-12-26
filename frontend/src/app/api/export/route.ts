import { NextRequest, NextResponse } from 'next/server'
import { generatePoContent } from '@/lib/po-parser'
import { describeEntryTranslationIssues } from '@/lib/translate'
import { partitionExportEntries, validateExportRequest } from '@/lib/export-gate'
import { checkRequestRateLimit, isSupportedTranslationLang, rateLimitResponse } from '@/lib/api-guard'
import { sanitizePoFilename, buildDownloadFilename } from '@/lib/session'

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

    const { language_code, filename, po_headers, ordered_blocks, download_name } = body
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

    // Export the full merged PO entry set (original + confirmed workload merges).
    // Do not drop non-workload/original entries.
    const entries = validation.entries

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

    // Count only translatable entries (exclude empty msgid/header) for totals.
    const isTranslatableEntry = (e: { msgid?: string }) => e.msgid !== ''
    const totalEligible = entries.filter(isTranslatableEntry).length
    // Count only confirmed entries that remain exportable (mismatched ones were cleared/excluded).
    const exportedCount = partition.confirmed.filter(e => isTranslatableEntry(e) && !mismatchIndices.has(e.index)).length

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

    const safeOriginal = sanitizePoFilename(typeof filename === 'string' ? filename : 'messages.po')
    const safeDownload = typeof download_name === 'string' && download_name.trim()
      ? sanitizePoFilename(download_name)
      : buildDownloadFilename(safeOriginal, new Date(), typeof language_code === 'string' ? language_code : undefined)

    // Return as downloadable file
    return new NextResponse(poContent, {
      headers: {
        'Content-Type': 'text/x-gettext-translation; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeDownload}"`,
        'X-Export-Total': String(totalEligible),
        'X-Export-Exported': String(exportedCount),
        'X-Export-Excluded': String(Math.max(0, totalEligible - exportedCount)),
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
