import { BATCH_SIZE, buildFreshSession, buildWorkloadEntries } from '../src/lib/session'
import { generatePoContent, parsePoFile } from '../src/lib/po-parser'

function makePo(msgids: string[], translated: Record<string, string> = {}, opts?: { fuzzy?: string[]; obsolete?: Array<{ msgid: string; msgstr: string }> }): string {
  const lines: string[] = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '"Language: my\\n"', '']
  for (const msgid of msgids) {
    if (opts?.fuzzy?.includes(msgid)) lines.push('#, fuzzy')
    lines.push(`msgid "${msgid}"`)
    lines.push(`msgstr "${translated[msgid] ?? ''}"`)
    lines.push('')
  }
  for (const ob of opts?.obsolete || []) {
    lines.push(`#~ msgid "${ob.msgid}"`)
    lines.push(`#~ msgstr "${ob.msgstr}"`)
    lines.push('')
  }
  return lines.join('\n')
}

function mergeConfirmedIntoOriginal(originalEntries: any[], confirmedWorkload: any[]) {
  const confirmedByIndex = new Map(confirmedWorkload.map(e => [e.index, e]))
  return originalEntries.map((original: any) => {
    const confirmed = confirmedByIndex.get(original.index)
    if (confirmed) {
      return {
        ...original,
        msgstr: confirmed.msgstr ?? original.msgstr ?? '',
        msgstr_plural: confirmed.msgstr_plural ?? original.msgstr_plural,
        status: 'confirmed',
      }
    }
    // Unconfirmed entries remain exactly as original.
    return { ...original }
  })
}

