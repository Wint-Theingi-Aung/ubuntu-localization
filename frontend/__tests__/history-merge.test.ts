/**
 * History merge — authenticated users see local + server activity without
 * duplicates, with the server copy preferred.
 */

import { mergeHistoryEntries, historyDedupeKey, type HistoryEntry } from '../src/lib/history'

const base = Date.UTC(2026, 11, 1, 10, 0, 0)

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: 'local-1',
    timestamp: base + 5_000,
    action: 'upload',
    description: 'Uploaded messages.po for translation',
    descriptionKey: 'activity_uploaded_file',
    descriptionParams: { file: 'messages.po' },
    language: 'Burmese',
    details: '10 entries, 4 untranslated',
    ...overrides,
  }
}

describe('historyDedupeKey', () => {
  it('treats the same activity in the same minute as one event', () => {
    const local = entry({ timestamp: base + 5_000 })
    const remote = entry({ id: '42', timestamp: base + 40_000 })
    expect(historyDedupeKey(local)).toBe(historyDedupeKey(remote))
  })

  it('keeps activities in different minutes apart', () => {
    const a = entry({ timestamp: base })
    const b = entry({ timestamp: base + 120_000 })
    expect(historyDedupeKey(a)).not.toBe(historyDedupeKey(b))
  })
})

describe('mergeHistoryEntries', () => {
  it('merges local and server history without duplicates', () => {
    const local = entry({ id: 'local-1', timestamp: base + 5_000 })
    const remote = entry({ id: '42', timestamp: base + 8_000 })
    const merged = mergeHistoryEntries([local], [remote])

    expect(merged).toHaveLength(1)
    // Server copy wins: it has the durable id.
    expect(merged[0].id).toBe('42')
  })

  it('keeps local-only entries alongside server history', () => {
    const local = entry({ id: 'local-only', action: 'translate', description: 'Translated 3 strings with AI', timestamp: base + 180_000 })
    const remote = entry({ id: '42' })
    const merged = mergeHistoryEntries([local], [remote])

    expect(merged.map(e => e.id).sort()).toEqual(['42', 'local-only'])
    // newest first
    expect(merged[0].id).toBe('local-only')
  })

  it('deduplicates duplicates inside a single source as well', () => {
    const a = entry({ id: 'a', timestamp: base + 1_000 })
    const b = entry({ id: 'b', timestamp: base + 20_000 })
    expect(mergeHistoryEntries([a, b], [])).toHaveLength(1)
    expect(mergeHistoryEntries([], [a, b])).toHaveLength(1)
  })
})

export {}
