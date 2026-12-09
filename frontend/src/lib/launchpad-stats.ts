/**
 * Pure parsers/aggregators for public Launchpad data.
 *
 * Kept separate from the API routes so the HTML/JSON handling can be unit
 * tested against real Launchpad markup without network access.
 */

import type { LanguageProgressStats, LaunchpadContributor, TranslationTemplate } from './types'

// ── HTML helpers ──────────────────────────────────────────────────────

export function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, '—')
}

export function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** Read the first integer in a table cell, preferring Launchpad's sortkey span. */
export function cellNumber(cell: string): number {
  const sortkey = cell.match(/<span class="sortkey">([^<]*)<\/span>/)
  const raw = sortkey ? sortkey[1] : stripTags(cell)
  const match = raw.replace(/,/g, '').match(/\d+/)
  return match ? parseInt(match[0], 10) : 0
}

export function percentage(part: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((part / total) * 10000) / 100
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── Series language overview ─────────────────────────────────────────

export interface LanguageOverviewRow {
  /** Percentage from the red bar's alt text (full Launchpad precision). */
  untranslatedPct: number
  untranslated: number
  needReview: number
  changed: number
  contributors: number
}

/**
 * Parse one language row from the series overview page.
 *
 * The link is matched with a quote/slash boundary so a short code such as
 * `my` cannot accidentally match a different language whose code starts
 * with the same letters.
 */
export function parseLanguageOverview(html: string, langCode: string): LanguageOverviewRow | null {
  const link = new RegExp(`\\+lang/${escapeRegExp(langCode)}["/]`)
  const linkMatch = link.exec(html)
  if (!linkMatch) return null

  const linkIdx = linkMatch.index
  const trStart = html.lastIndexOf('<tr', linkIdx)
  const trEnd = html.indexOf('</tr>', linkIdx)
  if (trStart === -1 || trEnd === -1) return null
  const row = html.substring(trStart, trEnd)

  const pctMatch = row.match(/alt="\s*([\d.]+)%\s*untranslated/i)
  if (!pctMatch) return null

  const sortkeys = [...row.matchAll(/<span class="sortkey">([^<]+)<\/span>/g)]
    .map(m => m[1].trim().replace(/,/g, ''))
  if (sortkeys.length < 2) return null

  return {
    untranslatedPct: parseFloat(pctMatch[1]),
    untranslated: parseInt(sortkeys[1], 10) || 0,
    needReview: sortkeys[2] ? parseInt(sortkeys[2], 10) || 0 : 0,
    changed: sortkeys[3] ? parseInt(sortkeys[3], 10) || 0 : 0,
    contributors: sortkeys[4] ? parseInt(sortkeys[4], 10) || 0 : 0,
  }
}

/**
 * Legacy helper; never use percentage inversion for live message totals.
 * Recover the exact source-message total from Launchpad's untranslated count
 * and full-precision percentage. Returns null when the total cannot be
 * recovered unambiguously (0% untranslated, missing/invalid percentage), so
 * the caller can fall back to summing template rows instead of showing a
 * guessed number.
 */
export function deriveTotalMessages(untranslated: number, untranslatedPct: number): number | null {
  if (!Number.isFinite(untranslated) || untranslated <= 0) return null
  if (!Number.isFinite(untranslatedPct) || untranslatedPct <= 0 || untranslatedPct > 100) return null

  const total = Math.round(untranslated / (untranslatedPct / 100))
  if (total < untranslated) return null

  const recoveredPct = (untranslated / total) * 100
  if (Math.abs(recoveredPct - untranslatedPct) > 1e-6) return null

  return total
}

/** Build aggregate stats from an overview row plus a verified total. */
export function statsFromOverview(row: LanguageOverviewRow, totalMessages: number): LanguageProgressStats {
  const translated = Math.max(totalMessages - row.untranslated, 0)
  return {
    templateCount: 0,
    totalMessages,
    translated,
    untranslated: row.untranslated,
    needReview: row.needReview,
    changed: row.changed,
    contributors: row.contributors,
    completionPct: percentage(translated, totalMessages),
  }
}

// ── Language index / template rows ───────────────────────────────────

/**
 * Launchpad embeds `contributor_count` in the page's cached render state;
 * read it when present. `null` means the field was absent, not that there
 * are no contributors.
 */
export function parseContributorCount(html: string): number | null {
  const match = html.match(/"contributor_count"\s*:\s*(\d+)/)
  if (!match) return null
  const count = parseInt(match[1], 10)
  return Number.isFinite(count) ? count : null
}

/** Read the authoritative result count from a Launchpad index page. */
export function parseResultsTotal(html: string): number | null {
  const match = stripTags(html).match(/of\s+([\d,]+)\s+results/i)
  if (!match) return null
  return parseInt(match[1].replace(/,/g, ''), 10)
}

/** Follow Launchpad's actual next link, including its memo/start parameters. */
export function parseNextPageUrl(html: string, currentUrl: string): string | null {
  for (const match of html.matchAll(/<a\b([^>]+)>/g)) {
    const attrs = match[1]
    if (!/\brel=["']next["']/.test(attrs)) continue
    const href = attrs.match(/\bhref=["']([^"']+)["']/)?.[1]
    if (!href) throw new Error('Launchpad next link has no URL')
    const current = new URL(currentUrl)
    const next = new URL(decodeEntities(href), current)
    if (next.origin !== current.origin || next.pathname !== current.pathname) {
      throw new Error('Launchpad pagination left the requested language index')
    }
    return next.toString()
  }
  return null
}

/** Number of template rows on an index page (used to advance pagination). */
export function countTemplateRows(html: string): number {
  return [...html.matchAll(/<tr id="[^"]*">/g)].length
}

/**
 * Parse one Launchpad language index page. Each row is:
 *   template link | status | untranslated | need review | changed | total | edited | by
 * The source package comes from the row link, which disambiguates templates
 * such as gcc that appear once per source package.
 */
export function parseTemplatePage(html: string, langCode: string): TranslationTemplate[] {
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

    const status = cells[1].match(/alt="\s*([\d.]+)%\s*translated\s*"/i)?.[1]
    const time = cells[6]?.match(/<time\b[^>]*datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/)
    const editor = cells[7]?.match(/<a\b[^>]*href="(https:\/\/launchpad\.net\/~[^"]+)"[^>]*>([\s\S]*?)<\/a>/)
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
      status: status !== undefined ? `${status}%` : `${percentage(translated, total)}%`,
      lastEdited: time ? stripTags(time[2]) : null,
      lastEditedAt: time ? decodeEntities(time[1]) : null,
      lastEditedBy: editor ? stripTags(editor[2]) : null,
      lastEditedByUrl: editor ? decodeEntities(editor[1]) : null,
    })
  }

  return templates
}

/** Aggregate per-template rows into the exact language totals. */
export function statsFromTemplates(templates: TranslationTemplate[]): LanguageProgressStats {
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

/**
 * Exact per-template counts take precedence; the overview only contributes
 * fields the index pages do not expose (the contributor count).
 */
export function mergeStats(
  exact: LanguageProgressStats,
  overview: { contributors: number } | null
): LanguageProgressStats {
  if (!overview) return exact
  return { ...exact, contributors: overview.contributors }
}

// ── Team members / karma ─────────────────────────────────────────────

export interface LaunchpadPersonSource {
  name?: string
  display_name?: string
  karma?: number | string
  web_link?: string
  is_team?: boolean
}

/**
 * Normalise Launchpad team members into contributor entries.
 * Sub-teams and nameless entries are skipped; duplicate usernames are
 * collapsed (last value wins, matching Launchpad's canonical person data).
 */
export function normalizeContributors(
  entries: LaunchpadPersonSource[],
  teamDisplayName: string,
  langCode = 'my'
): LaunchpadContributor[] {
  const byUsername = new Map<string, LaunchpadContributor>()

  for (const member of entries) {
    if (member.is_team) continue
    const username = (member.name || '').trim()
    if (!username) continue

    const karma = Number(member.karma)
    byUsername.set(username, {
      username,
      display_name: member.display_name || username,
      karma: Number.isFinite(karma) ? karma : 0,
      web_link: member.web_link || `https://launchpad.net/~${username}`,
      language_codes: [langCode],
      teams: [teamDisplayName],
    })
  }

  return [...byUsername.values()].sort(
    (a, b) => b.karma - a.karma || a.display_name.localeCompare(b.display_name)
  )
}

export function sumKarma(contributors: LaunchpadContributor[]): number {
  return contributors.reduce((sum, contributor) => sum + contributor.karma, 0)
}
