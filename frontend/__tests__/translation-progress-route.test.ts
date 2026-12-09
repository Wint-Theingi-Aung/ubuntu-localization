/**
 * /api/translation-progress decision logic under Launchpad failures.
 *
 * The Launchpad fetch and the persisted snapshot store are both mocked, so
 * these tests isolate the route's behaviour: serve a fresh snapshot without
 * refetching, fall back to the last successful snapshot when Launchpad
 * fails, answer 502 only when nothing has ever been fetched, and keep each
 * language independent of the others.
 */

import type { TranslationTemplate } from '../src/lib/types'

const mockFetchLanguageTemplates = jest.fn()
const mockReadSnapshot = jest.fn()
const mockWriteSnapshot = jest.fn()

jest.mock('../src/lib/launchpad-templates', () => ({
  fetchLanguageTemplates: (lang: string, fetchText?: unknown, onFirstPage?: (html: string) => void) =>
    mockFetchLanguageTemplates(lang, fetchText, onFirstPage),
}))

jest.mock('../src/lib/launchpad-cache', () => ({
  readSnapshot: (lang: string) => mockReadSnapshot(lang),
  writeSnapshot: (lang: string, snapshot: unknown) => mockWriteSnapshot(lang, snapshot),
}))

type Route = typeof import('../src/app/api/translation-progress/route')

const template = (overrides: Partial<TranslationTemplate> = {}): TranslationTemplate => ({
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
  ...overrides,
})

const statsOf = (templates: TranslationTemplate[]) => {
  const totalMessages = templates.reduce((sum, t) => sum + t.total, 0)
  const untranslated = templates.reduce((sum, t) => sum + t.untranslated, 0)
  return {
    templateCount: templates.length,
    totalMessages,
    translated: totalMessages - untranslated,
    untranslated,
    needReview: templates.reduce((sum, t) => sum + (t.needReview || 0), 0),
    changed: templates.reduce((sum, t) => sum + (t.changed || 0), 0),
    contributors: 0,
    completionPct: Math.round(((totalMessages - untranslated) / totalMessages) * 10000) / 100,
  }
}

/** Fresh module state, so the in-process snapshot map starts empty. */
async function loadRoute(): Promise<Route> {
  jest.resetModules()
  return await import('../src/app/api/translation-progress/route')
}

async function call(route: Route, lang: string, mode = 'aggregate') {
  const request = { url: `http://localhost/api/translation-progress?lang=${lang}&mode=${mode}` }
  const response = await route.GET(request as never)
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockReadSnapshot.mockResolvedValue(null)
  mockWriteSnapshot.mockResolvedValue(undefined)
})

