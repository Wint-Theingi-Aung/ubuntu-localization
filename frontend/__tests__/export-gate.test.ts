/**
 * Export gate — only explicitly confirmed translations may be exported, and
 * the server enforces the review acknowledgement itself.
 */

import {
  buildExportPreflight,
  computeExportCompletion,
  partitionExportEntries,
  validateExportRequest,
  type ExportableEntry,
} from '../src/lib/export-gate'

const confirmed = (index: number, msgstr = 'မင်္ဂလာပါ'): ExportableEntry => ({
  index,
  msgid: `Confirmed ${index}`,
  msgstr,
  status: 'confirmed',
})

const reviewing = (index: number): ExportableEntry => ({
  index,
  msgid: `Reviewing ${index}`,
  msgstr: 'ဘာသာပြန်',
  status: 'reviewing',
})

const pending = (index: number): ExportableEntry => ({
  index,
  msgid: `Pending ${index}`,
  msgstr: '',
  status: 'pending',
})

describe('partitionExportEntries', () => {
  it('exports 1 confirmed and excludes 9 reviewing', () => {
    const entries = [confirmed(0), ...Array.from({ length: 9 }, (_, i) => reviewing(i + 1))]
    const part = partitionExportEntries(entries)
    expect(part.confirmed).toHaveLength(1)
    expect(part.confirmed[0].index).toBe(0)
    expect(part.reviewing).toHaveLength(9)
    expect(part.pending).toHaveLength(0)
  })

  it('never treats a confirmed entry with empty text as exportable', () => {
    const part = partitionExportEntries([confirmed(0, '   ')])
    expect(part.confirmed).toHaveLength(0)
    expect(part.confirmedEmpty).toHaveLength(1)
  })

  it('treats missing or unknown statuses as unconfirmed', () => {
    const part = partitionExportEntries([
      { index: 0, msgid: 'A', msgstr: 'ခ' },
      { index: 1, msgid: 'B', msgstr: 'ဂ', status: 'exported' },
    ])
    expect(part.confirmed).toHaveLength(0)
    expect(part.unconfirmed).toHaveLength(2)
  })
})

describe('buildExportPreflight', () => {
  it('summarises confirmed vs excluded entries', () => {
    const entries = [confirmed(0), reviewing(1), pending(2)]
    expect(buildExportPreflight(entries)).toEqual({
      total: 3,
      confirmed: 1,
      excluded: 2,
      reviewing: 1,
      pending: 1,
      otherUnconfirmed: 0,
      canExport: true,
    })
  })

  it('reports cannot export when nothing is confirmed', () => {
    expect(buildExportPreflight([reviewing(0), pending(1)]).canExport).toBe(false)
  })
})

describe('validateExportRequest', () => {
  it('requires an explicit review acknowledgement', () => {
    expect(validateExportRequest({ entries: [confirmed(0)] })).toEqual({
      ok: false,
      error: 'Explicit review confirmation is required before export.',
    })
    expect(validateExportRequest({ entries: [confirmed(0)], confirmed: false }).ok).toBe(false)
  })

  it('accepts only boolean true as acknowledgement', () => {
    expect(validateExportRequest({ entries: [confirmed(0)], confirmed: true }).ok).toBe(true)
    expect(validateExportRequest({ entries: [confirmed(0)], confirmed: 'true' }).ok).toBe(false)
  })
})

describe('computeExportCompletion', () => {
  it('calculates completion from full exported file totals', () => {
    expect(computeExportCompletion(70, 111)).toBe(63)
  })

  it('returns 0 for empty files', () => {
    expect(computeExportCompletion(0, 0)).toBe(0)
    expect(computeExportCompletion(5, 0)).toBe(0)
  })

  it('caps at 100% by correct bounds (confirmed cannot exceed total)', () => {
    expect(computeExportCompletion(111, 111)).toBe(100)
    expect(computeExportCompletion(200, 111)).toBe(100)
  })

  it('handles partial/zero exports', () => {
    expect(computeExportCompletion(0, 111)).toBe(0)
    expect(computeExportCompletion(1, 3)).toBe(33)
  })
})

describe('POST /api/export', () => {
  type Route = typeof import('../src/app/api/export/route')
  let POST: Route['POST']

  beforeAll(async () => {
    ;({ POST } = await import('../src/app/api/export/route'))
  })

  function call(body: unknown) {
    return POST({ json: async () => body } as never)
  }

  it('exports the full PO but only applies confirmed translations (unconfirmed remain untranslated)', async () => {
    const entries = [confirmed(0), ...Array.from({ length: 9 }, (_, i) => reviewing(i + 1))]
    // Client sends full merged set: confirmed has translation, reviewing entries remain untranslated.
    const merged = entries.map(e => e.status === 'confirmed' ? e : { ...e, msgstr: '', status: 'pending' })
    const res = await call({
      entries: merged,
      confirmed: true,
      language_code: 'my',
      filename: 'messages.po',
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('X-Export-Exported')).toBe('1')
    expect(res.headers.get('X-Export-Excluded')).toBe('9')

    const po = await res.text()
    expect(po).toContain('msgid "Confirmed 0"')
    expect(po).toContain('msgstr "မင်္ဂလာပါ"')
    // Unconfirmed entries are still present in file (no data loss) but untranslated.
    expect(po).toContain('msgid "Reviewing 1"')
    expect(po).toContain('msgid "Reviewing 9"')
    // Their draft translations must not be exported.
    expect(po).not.toContain('msgstr "ဘာသာပြန်"')
  })

  it('requires explicit review even when every entry is already confirmed', async () => {
    // Uploading a fully translated file marks entries confirmed, but the
    // request still has to carry the explicit review acknowledgement.
    const entries = [confirmed(0), confirmed(1)]
    const res = await call({ entries, language_code: 'my', filename: 'messages.po' })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({
      error: 'Explicit review confirmation is required before export.',
    })
  })

  it('rejects unreviewed translations that try to bypass the server gate', async () => {
    const entries = [reviewing(0), reviewing(1), pending(2)]
    const res = await call({
      entries,
      confirmed: true,
      language_code: 'my',
      filename: 'messages.po',
    })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({
      error: 'No confirmed translations to export.',
    })
  })

  it('reports full-file totals and excludes unconfirmed/mismatched from exported count', async () => {
    const entries = [
      { index: 0, msgid: 'Hello %s', msgstr: 'မင်္ဂလာပါ %s', status: 'confirmed' }, // exported
      { index: 1, msgid: 'World %s', msgstr: 'ကမ္ဘာ', status: 'confirmed' }, // mismatch -> excluded
      { index: 2, msgid: 'Bye', msgstr: '', status: 'pending' }, // unconfirmed
    ]
    const res = await call({
      entries,
      confirmed: true,
      language_code: 'my',
      filename: 'messages.po',
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('X-Export-Total')).toBe('3')
    expect(res.headers.get('X-Export-Exported')).toBe('1')
    expect(res.headers.get('X-Export-Excluded')).toBe('2')
  })

  it('rejects entries with no status field at all', async () => {
    const entries = [{ index: 0, msgid: 'Confirmed 0', msgstr: 'မင်္ဂလာပါ' }]
    const res = await call({
      entries,
      confirmed: true,
      language_code: 'my',
      filename: 'messages.po',
    })
    expect(res.status).toBe(400)
  })

  it('rejects a missing entries array', async () => {
    const res = await call({ confirmed: true })
    expect(res.status).toBe(400)
  })
})

export {}
