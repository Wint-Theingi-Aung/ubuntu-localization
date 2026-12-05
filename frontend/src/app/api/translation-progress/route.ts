import { NextRequest, NextResponse } from 'next/server'
import { UBUNTU_RELEASE } from '@/lib/constants'
import { fetchLaunchpadText } from '@/lib/launchpad-fetch'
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
const templateCache = new Map<string, TemplateCacheEntry>()

// ── Helpers ────────────────────────────────────────────────────────────

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, '—')
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** Read the first integer in a table cell, preferring Launchpad's sortkey span. */
function cellNumber(cell: string): number {
  const sortkey = cell.match(/<span class="sortkey">([^<]*)<\/span>/)
  const raw = sortkey ? sortkey[1] : stripTags(cell)
  const match = raw.replace(/,/g, '').match(/\d+/)
  return match ? parseInt(match[0], 10) : 0
}

function percentage(part: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((part / total) * 10000) / 100
}

function statsFromTemplates(templates: TranslationTemplate[]): LanguageProgressStats {
  const totalMessages = templates.reduce((sum, t) => sum + t.total, 0)
  const untranslated = templates.reduce((sum, t) => sum + t.untranslated, 0)
  const needReview = templates.reduce((sum, t) => sum + (t.needReview || 0), 0)
  const changed = templates.reduce((sum, t) => sum + (t.changed || 0), 0)
  const translated = Math.max(totalMessages - untranslated, 0)
  return {
    templateCount: templates.length,
    totalMessages,
    translated,
    untranslated,
    needReview,
    changed,
    contributors: 0,
    completionPct: percentage(translated, totalMessages),
  }
}

// ── Launchpad overview parsing ─────────────────────────────────────────
/**
 * Parse the series language overview. Each language row exposes:
 *   sortkeys: [untranslated %, untranslated count, need review, changed, contributors]
 * The translated percentage is in the green bar's alt/title text.
 */