describe('translation-progress route', () => {
  it('rejects an unsupported language and mode', async () => {
    const route = await loadRoute()
    expect((await call(route, 'fr')).status).toBe(400)
    expect((await call(route, 'my', 'bogus')).status).toBe(400)
    expect(mockFetchLanguageTemplates).not.toHaveBeenCalled()
  })

  it('fetches once and then serves the in-process snapshot without refetching', async () => {
    mockFetchLanguageTemplates.mockResolvedValue([template()])

    const route = await loadRoute()
    const first = await call(route, 'my')
    expect(first.status).toBe(200)
    expect(first.body.cached).toBe(false)
    expect(first.body.stale).toBe(false)
    expect(first.body.stats).toMatchObject({ templateCount: 1, totalMessages: 10, translated: 4 })
    expect(mockFetchLanguageTemplates).toHaveBeenCalledTimes(1)
    expect(mockWriteSnapshot).toHaveBeenCalledTimes(1)

    const second = await call(route, 'my')
    expect(second.status).toBe(200)
    expect(second.body.cached).toBe(true)
    expect(second.body.stale).toBe(false)
    expect(second.body.stats).toEqual(first.body.stats)
    expect(mockFetchLanguageTemplates).toHaveBeenCalledTimes(1)
  })

  it('serves a fresh persisted snapshot without contacting Launchpad', async () => {
    const templates = [template()]
    mockReadSnapshot.mockResolvedValue({ stats: statsOf(templates), templates, fetchedAt: Date.now() })

    const route = await loadRoute()
    const res = await call(route, 'shn')
    expect(res.status).toBe(200)
    expect(res.body.cached).toBe(true)
    expect(res.body.stale).toBe(false)
    expect(res.body.stats.totalMessages).toBe(10)
    expect(mockFetchLanguageTemplates).not.toHaveBeenCalled()
  })

  it('answers from the last successful snapshot when Launchpad is unavailable', async () => {
    const templates = [template()]
    const fetchedAt = Date.now() - 60 * 60 * 1000
    mockReadSnapshot.mockResolvedValue({ stats: statsOf(templates), templates, fetchedAt })
    mockFetchLanguageTemplates.mockRejectedValue(
      new Error('Launchpad request timed out after 45000ms')
    )

    const route = await loadRoute()
    const res = await call(route, 'shn')
    expect(res.status).toBe(200)
    expect(res.body.cached).toBe(true)
    expect(res.body.stale).toBe(true)
    expect(res.body.error).toContain('Failed to fetch complete translation statistics')
    expect(res.body.fetchedAt).toBe(new Date(fetchedAt).toISOString())
    expect(res.body.stats).toMatchObject({ totalMessages: 10, translated: 4 })
    // A failed refresh must never be persisted over good data.
    expect(mockWriteSnapshot).not.toHaveBeenCalled()
  })

  it('never replaces a cached snapshot with an empty listing', async () => {
    const templates = [template()]
    mockReadSnapshot.mockResolvedValue({ stats: statsOf(templates), templates, fetchedAt: Date.now() - 60 * 60 * 1000 })
    mockFetchLanguageTemplates.mockResolvedValue([]) // empty/failed response

    const route = await loadRoute()
    const res = await call(route, 'my')
    expect(res.status).toBe(200)
    expect(res.body.stale).toBe(true)
    expect(res.body.stats.totalMessages).toBe(10)
    expect(mockWriteSnapshot).not.toHaveBeenCalled()
  })

  it('answers 502 with no stats only when nothing has ever been fetched', async () => {
    mockFetchLanguageTemplates.mockRejectedValue(new Error('HTTP 503 from Launchpad'))

    const route = await loadRoute()
    const res = await call(route, 'ksw')
    expect(res.status).toBe(502)
    expect(res.body.stats).toBeNull()
    expect(res.body.templates).toEqual([])
    expect(res.body.cached).toBe(false)
    expect(res.body.stale).toBe(false)
    expect(res.body.error).toContain('Failed to fetch complete translation statistics')
    expect(mockWriteSnapshot).not.toHaveBeenCalled()
  })

  it('keeps one language independent of another failing', async () => {
    mockFetchLanguageTemplates.mockImplementation(async (lang: string) => {
      if (lang === 'shn') throw new Error('Launchpad request timed out after 45000ms')
      return [template()]
    })

    const route = await loadRoute()
    const ok = await call(route, 'my')
    const bad = await call(route, 'shn')
    const other = await call(route, 'mnw')

    expect(ok.status).toBe(200)
    expect(ok.body.stats.totalMessages).toBe(10)
    expect(bad.status).toBe(502)
    expect(bad.body.stats).toBeNull()
    expect(other.status).toBe(200)
    expect(other.body.stats.totalMessages).toBe(10)
  })

  it('includes Launchpad per-language contributor counts when present', async () => {
    mockFetchLanguageTemplates.mockImplementation(async (_lang: string, _fetchText: unknown, onFirstPage?: (html: string) => void) => {
      onFirstPage?.('<script id="json-cache-script">{"contributor_count": 63}</script>')
      return [template()]
    })

    const route = await loadRoute()
    const res = await call(route, 'my')
    expect(res.status).toBe(200)
    expect(res.body.stats.contributors).toBe(63)
    // The persisted snapshot carries the contributor count too.
    expect(mockWriteSnapshot).toHaveBeenCalledWith('my', expect.objectContaining({
      stats: expect.objectContaining({ contributors: 63 }),
    }))
  })

  it('returns the full template list only for mode=full', async () => {
    mockFetchLanguageTemplates.mockResolvedValue([template()])

    const route = await loadRoute()
    const aggregate = await call(route, 'my')
    const full = await call(route, 'my', 'full')

    expect(aggregate.body.templates).toEqual([])
    expect(full.body.templates).toHaveLength(1)
    expect(full.body.templates[0]).toMatchObject({ name: 'example', sourcePackage: 'example' })
  })

  it('never refetches within the fresh window but does refetch after it expires', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    jest.setSystemTime(new Date('2026-12-09T12:00:00.000Z'))
    try {
      mockFetchLanguageTemplates.mockResolvedValue([template()])
      const route = await loadRoute()

      const first = await call(route, 'my')
      expect(first.body.cached).toBe(false)

      // Still fresh: served from the snapshot, no Launchpad traffic.
      jest.setSystemTime(new Date('2026-12-09T12:05:00.000Z'))
      const fresh = await call(route, 'my')
      expect(fresh.body.cached).toBe(true)
      expect(mockFetchLanguageTemplates).toHaveBeenCalledTimes(1)

      // Past the TTL: a refresh is attempted, and this one fails.
      jest.setSystemTime(new Date('2026-12-09T12:15:00.000Z'))
      mockFetchLanguageTemplates.mockRejectedValue(new Error('timeout'))
      const stale = await call(route, 'my')
      expect(stale.status).toBe(200)
      expect(stale.body.stale).toBe(true)
      expect(stale.body.stats.totalMessages).toBe(10)
      expect(mockWriteSnapshot).toHaveBeenCalledTimes(1)
      expect(mockFetchLanguageTemplates).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })
})
