/** @jest-environment node */

import { generatePoContent, getPluralFormsCount, parsePoFile } from '../src/lib/po-parser'
import {
  applyDraftTranslations,
  applyManualPluralTranslation,
  buildSessionEntries,
  entryHasCompleteTranslation,
} from '../src/lib/session'
import { partitionExportEntries } from '../src/lib/export-gate'
import { collectTranslationIssues, validateBatchResponse } from '../src/lib/translate'

describe('PO plural workflow (end-to-end)', () => {
  const pluralPo = `msgid ""\nmsgstr ""\n"Language: my\\n"\n"Plural-Forms: nplurals=2; plural=(n != 1);\\n"\n\nmsgid "%d file"\nmsgid_plural "%d files"\nmsgstr[0] ""\nmsgstr[1] ""\n`

  it('uses msgstr_plural length when Plural-Forms header is missing', () => {
    expect(getPluralFormsCount({}, { msgid_plural: '%d files', msgstr_plural: ['', ''] })).toBe(2)
  })

  it('parses plural metadata and determines nplurals from header', () => {
    const parsed = parsePoFile(pluralPo, 'files.po')
    expect(parsed.all_entries).toHaveLength(1)
    const entry = parsed.all_entries[0]
    expect(entry.msgid_plural).toBe('%d files')
    expect(entry.msgstr_plural).toEqual(['', ''])
    expect(getPluralFormsCount(parsed.po_headers, entry)).toBe(2)
  })

  it('applies AI draft plural forms to all required forms', () => {
    const parsed = parsePoFile(pluralPo, 'files.po')
    const entries = buildSessionEntries(parsed.all_entries)
    expect(entries[0].status).toBe('pending')

    const draft = new Map<number, string | { msgstr: string; msgstr_plural?: string[] }>([
      [0, { msgstr: '%d ဖိုင်', msgstr_plural: ['%d ဖိုင်', '%d ဖိုင်များ'] }],
    ])

    const next = applyDraftTranslations(entries, draft)
    expect(next[0].status).toBe('reviewing')
    expect(next[0].msgstr).toBe('%d ဖိုင်')
    expect(next[0].msgstr_plural).toEqual(['%d ဖိုင်', '%d ဖိုင်များ'])
    expect(entryHasCompleteTranslation(next[0])).toBe(true)
  })

  it('keeps incomplete plural drafts pending, unconfirmable and unexportable', () => {
    const parsed = parsePoFile(pluralPo, 'files.po')
    const entries = buildSessionEntries(parsed.all_entries)
    const next = applyDraftTranslations(entries, new Map([[0, { msgstr: '%d ဖိုင်', msgstr_plural: ['%d ဖိုင်', ''] }]]))

    expect(next[0].status).toBe('pending')
    expect(next[0].msgstr).toBe('')
    expect(next[0].msgstr_plural).toEqual(['', ''])
    expect(entryHasCompleteTranslation(next[0])).toBe(false)

    const partition = partitionExportEntries([{ ...next[0], status: 'confirmed' } as never])
    expect(partition.confirmed).toHaveLength(0)
    expect(partition.confirmedEmpty).toHaveLength(1)
  })

  it('validates plural AI response and preserves plural forms', () => {
    const result = validateBatchResponse(
      [{ index: 0, translated: '%d ဖိုင်', translated_plural: ['%d ဖိုင်', '%d ဖိုင်များ'] }],
      [0],
    )
    expect(result.ok).toBe(true)
    expect(result.translationMap?.get(0)).toEqual({
      msgstr: '%d ဖိုင်',
      msgstr_plural: ['%d ဖိုင်', '%d ဖိုင်များ'],
    })
  })

  it('flags plural QA/format issues per form', () => {
    const issues = collectTranslationIssues(
      [{ index: 0, msgid: '%d file', msgid_plural: '%d files' }],
      new Map([[0, { msgstr: '%d ဖိုင်', msgstr_plural: ['%d ဖိုင်', 'ဖိုင်များ'] }]]),
      'my',
    )
    expect(issues[0]).toContain('Form 1')
    expect(issues[0]).toContain('%d')
  })

  it('manual plural-form edits can complete a pending plural entry', () => {
    const parsed = parsePoFile(pluralPo, 'files.po')
    const entries = buildSessionEntries(parsed.all_entries)
    const edited = applyManualPluralTranslation(
      applyManualPluralTranslation(entries, 0, 0, '%d ဖိုင်'),
      0,
      1,
      '%d ဖိုင်များ',
    )
    expect(edited[0].msgstr_plural).toEqual(['%d ဖိုင်', '%d ဖိုင်များ'])
    expect(edited[0].msgstr).toBe('%d ဖိုင်')
    expect(edited[0].status).toBe('reviewing')
    expect(entryHasCompleteTranslation(edited[0])).toBe(true)
  })

  it('exports plural msgstr forms in generated PO', () => {
    const parsed = parsePoFile(pluralPo, 'files.po')
    const entries = buildSessionEntries(parsed.all_entries)
    const done = applyDraftTranslations(entries, new Map([[0, { msgstr: '%d ဖိုင်', msgstr_plural: ['%d ဖိုင်', '%d ဖိုင်များ'] }]]))
    const po = generatePoContent([{
      index: 0,
      msgid: done[0].msgid,
      msgid_plural: done[0].msgid_plural,
      msgstr: done[0].msgstr,
      msgstr_plural: done[0].msgstr_plural,
      flags: [],
      occurrences: [],
    }], { 'Plural-Forms': 'nplurals=2; plural=(n != 1);' })
    expect(po).toContain('msgid_plural "%d files"')
    expect(po).toContain('msgstr[0] "%d ဖိုင်"')
    expect(po).toContain('msgstr[1] "%d ဖိုင်များ"')
  })
})
