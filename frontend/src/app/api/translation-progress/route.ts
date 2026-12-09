import { NextRequest, NextResponse } from 'next/server'
import { LANGUAGES, UBUNTU_RELEASE, lpLanguageUrl } from '@/lib/constants'
import { fetchLanguageTemplates } from '@/lib/launchpad-templates'
import { fetchLaunchpadText } from '@/lib/launchpad-fetch'
import { parseContributorCount, statsFromTemplates } from '@/lib/launchpad-stats'
import { readSnapshot, writeSnapshot, type LaunchpadSnapshot } from '@/lib/launchpad-cache'
import type { LanguageProgressStats, TranslationTemplate } from '@/lib/types'

export const runtime = 'nodejs'
export const maxDuration = 120

/** Skip Launchpad entirely while a snapshot younger than this exists. */
const FRESH_TTL_MS = 10 * 60 * 1000
/**
 * Hard ceiling for one language's whole Launchpad fetch, deliberately well
 * below `maxDuration`: the retry loop must always end early enough for this
 * route to answer from the persisted snapshot instead of being killed
 * mid-flight, which would lose the fallback entirely.
 */
const FETCH_DEADLINE_MS = 80 * 1000
/** Per-page ceiling, so a slow first page cannot starve the pages after it. */
const PAGE_BUDGET_MS = 50 * 1000
/** Launchpad pages routinely take 5-30s, so a 30s cap was too tight. */
const FETCH_TIMEOUT_MS = 40 * 1000
const FETCH_ATTEMPTS = 3

interface LanguageCache {
  templates: TranslationTemplate[]
  stats: LanguageProgressStats
  fetchedAt: number
}

// Both modes share the same complete snapshot, isolated by language, so one
// language failing can never affect the response for another.
const cache = new Map<string, LanguageCache>()
const pending = new Map<string, Promise<LanguageCache>>()

const PUBLIC_FETCH_ERROR = 'Failed to fetch complete translation statistics from Launchpad'

const toSnapshot = (entry: LanguageCache): LaunchpadSnapshot => ({
  stats: entry.stats,
  templates: entry.templates,
  fetchedAt: entry.fetchedAt,
})

const fromSnapshot = (snapshot: LaunchpadSnapshot): LanguageCache => ({
  stats: snapshot.stats,
  templates: snapshot.templates,
  fetchedAt: snapshot.fetchedAt,
})

const isFresh = (entry: { fetchedAt: number }): boolean =>
  Date.now() - entry.fetchedAt < FRESH_TTL_MS

/**
 * Newest successful result we know of, from this instance or the database.
 * Adopting the persisted entry into memory keeps the follow-up request cheap.
 */
async function lastKnownGood(lang: string): Promise<LanguageCache | null> {
  const memory = cache.get(lang)
  const persisted = await readSnapshot(lang)

  if (memory && (!persisted || memory.fetchedAt >= persisted.fetchedAt)) return memory
  if (persisted) {
    const entry = fromSnapshot(persisted)
    cache.set(lang, entry)
    return entry
  }
  return memory ?? null
}

/**
 * A snapshot we can serve without contacting Launchpad: either a fresh
 * in-process one, or a fresh persisted one left by another instance.
 */
async function freshSnapshot(lang: string): Promise<LanguageCache | null> {
  const memory = cache.get(lang)
  if (memory && isFresh(memory)) return memory

  const persisted = await readSnapshot(lang)
  if (persisted && isFresh(persisted)) {
    const entry = fromSnapshot(persisted)
    cache.set(lang, entry)
    return entry
  }
  return null
}

/**
 * One live fetch for one language. Failures reject; they never touch the
 * stored snapshot, so a bad refresh cannot replace verified data.
 */
async function refresh(lang: string): Promise<LanguageCache> {
  const request = (async () => {
    const deadlineAt = Date.now() + FETCH_DEADLINE_MS
    const fetchText = (url: string) => {
      // Every page gets its own slice of the budget, but never past the
      // deadline that guards the whole listing.
      const pageDeadline = Math.min(deadlineAt, Date.now() + PAGE_BUDGET_MS)
      return fetchLaunchpadText(url, {
        timeoutMs: FETCH_TIMEOUT_MS,
        attempts: FETCH_ATTEMPTS,
        deadlineAt: pageDeadline,
      })
    }

    let contributors: number | null = null
    const templates = await fetchLanguageTemplates(lang, fetchText, html => {
      contributors = parseContributorCount(html)
    })
    // An empty listing is never a complete result: keep last-known-good.
    if (!templates || templates.length === 0) {
      throw new Error(`Launchpad returned no templates for ${lang}; refusing to replace cached data`)
    }
    const stats = statsFromTemplates(templates)
    if (contributors !== null) stats.contributors = contributors
    const entry: LanguageCache = {
      templates,
      stats,
      fetchedAt: Date.now(),
    }

    cache.set(lang, entry)
    await writeSnapshot(lang, toSnapshot(entry))
    return entry
  })()

  pending.set(lang, request)
  try {
    return await request
  } finally {
    pending.delete(lang)
  }
}

function respond(
  lang: string,
  mode: string,
  data: LanguageCache,
  flags: { cached: boolean; stale: boolean; error?: string }
): NextResponse {
  return NextResponse.json({
    lang,
    series: UBUNTU_RELEASE,
    sourceUrl: lpLanguageUrl(lang),
    stats: data.stats,
    templates: mode === 'full' ? data.templates : [],
    cached: flags.cached,
    stale: flags.stale,
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    ...(flags.error ? { error: flags.error } : {}),
  })
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const lang = searchParams.get('lang') || 'my'
  const mode = searchParams.get('mode') || 'aggregate'
  if (!LANGUAGES.some(language => language.code === lang)) {
    return NextResponse.json({ error: `Invalid lang. Supported: ${LANGUAGES.map(l => l.code).join(', ')}` }, { status: 400 })
  }
  if (mode !== 'aggregate' && mode !== 'full') {
    return NextResponse.json({ error: 'Invalid mode. Supported: aggregate, full' }, { status: 400 })
  }

  const cachedEntry = await freshSnapshot(lang)
  if (cachedEntry) {
    return respond(lang, mode, cachedEntry, { cached: true, stale: false })
  }

  let data: LanguageCache
  try {
    // Concurrent requests for the same language share one Launchpad fetch.
    const inFlight = pending.get(lang)
    data = inFlight ? await inFlight : await refresh(lang)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`[translation-progress] ${lang} (${UBUNTU_RELEASE}) live fetch failed: ${detail}`)

    const fallback = await lastKnownGood(lang)
    if (!fallback) {
      return NextResponse.json(
        {
          lang,
          series: UBUNTU_RELEASE,
          sourceUrl: lpLanguageUrl(lang),
          templates: [],
          stats: null,
          cached: false,
          stale: false,
          error: PUBLIC_FETCH_ERROR,
        },
        { status: 502 }
      )
    }
    // Serve the last successful result; never report it as live.
    return respond(lang, mode, fallback, { cached: true, stale: true, error: PUBLIC_FETCH_ERROR })
  }

  return respond(lang, mode, data, { cached: false, stale: false })
}
