import { NextRequest, NextResponse } from 'next/server'
import { UBUNTU_RELEASE } from '@/lib/constants'
import { fetchLaunchpadText } from '@/lib/launchpad-fetch'
import {
  countTemplateRows,
  deriveTotalMessages,
  mergeStats,
  parseLanguageOverview,
  parseResultsTotal,
  parseTemplatePage,
  statsFromOverview,
  statsFromTemplates,
  type LanguageOverviewRow,
} from '@/lib/launchpad-stats'
import type { LanguageProgressStats, TranslationTemplate } from '@/lib/types'

// ── Configuration ──────────────────────────────────────────────────────
const VALID_LANGS = ['my', 'shn', 'mnw', 'ksw'] as const
const SERIES = UBUNTU_RELEASE
const OVERVIEW_URL = `https://translations.launchpad.net/ubuntu/${SERIES}`
const TEMPLATE_BATCH = 300 // Launchpad accepts larger batches than its default 75
const CACHE_TTL_MS = 10 * 60 * 1000 // 10 minutes

// ── Cache ──────────────────────────────────────────────────────────────
interface AggregateCache {
  stats: Map<string, LanguageProgressStats>
  fetchedAt: number
}

interface TemplateCacheEntry {
  templates: TranslationTemplate[]
  stats: LanguageProgressStats | null
  fetchedAt: number
}

let aggregateCache: AggregateCache | null = null
let overviewCache: { rows: Map<string, LanguageOverviewRow>; fetchedAt: number } | null = null
const templateCache = new Map<string, TemplateCacheEntry>()

// ── Launchpad overview ────────────────────────────────────────────────
/** Read the series language overview once and cache the parsed rows. */
async function getOverviewRows(): Promise<Map<string, LanguageOverviewRow>> {
  if (overviewCache && Date.now() - overviewCache.fetchedAt < CACHE_TTL_MS) {
    return overviewCache.rows
  }

  const html = await fetchLaunchpadText(OVERVIEW_URL)
  const rows = new Map<string, LanguageOverviewRow>()
  for (const langCode of VALID_LANGS) {
    const row = parseLanguageOverview(html, langCode)
    if (row) rows.set(langCode, row)
  }
  if (rows.size === 0) throw new Error('Launchpad language overview returned no data')

  overviewCache = { rows, fetchedAt: Date.now() }
  return rows
}

/** Read the authoritative template count for one language. */
async function fetchTemplateCount(langCode: string): Promise<number | null> {
  const html = await fetchLaunchpadText(
    `https://translations.launchpad.net/ubuntu/${SERIES}/+lang/${langCode}/+index?batch=1&start=0`
  )
  return parseResultsTotal(html)
}

async function getAggregateStats(): Promise<AggregateCache> {
  if (aggregateCache && Date.now() - aggregateCache.fetchedAt < CACHE_TTL_MS) {
    return aggregateCache
  }

  const rows = await getOverviewRows()
  const stats = new Map<string, LanguageProgressStats>()

  await Promise.all(
    VALID_LANGS.map(async langCode => {
      const row = rows.get(langCode) || null
      const derivedTotal = row ? deriveTotalMessages(row.untranslated, row.untranslatedPct) : null

      let templateCount: number | null = null
      try {
        templateCount = await fetchTemplateCount(langCode)
      } catch {
        templateCount = null
      }

      // The overview gives exact counts only when the total is recoverable.
      if (row && derivedTotal !== null && templateCount !== null) {
        const entry = statsFromOverview(row, derivedTotal)
        entry.templateCount = templateCount
        stats.set(langCode, entry)
        return
      }

      // Otherwise sum the real template rows instead of showing a guess.
      const templates = await fetchTemplateStats(langCode)
      const exact = statsFromTemplates(templates)
      stats.set(langCode, mergeStats(exact, row))
    })
  )

  aggregateCache = { stats, fetchedAt: Date.now() }
  return aggregateCache
}

