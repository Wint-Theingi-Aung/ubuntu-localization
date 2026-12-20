import { BATCH_SIZE, confirmBatchEntries } from '../src/lib/session'

function e(index: number, status: 'pending'|'reviewing'|'confirmed', msgstr: string) {
  return { index, msgid: `S${index}`, msgstr, status, flags: [], occurrences: [] as string[] }
}

describe('confirmBatchEntries (bulk confirm current batch)', () => {
  it('confirms all eligible reviewing entries in current batch and leaves others unchanged', () => {
    const entries = [
      ...Array.from({ length: 10 }, (_, i) => e(i, 'reviewing', `A${i}`)), // batch 0
      e(100,'reviewing','X'), // batch 1
    ] as any
    const next = confirmBatchEntries(entries, 0, {}, BATCH_SIZE)
    for (let i = 0; i < 10; i++) expect(next[i].status).toBe('confirmed')
    expect(next[10].status).toBe('reviewing')
  })

  it('confirms sparse/non-contiguous original indices (real workload case)', () => {
    // Workload entries keep original PO indices; batch is by array position.
    const entries = [
      e(3,'reviewing','A'), e(7,'reviewing','B'), e(12,'reviewing','C'), e(15,'reviewing','D'),
      e(20,'reviewing','E'), e(21,'reviewing','F'), e(22,'reviewing','G'), e(30,'reviewing','H'),
      e(31,'reviewing','I'), e(40,'reviewing','J'),
      e(99,'reviewing','NEXT'),
    ] as any
    const next = confirmBatchEntries(entries, 0, {}, BATCH_SIZE)
    for (let i = 0; i < 10; i++) expect(next[i].status).toBe('confirmed')
    expect(next[10].status).toBe('reviewing') // next batch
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
