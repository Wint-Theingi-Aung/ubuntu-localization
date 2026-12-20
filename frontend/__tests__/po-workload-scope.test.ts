import { buildFreshSession, buildWorkloadEntries, BATCH_SIZE } from '../src/lib/session'
import { generatePoContent, parsePoFile } from '../src/lib/po-parser'

function makePo(entries: Array<{ msgid: string; msgstr?: string; fuzzy?: boolean; obsolete?: boolean }>): string {
  const lines: string[] = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '']
  for (const e of entries) {
    if ((e as any).obsolete) {
      lines.push(`#~ msgid "${e.msgid}"`)
      lines.push(`#~ msgstr "${e.msgstr || ''}"`)
      lines.push('')
      continue
    }
    if (e.fuzzy) lines.push('#, fuzzy')
    lines.push(`msgid "${e.msgid}"`)
    lines.push(`msgstr "${e.msgstr || ''}"`)
    lines.push('')
  }
  return lines.join('\n')
}

describe('PO workload scope, batching and export preservation', () => {
  it('uses only eligible untranslated entries for a 86-string workload', () => {
    // 100 total-like scenario represented as 86 untranslated + 10 translated
    const uploaded = [
      ...Array.from({ length: 10 }, (_, i) => ({ index: i, msgid: `Translated ${i}`, msgstr: `T ${i}`, flags: [] as string[], occurrences: [], tcomment: '' })),
      ...Array.from({ length: 86 }, (_, i) => ({ index: 10 + i, msgid: `Untranslated ${i}`, msgstr: '', flags: [] as string[], occurrences: [], tcomment: '' })),
    ]

    const session = buildFreshSession(uploaded as any, 'colord.po')
    expect(session.entries).toHaveLength(86)
    expect(session.entries.every(e => e.status === 'pending')).toBe(true)
    expect(session.initialConfirmedCount).toBe(0)

    // Batch pagination: 10 per batch, last 6
    const total = session.entries.length
    const batchCount = Math.ceil(total / BATCH_SIZE)
    expect(BATCH_SIZE).toBe(10)
    expect(batchCount).toBe(9)
    const sizes = Array.from({ length: batchCount }, (_, b) => {
      const start = b * BATCH_SIZE
      return session.entries.slice(start, start + BATCH_SIZE).length
    })
    expect(sizes).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 6])

    // No duplicates/skips
    const indices = session.entries.map(e => e.index)
    expect(new Set(indices).size).toBe(86)
    expect(indices).toEqual(Array.from({ length: 86 }, (_, i) => 10 + i))
  })

  it('excludes already translated and obsolete entries from workload, preserves them in export', () => {
    const po = `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n\nmsgid "Already"\nmsgstr "Already translated"\n\n#, fuzzy\nmsgid "Needs fix"\nmsgstr "Old"\n\nmsgid "Empty"\nmsgstr ""\n\n#~ msgid "Obsolete"\n#~ msgstr "Old obsolete"\n`
    const parsed = parsePoFile(po, 'colord.po')

    // Obsolete excluded from parsed entries
    expect(parsed.all_entries.map(e => e.msgid)).toEqual(['Already', 'Needs fix', 'Empty'])

    const workload = buildWorkloadEntries(parsed.all_entries as any)
    expect(workload.map(e => e.msgid)).toEqual(['Needs fix', 'Empty'])
    expect(workload.find(e => e.msgid === 'Needs fix')?.msgstr).toBe('') // fuzzy dropped

    // Simulate confirming only "Empty"
    const confirmedByIndex = new Map<number, any>()
    const empty = workload.find(e => e.msgid === 'Empty')!
    confirmedByIndex.set(empty.index, { ...empty, msgstr: 'ဘာသာပြန်', status: 'confirmed' })

    const merged = parsed.all_entries.map(original => {
      const confirmed = confirmedByIndex.get(original.index)
      if (!confirmed) return { ...original }
      return { ...original, msgstr: confirmed.msgstr, status: 'confirmed' }
    })

    const out = generatePoContent(merged as any, parsed.po_headers, { orderedBlocks: parsed.ordered_blocks })
    expect(out).toContain('msgid "Already"')
    expect(out).toContain('msgstr "Already translated"') // preserved
    expect(out).toContain('msgid "Needs fix"')
    // Unconfirmed eligible entry remains in original form (fuzzy msgstr preserved).
    expect(out).toContain('#, fuzzy')
    expect(out).toContain('msgstr "Old"')
    expect(out).toContain('msgid "Empty"')
    expect(out).toContain('msgstr "ဘာသာပြန်"')
    expect(out).toContain('#~ msgid "Obsolete"') // obsolete preserved
  })

  it('completion counts are based on eligible workload only', () => {
    const uploaded = [
      { index: 0, msgid: 'Translated', msgstr: 'OK', flags: [], occurrences: [], tcomment: '' },
      ...Array.from({ length: 5 }, (_, i) => ({ index: i + 1, msgid: `U${i}`, msgstr: '', flags: [] as string[], occurrences: [], tcomment: '' })),
    ]
    const session = buildFreshSession(uploaded as any, 'colord.po')
    expect(session.entries).toHaveLength(5) // only untranslated

    // simulate 3 confirmed, 2 pending
    session.entries[0].status = 'confirmed' as any; session.entries[0].msgstr = 'x'
    session.entries[1].status = 'confirmed' as any; session.entries[1].msgstr = 'x'
    session.entries[2].status = 'confirmed' as any; session.entries[2].msgstr = 'x'
    const confirmed = session.entries.filter(e => e.status === 'confirmed').length
    const unconfirmed = session.entries.length - confirmed
    expect(confirmed).toBe(3)
    expect(unconfirmed).toBe(2)
    expect(confirmed + unconfirmed).toBe(5)
  })
})

describe('export filename and full-PO preservation', () => {
  it('uses provided download_name (original base + timestamp) and keeps full original entries', async () => {
    const { POST } = await import('../src/app/api/export/route')
    const po = `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n\nmsgid "Already"\nmsgstr "အဟောင်း"\n\nmsgid "Todo"\nmsgstr ""\n`
    const parsed = parsePoFile(po, 'colord.po')
    // Merge: confirm Todo only, keep Already as-is.
    const merged = parsed.all_entries.map(e => e.msgid === 'Todo'
      ? { ...e, msgstr: 'အသစ်', status: 'confirmed' }
      : { ...e, status: 'confirmed' })

    const res = await POST({
      json: async () => ({
        entries: merged,
        confirmed: true,
        language_code: 'my',
        filename: 'colord.po',
        download_name: 'colord-20261220-223000.po',
        po_headers: parsed.po_headers,
        ordered_blocks: parsed.ordered_blocks,
      }),
    } as any)

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toContain('colord-20261220-223000.po')
    const body = await res.text()
    expect(body).toContain('msgid "Already"')
    expect(body).toContain('msgstr "အဟောင်း"')
    expect(body).toContain('msgid "Todo"')
    expect(body).toContain('msgstr "အသစ်"')
  })
})