// ── Per-template index ────────────────────────────────────────────────
async function fetchTemplateStats(langCode: string): Promise<TranslationTemplate[]> {
  const byKey = new Map<string, TranslationTemplate>()
  let start = 0
  let expectedTotal = 0

  // Safety limit: 20 pages at 300 rows is far above the current 552 templates.
  for (let page = 0; page < 20; page++) {
    const url = `https://translations.launchpad.net/ubuntu/${SERIES}/+lang/${langCode}/+index?batch=${TEMPLATE_BATCH}&start=${start}`
    const html = await fetchLaunchpadText(url)
    const rows = parseTemplatePage(html, langCode)
    const rawRows = countTemplateRows(html)
    if (rawRows === 0) break

    const rangeTotal = parseResultsTotal(html)
    if (rangeTotal !== null) expectedTotal = rangeTotal

    for (const row of rows) {
      byKey.set(`${row.sourcePackage}\u0000${row.name}`, row)
    }

    // Advance by the number of results Launchpad actually served. Advancing
    // by parsed rows would skip a row whenever one fails to parse.
    start += rawRows
    if (expectedTotal > 0 && byKey.size >= expectedTotal) break
    if (rawRows < TEMPLATE_BATCH) break
  }

  if (byKey.size === 0) throw new Error(`Launchpad returned no template rows for ${langCode}`)
  if (expectedTotal > 0 && byKey.size < expectedTotal) {
    throw new Error(`Launchpad returned ${byKey.size} of ${expectedTotal} templates for ${langCode}`)
  }
  return [...byKey.values()]
}

function aggregateEntry(stats: LanguageProgressStats, langCode: string): TranslationTemplate {
  return {
    name: `ubuntu-${langCode}`,
    sourcePackage: 'ubuntu',
    total: stats.totalMessages,
    translated: stats.translated,
    untranslated: stats.untranslated,
    needReview: stats.needReview,
    changed: stats.changed,
    completionPct: stats.completionPct,
  }
}

// ── API Route ──────────────────────────────────────────────────────────
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const lang = searchParams.get('lang') || 'my'
  const mode = searchParams.get('mode') || 'aggregate'

  if (!VALID_LANGS.includes(lang as (typeof VALID_LANGS)[number])) {
    return NextResponse.json(
      { error: `Invalid lang. Supported: ${VALID_LANGS.join(', ')}` },
      { status: 400 }
    )
  }

  // Full mode powers the templates table: every template row with exact counts.
  if (mode === 'full') {
    const cached = templateCache.get(lang)
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return NextResponse.json({
        lang,
        series: SERIES,
        templates: cached.templates,
        stats: cached.stats,
        cached: true,
        fetchedAt: new Date(cached.fetchedAt).toISOString(),
      })
    }

    try {
      const templates = await fetchTemplateStats(lang)
      const exact = statsFromTemplates(templates)

      // Only the contributor count comes from the overview; all message
      // counts come from the exact template rows.
      let stats = exact
      try {
        const row = (await getOverviewRows()).get(lang)
        if (row) stats = mergeStats(exact, row)
      } catch {
        stats = exact
      }

      const fetchedAt = Date.now()
      templateCache.set(lang, { templates, stats, fetchedAt })

      return NextResponse.json({
        lang,
        series: SERIES,
        templates,
        stats,
        cached: false,
        fetchedAt: new Date(fetchedAt).toISOString(),
      })
    } catch (error) {
      const fallback = cached || null
      return NextResponse.json({
        lang,
        series: SERIES,
        templates: fallback?.templates || [],
        stats: fallback?.stats || null,
        cached: !!fallback,
        error: 'Failed to fetch template statistics from Launchpad',
      })
    }
  }

  // Aggregate mode (dashboard): series overview plus a verified template count.
  try {
    const wasCached = !!aggregateCache && Date.now() - aggregateCache.fetchedAt < CACHE_TTL_MS
    const aggregate = await getAggregateStats()
    const stats = aggregate.stats.get(lang) || null
    return NextResponse.json({
      lang,
      series: SERIES,
      stats,
      templates: stats ? [aggregateEntry(stats, lang)] : [],
      cached: wasCached,
      fetchedAt: new Date(aggregate.fetchedAt).toISOString(),
    })
  } catch (error) {
    const fallback = aggregateCache?.stats.get(lang) || null
    return NextResponse.json({
      lang,
      series: SERIES,
      stats: fallback,
      templates: fallback ? [aggregateEntry(fallback, lang)] : [],
      cached: !!fallback,
      error: 'Failed to fetch translation metrics from Launchpad',
    })
  }
}