describe('real PO resumability round-trip (file-based)', () => {
  it('supports 100 -> confirm 30 -> export -> 70 -> confirm 20 -> export -> 50', () => {
    // Round 0: original PO has 100 untranslated.
    const msgids = Array.from({ length: 100 }, (_, i) => `String ${i + 1}`)
    const originalPo = makePo(msgids)
    const parsed1 = parsePoFile(originalPo, 'colord.po')

    const session1 = buildFreshSession(parsed1.all_entries as any, parsed1.filename, new Date('2026-12-20T22:00:00Z'), 'session-1')
    expect(session1.sessionId).toBe('session-1')
    expect(session1.entries).toHaveLength(100)
    expect(session1.currentBatch).toBe(0)
    expect(Math.ceil(session1.entries.length / BATCH_SIZE)).toBe(10)

    // Confirm 30 (first 30 workload entries).
    for (let i = 0; i < 30; i++) {
      session1.entries[i].status = 'confirmed' as any
      session1.entries[i].msgstr = `T ${i + 1}`
    }
    const confirmed1 = session1.entries.filter(e => e.status === 'confirmed')
    expect(confirmed1).toHaveLength(30)

    // Export complete PO (merge confirmed into full original).
    const merged1 = mergeConfirmedIntoOriginal(parsed1.all_entries as any, confirmed1 as any)
    const exported1 = generatePoContent(merged1 as any, parsed1.po_headers, { orderedBlocks: parsed1.ordered_blocks })

    // Round 2: upload exported PO as new session.
    const parsed2 = parsePoFile(exported1, 'colord-my-20261220-220000.po')
    const session2 = buildFreshSession(parsed2.all_entries as any, parsed2.filename, new Date('2026-12-21T22:00:00Z'), 'session-2')
    expect(session2.sessionId).toBe('session-2')
    expect(session2.sessionId).not.toBe(session1.sessionId)
    expect(session2.entries).toHaveLength(70)
    expect(session2.currentBatch).toBe(0)
    expect(Math.ceil(session2.entries.length / BATCH_SIZE)).toBe(7)
    // No previous session counters/state leakage.
    expect(session2.initialConfirmedCount).toBe(0)
    expect(session2.entries.every(e => e.status === 'pending')).toBe(true)

    // Confirm 20 more.
    for (let i = 0; i < 20; i++) {
      session2.entries[i].status = 'confirmed' as any
      session2.entries[i].msgstr = `T round2 ${i + 1}`
    }
    const confirmed2 = session2.entries.filter(e => e.status === 'confirmed')
    expect(confirmed2).toHaveLength(20)

    const merged2 = mergeConfirmedIntoOriginal(parsed2.all_entries as any, confirmed2 as any)
    const exported2 = generatePoContent(merged2 as any, parsed2.po_headers, { orderedBlocks: parsed2.ordered_blocks })

    // Round 3: upload again.
    const parsed3 = parsePoFile(exported2, 'colord-my-20261221-220000.po')
    const session3 = buildFreshSession(parsed3.all_entries as any, parsed3.filename, new Date('2026-12-22T22:00:00Z'), 'session-3')
    expect(session3.sessionId).toBe('session-3')
    expect(session3.sessionId).not.toBe(session2.sessionId)
    expect(session3.entries).toHaveLength(50)
    expect(session3.currentBatch).toBe(0)
    expect(Math.ceil(session3.entries.length / BATCH_SIZE)).toBe(5)
    expect(session3.initialConfirmedCount).toBe(0)

    // Verify no duplicates/skips in remaining workload.
    const remainingMsgids = session3.entries.map(e => e.msgid)
    expect(new Set(remainingMsgids).size).toBe(50)
    // The 50 remaining should be the last 50 from original (first 30 + next 20 confirmed).
    expect(remainingMsgids).toEqual(msgids.slice(50))

    // Exported PO still contains all 100 original entries.
    expect(parsed3.all_entries).toHaveLength(100)
  })

  it('re-uploading same file yields same workload; newer exported file yields reduced workload', () => {
    const msgids = Array.from({ length: 10 }, (_, i) => `S${i}`)
    const po = makePo(msgids)
    const p1 = parsePoFile(po, 'a.po')
    const p2 = parsePoFile(po, 'a.po')
    const s1 = buildFreshSession(p1.all_entries as any, 'a.po', new Date('2026-01-01T00:00:00Z'), 's1')
    const s2 = buildFreshSession(p2.all_entries as any, 'a.po', new Date('2026-01-01T00:00:00Z'), 's2')
    expect(s1.entries.map(e => e.msgid)).toEqual(s2.entries.map(e => e.msgid))
    expect(s1.entries).toHaveLength(10)

    s1.entries[0].status = 'confirmed' as any; s1.entries[0].msgstr = 'X'
    const merged = mergeConfirmedIntoOriginal(p1.all_entries as any, [s1.entries[0]] as any)
    const exported = generatePoContent(merged as any, p1.po_headers)
    const p3 = parsePoFile(exported, 'a.po')
    const s3 = buildFreshSession(p3.all_entries as any, 'a.po', new Date('2026-01-01T00:00:00Z'), 's3')
    expect(s3.entries).toHaveLength(9)
  })

  it('preserves unconfirmed fuzzy original form and does not export unconfirmed drafts', () => {
    const po = makePo(['A', 'B'], { A: 'Old A' }, { fuzzy: ['A'], obsolete: [{ msgid: 'Obsolete', msgstr: 'Old obs' }] })
    const parsed = parsePoFile(po, 'f.po')
    const session = buildFreshSession(parsed.all_entries as any, 'f.po')
    expect(session.entries.map(e => e.msgid)).toEqual(['A', 'B']) // A fuzzy + B empty

    // Simulate AI draft on A but not confirmed.
    session.entries[0].msgstr = 'DRAFT SHOULD NOT EXPORT'
    session.entries[0].status = 'reviewing' as any

    const merged = mergeConfirmedIntoOriginal(parsed.all_entries as any, session.entries.filter(e => e.status === 'confirmed') as any)
    const out = generatePoContent(merged as any, parsed.po_headers, { orderedBlocks: parsed.ordered_blocks })

    // Original fuzzy entry preserved unchanged.
    expect(out).toContain('#, fuzzy')
    expect(out).toContain('msgid "A"')
    expect(out).toContain('msgstr "Old A"')
    expect(out).not.toContain('DRAFT SHOULD NOT EXPORT')
    // Obsolete preserved.
    expect(out).toContain('#~ msgid "Obsolete"')
  })
})

describe('batch-size matrix', () => {
  const cases: Array<[number, number]> = [
    [100, 10],
    [86, 9],
    [70, 7],
    [50, 5],
    [20, 2],
    [10, 1],
    [6, 1],
    [1, 1],
    [0, 0],
  ]

  test.each(cases)('workload %i => %i batches', (count, expectedBatches) => {
    const msgids = Array.from({ length: count }, (_, i) => `M${i}`)
    const po = makePo(msgids)
    const parsed = parsePoFile(po, 'm.po')
    const session = buildFreshSession(parsed.all_entries as any, 'm.po')
    expect(session.entries).toHaveLength(count)
    const batches = Math.ceil(session.entries.length / BATCH_SIZE)
    expect(batches).toBe(expectedBatches)

    // No duplicates/skips.
    const ids = session.entries.map(e => e.msgid)
    expect(new Set(ids).size).toBe(count)
    expect(ids).toEqual(msgids)

    // Final partial batch size.
    if (count > 0) {
      const lastBatchSize = session.entries.slice((expectedBatches - 1) * BATCH_SIZE, expectedBatches * BATCH_SIZE).length
      const expectedLast = count % BATCH_SIZE === 0 ? BATCH_SIZE : count % BATCH_SIZE
      expect(lastBatchSize).toBe(expectedLast)
    }
  })
})
