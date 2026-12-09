/**
 * Persistent last-known-good Launchpad snapshots.
 *
 * The in-process cache used by the API routes lives and dies with a
 * serverless instance, so on Vercel a cold lambda that hits a Launchpad
 * timeout had nothing to fall back on and answered 502 — the dashboard then
 * dropped the language entirely. These helpers store the last *successful*
 * result per language in the existing Postgres database so a failed refresh
 * degrades to stale-but-verified data instead of missing data.
 *
 * A failed fetch never writes here; only `writeSnapshot` after a complete,
 * validated Launchpad listing does.
 */

import { initDB, query } from './db'
import { UBUNTU_RELEASE } from './constants'
import type { LanguageProgressStats, TranslationTemplate } from './types'

export interface LaunchpadSnapshot {
  stats: LanguageProgressStats
  templates: TranslationTemplate[]
  /** Epoch ms of the successful Launchpad fetch that produced this snapshot. */
  fetchedAt: number
}

interface CacheRow {
  lang: string
  series: string
  payload: { stats?: LanguageProgressStats; templates?: TranslationTemplate[] } | null
  fetched_at: Date | string
}

/**
 * Database errors must never take the API route down with them, but we also
 * must not retry a broken connection on every request. Disable for a minute,
 * then probe again.
 */
const DISABLED_FOR_MS = 60 * 1000
let disabledUntil = 0

async function withCache<T>(work: () => Promise<T>): Promise<T | null> {
  if (!process.env.DATABASE_URL) return null
  if (Date.now() < disabledUntil) return null

  try {
    await initDB()
    return await work()
  } catch (error) {
    disabledUntil = Date.now() + DISABLED_FOR_MS
    console.error(
      '[launchpad-cache] database unavailable, live-only mode for 60s:',
      error instanceof Error ? error.message : error
    )
    return null
  }
}

/**
 * Read the last successful snapshot for a language.
 *
 * Snapshots recorded against a different Ubuntu series are ignored so an
 * older release can never be shown as if it were the current one.
 */
export async function readSnapshot(lang: string): Promise<LaunchpadSnapshot | null> {
  const rows = await withCache(() =>
    query<CacheRow>(
      'SELECT lang, series, payload, fetched_at FROM launchpad_stats_cache WHERE lang = $1',
      [lang]
    )
  )
  const row = rows?.[0]
  if (!row || row.series !== UBUNTU_RELEASE) return null

  const payload = row.payload
  if (!payload?.stats || !Array.isArray(payload.templates)) return null

  const fetchedAt = new Date(row.fetched_at).getTime()
  if (!Number.isFinite(fetchedAt)) return null

  return { stats: payload.stats, templates: payload.templates, fetchedAt }
}

/** Persist a complete, validated snapshot. Never called for a failed fetch. */
export async function writeSnapshot(lang: string, snapshot: LaunchpadSnapshot): Promise<void> {
  await withCache(() =>
    query(
      `INSERT INTO launchpad_stats_cache (lang, series, payload, fetched_at)
       VALUES ($1, $2, $3::jsonb, to_timestamp($4 / 1000.0))
       ON CONFLICT (lang) DO UPDATE
         SET series = EXCLUDED.series,
             payload = EXCLUDED.payload,
             fetched_at = EXCLUDED.fetched_at`,
      [
        lang,
        UBUNTU_RELEASE,
        JSON.stringify({ stats: snapshot.stats, templates: snapshot.templates }),
        snapshot.fetchedAt,
      ]
    )
  )
}
