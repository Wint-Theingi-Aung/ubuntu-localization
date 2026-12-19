import { NextRequest, NextResponse } from 'next/server'
import { generatePoContent } from '@/lib/po-parser'
import { describeTranslationIssues } from '@/lib/translate'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { entries, language_code, filename, po_headers } = body

    if (!entries || !Array.isArray(entries)) {
      return NextResponse.json(
        { error: 'No entries provided for export.' },
        { status: 400 }
      )
    }

    // Validate placeholders and protected technical tokens before writing.
    // A translation that dropped %s, en_US or a tag is not exported as-is.
    const mismatchIndices = new Set<number>()
    for (const entry of entries) {
      if (entry.msgstr && entry.msgid) {
        if (describeTranslationIssues(entry.msgid, entry.msgstr, language_code)) {
          mismatchIndices.add(entry.index)
        }
      }
    }

    // Clear msgstr on entries with mismatches so they remain untranslated
    if (mismatchIndices.size > 0) {
      for (const entry of entries) {
        if (mismatchIndices.has(entry.index)) {
          entry.msgstr = ''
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

    // Generate .po content — preserve entry metadata from upload
    const poContent = generatePoContent(
      entries.map((e: any) => ({
        index: e.index,
        msgid: e.msgid,
        msgstr: e.msgstr,
        msgctxt: e.msgctxt || undefined,
        flags: e.flags || [],
        occurrences: e.occurrences || [],
        tcomment: e.tcomment || undefined,
      })),
      headers
    )

    // Build timestamped filename
    const now = new Date()
    const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
    // Strip .po/.pot extension and any existing timestamp suffixes (e.g. -2026-09-24-230125)
    const baseName = (filename || 'messages.po')
      .replace(/\.pot?$/, '')
      .replace(/-\d{4}-\d{2}-\d{2}-\d{6}/g, '')

    // Return as downloadable file
    return new NextResponse(poContent, {
      headers: {
        'Content-Type': 'text/x-gettext-translation; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}-${ts}.po"`,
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
