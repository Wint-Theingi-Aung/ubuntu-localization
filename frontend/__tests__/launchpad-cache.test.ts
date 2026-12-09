/**
 * Persisted Launchpad snapshot store.
 *
 * The database module is mocked so these tests cover the guards that matter
 * for the dashboard: a snapshot from a different Ubuntu series is never
 * served, malformed rows are rejected, and database trouble degrades to
 * live-only mode instead of failing the API route.
 */

const mockInitDB = jest.fn()
const mockQuery = jest.fn()

jest.mock('../src/lib/db', () => ({
  initDB: (...args: unknown[]) => mockInitDB(...args),
  query: (...args: unknown[]) => mockQuery(...args),
}))

import { UBUNTU_RELEASE } from '../src/lib/constants'
import type { LanguageProgressStats, TranslationTemplate } from '../src/lib/types'

type CacheModule = typeof import('../src/lib/launchpad-cache')

const stats: LanguageProgressStats = {
  templateCount: 1,
  totalMessages: 20,
  translated: 8,
  untranslated: 12,
  needReview: 1,
  changed: 2,
  contributors: 0,
  completionPct: 40,
}

const templates: TranslationTemplate[] = [
  {
    name: 'example',
    sourcePackage: 'example',
    total: 10,
    translated: 4,
    untranslated: 6,
    needReview: 1,
    changed: 2,
    completionPct: 40,
    status: '40.0%',
    lastEdited: null,
    lastEditedAt: null,
    lastEditedBy: null,
    lastEditedByUrl: null,
  },
]

const snapshot = (fetchedAt = Date.now()) => ({ stats, templates, fetchedAt })

/** Fresh module state so the 60s database-error lockout cannot leak between tests. */
async function loadCache(): Promise<CacheModule> {
  jest.resetModules()
  return await import('../src/lib/launchpad-cache')
}

beforeEach(() => {
  jest.clearAllMocks()
  mockInitDB.mockResolvedValue(undefined)
  mockQuery.mockResolvedValue([])
  process.env.DATABASE_URL = 'postgresql://user:password@localhost:5432/ubuntu_localization'
})

afterEach(() => {
  delete process.env.DATABASE_URL
})

describe('launchpad-cache', () => {
  it('stays out of the way when no database is configured', async () => {
    delete process.env.DATABASE_URL
    const cache = await loadCache()

    expect(await cache.readSnapshot('my')).toBeNull()
    await cache.writeSnapshot('my', snapshot())
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('reads back a snapshot recorded for the current series', async () => {
    const fetchedAt = Date.UTC(2026, 11, 9, 12, 0, 0)
    mockQuery.mockResolvedValue([
      { lang: 'my', series: UBUNTU_RELEASE, payload: { stats, templates }, fetched_at: new Date(fetchedAt) },
    ])

    const cache = await loadCache()
    const result = await cache.readSnapshot('my')

    expect(result).toEqual({ stats, templates, fetchedAt })
    expect(mockInitDB).toHaveBeenCalled()
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('FROM launchpad_stats_cache'),
      ['my']
    )
  })

  it('never serves a snapshot recorded against another Ubuntu series', async () => {
    mockQuery.mockResolvedValue([
      { lang: 'my', series: 'jammy', payload: { stats, templates }, fetched_at: new Date() },
    ])

    const cache = await loadCache()
    expect(await cache.readSnapshot('my')).toBeNull()
  })

  it('rejects malformed rows instead of rendering partial data', async () => {
    const cache = await loadCache()

    mockQuery.mockResolvedValueOnce([
      { lang: 'my', series: UBUNTU_RELEASE, payload: { stats }, fetched_at: new Date() },
    ])
    expect(await cache.readSnapshot('my')).toBeNull()

    mockQuery.mockResolvedValueOnce([
      { lang: 'my', series: UBUNTU_RELEASE, payload: { stats, templates: 'not-a-list' }, fetched_at: new Date() },
    ])
    expect(await cache.readSnapshot('my')).toBeNull()

    mockQuery.mockResolvedValueOnce([
      { lang: 'my', series: UBUNTU_RELEASE, payload: { stats, templates }, fetched_at: 'not-a-date' },
    ])
    expect(await cache.readSnapshot('my')).toBeNull()
  })

  it('persists the series, the stats and the complete template list', async () => {
    const cache = await loadCache()
    const snap = snapshot(1765291200000)

    await cache.writeSnapshot('shn', snap)

    expect(mockQuery).toHaveBeenCalledTimes(1)
    const [sql, params] = mockQuery.mock.calls[0]
    expect(sql).toContain('INSERT INTO launchpad_stats_cache')
    expect(sql).toContain('ON CONFLICT (lang) DO UPDATE')
    expect(params).toEqual(['shn', UBUNTU_RELEASE, JSON.stringify({ stats, templates }), 1765291200000])
  })

  it('degrades to live-only mode instead of throwing when the database fails', async () => {
    mockQuery.mockRejectedValue(new Error('connection terminated'))

    const cache = await loadCache()
    expect(await cache.readSnapshot('my')).toBeNull()

    // The failure locks the store out for a minute so a broken database is
    // not retried on every single request.
    mockQuery.mockClear()
    expect(await cache.readSnapshot('my')).toBeNull()
    expect(mockQuery).not.toHaveBeenCalled()

    await expect(cache.writeSnapshot('my', snapshot())).resolves.toBeUndefined()
    expect(mockQuery).not.toHaveBeenCalled()
  })
})
