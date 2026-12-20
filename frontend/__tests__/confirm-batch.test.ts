import { BATCH_SIZE, confirmBatchEntries } from '../src/lib/session'

function e(index: number, status: 'pending'|'reviewing'|'confirmed', msgstr: string) {
  return { index, msgid: `S${index}`, msgstr, status, flags: [], occurrences: [] as string[] }
}

describe('confirmBatchEntries (bulk confirm current batch)', () => {
  it('confirms all eligible reviewing entries in current batch and leaves others unchanged', () => {
    const entries = [
      e(0,'reviewing','A'), e(1,'reviewing','B'), e(2,'reviewing','C'), // batch 0
      e(10,'reviewing','X'), // batch 1 (by index position in array is irrelevant; logic uses index range)
    ] as any
    const next = confirmBatchEntries(entries, 0, {}, BATCH_SIZE)
    expect(next[0].status).toBe('confirmed')
    expect(next[1].status).toBe('confirmed')
    expect(next[2].status).toBe('confirmed')
    // index 10 is outside batch 0 (0-9)
    expect(next[3].status).toBe('reviewing')
  })

  it('does not confirm empty or invalid (format error) translations', () => {
    const entries = [e(0,'reviewing','ok'), e(1,'reviewing',''), e(2,'reviewing','bad')] as any
    const next = confirmBatchEntries(entries, 0, { 2: 'format error' }, BATCH_SIZE)
    expect(next[0].status).toBe('confirmed')
    expect(next[1].status).toBe('reviewing')
    expect(next[2].status).toBe('reviewing')
  })

  it('returns same reference when nothing changes (double-click safe)', () => {
    const entries = [e(0,'confirmed','A'), e(1,'pending','')] as any
    const next = confirmBatchEntries(entries, 0, {}, BATCH_SIZE)
    expect(next).toBe(entries)
  })

  it('only affects current batch', () => {
    const entries = [
      ...Array.from({length: 10}, (_, i) => e(i,'reviewing',`v${i}`)),
      ...Array.from({length: 2}, (_, i) => e(10+i,'reviewing',`b${i}`)),
    ] as any
    const next = confirmBatchEntries(entries, 1, {}, BATCH_SIZE)
    for (let i=0;i<10;i++) expect(next[i].status).toBe('reviewing')
    expect(next[10].status).toBe('confirmed')
    expect(next[11].status).toBe('confirmed')
  })
})