async function fetchLanguageOverview(): Promise<Map<string, LanguageProgressStats>> {
  const result = new Map<string, LanguageProgressStats>()
  const html = await fetchLaunchpadText(OVERVIEW_URL)

  for (const langCode of VALID_LANGS) {
    const linkIdx = html.indexOf(`+lang/${langCode}`)
    if (linkIdx === -1) continue

    const trStart = html.lastIndexOf('<tr', linkIdx)
    const trEnd = html.indexOf('</tr>', linkIdx)
    if (trStart === -1 || trEnd === -1) continue
    const row = html.substring(trStart, trEnd)

    const untranslatedPctMatch = row.match(/alt="\s*([\d.]+)%\s*untranslated/i)
    if (!untranslatedPctMatch) continue

    const untranslatedPct = parseFloat(untranslatedPctMatch[1])

    const sortkeys = [...row.matchAll(/<span class="sortkey">([^<]+)<\/span>/g)]
      .map(m => m[1].trim().replace(/,/g, ''))
    if (sortkeys.length < 2) continue

    const untranslated = parseInt(sortkeys[1], 10) || 0
    const needReview = sortkeys[2] ? parseInt(sortkeys[2], 10) || 0 : 0
    const changed = sortkeys[3] ? parseInt(sortkeys[3], 10) || 0 : 0
    const contributors = sortkeys[4] ? parseInt(sortkeys[4], 10) || 0 : 0

    // Derive the source-message total from the untranslated count and percentage.
    // The overview does not print the total directly, but untranslated / % is
    // exact enough (401,656 for the current series) and avoids a full crawl.
    let total = 0
    if (untranslatedPct > 0) total = Math.round(untranslated / (untranslatedPct / 100))
    if (!Number.isFinite(total) || total <= 0) total = untranslated

    const translated = Math.max(total - untranslated, 0)
    result.set(langCode, {
      templateCount: 0, // filled in by the caller after reading the template index
      totalMessages: total,
      translated,
      untranslated,
      needReview,
      changed,
      contributors,
      completionPct: percentage(translated, total),
    })
  }

  return result
}

/** Read the authoritative number of templates from the language index. */
async function fetchTemplateCount(): Promise<number> {
  const html = await fetchLaunchpadText(
    `https://translations.launchpad.net/ubuntu/${SERIES}/+lang/my/+index?batch=1&start=0`
  )
  const text = stripTags(html)
  const match = text.match(/of\s+([\d,]+)\s+results/i)
  if (!match) return 0
  return parseInt(match[1].replace(/,/g, ''), 10) || 0
}

async function getAggregateStats(): Promise<AggregateCache> {
  if (aggregateCache && Date.now() - aggregateCache.fetchedAt < CACHE_TTL_MS) {
    return aggregateCache
  }

  const stats = await fetchLanguageOverview()
  if (stats.size === 0) throw new Error('Launchpad language overview returned no data')

  let templateCount = 0
  try {
    templateCount = await fetchTemplateCount()
  } catch {
    // Individual template rows still carry the real counts; leave 0 and let
    // callers fall back to the verified constant.
  }

  for (const entry of stats.values()) {
    if (templateCount > 0) entry.templateCount = templateCount
  }

  aggregateCache = { stats, fetchedAt: Date.now() }
  return aggregateCache
}

// ── Per-template parsing ───────────────────────────────────────────────
/**
 * Parse one Launchpad language index page. Each row is:
 *   template link | status | untranslated | need review | changed | total | edited | by
 * The source package comes from the row link, which disambiguates templates
 * such as gcc that appear once per source package.
 */
function parseTemplatePage(html: string, langCode: string): TranslationTemplate[] {
  const templates: TranslationTemplate[] = []
  const rowPattern = /<tr id="[^"]*">([\s\S]*?)<\/tr>/g

  for (const rowMatch of html.matchAll(rowPattern)) {
    const row = rowMatch[1]
    const linkMatch = row.match(
      new RegExp(`<td class="template-name">\\s*<a href="([^"]+/\\+source/([^/]+)/\\+pots/([^/]+)/${langCode}[^"]*)"[^>]*>([^<]+)</a>`)
    )
    if (!linkMatch) continue

    const sourcePackage = decodeEntities(linkMatch[2])
    const name = decodeEntities(linkMatch[4].trim()) || decodeEntities(linkMatch[3])

    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1])
    if (cells.length < 6) continue

    const untranslated = cellNumber(cells[2])
    const needReview = cellNumber(cells[3])
    const changed = cellNumber(cells[4])
    const total = cellNumber(cells[5])
    const translated = Math.max(total - untranslated, 0)

    templates.push({
      name,
      sourcePackage,
      total,
      translated,
      untranslated,
      needReview,
      changed,
      completionPct: percentage(translated, total),
    })
  }

  return templates
}

async function fetchTemplateStats(langCode: string): Promise<TranslationTemplate[]> {
  const byKey = new Map<string, TranslationTemplate>()
  let start = 0
  let expectedTotal = 0

  // Safety limit: 10 pages at 300 rows is far above the current 552 templates.
  for (let page = 0; page < 10; page++) {
    const url = `https://translations.launchpad.net/ubuntu/${SERIES}/+lang/${langCode}/+index?batch=${TEMPLATE_BATCH}&start=${start}`
    const html = await fetchLaunchpadText(url)
    const rows = parseTemplatePage(html, langCode)
    if (rows.length === 0) break

    const range = stripTags(html).match(/of\s+([\d,]+)\s+results/i)
    if (range) expectedTotal = parseInt(range[1].replace(/,/g, ''), 10) || expectedTotal

    for (const row of rows) {
      byKey.set(`${row.sourcePackage}\u0000${row.name}`, row)
    }

    start += rows.length
    if (expectedTotal > 0 && byKey.size >= expectedTotal) break
    if (rows.length < TEMPLATE_BATCH) break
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

  // Full mode powers the templates table: all 552 rows with per-template counts.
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

      let stats: LanguageProgressStats | null = null
      try {
        const aggregate = await getAggregateStats()
        stats = aggregate.stats.get(lang) || null
      } catch {
        stats = statsFromTemplates(templates)
      }
      if (!stats) stats = statsFromTemplates(templates)
      if (stats.templateCount === 0) stats.templateCount = templates.length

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

  // Aggregate mode (dashboard): one overview request, no 552-row crawl.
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
