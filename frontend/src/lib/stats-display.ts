// ═══════════════════════════════════════════════════════════════════
// STAT DISPLAY — never render missing data as a number (least of all 0)
// ═══════════════════════════════════════════════════════════════════

import { STAT_UNAVAILABLE } from './constants'

export type StatProvenance = 'live' | 'cached' | 'database' | 'supported' | 'unavailable'

/** Format a statistic for display; null/undefined/NaN becomes "Unavailable". */
export function formatStatValue(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return STAT_UNAVAILABLE
  return String(value)
}

/**
 * Format a template status percentage for display with exactly one decimal
 * place. Launchpad may report high-precision strings (e.g.
 * "16.363636363636363%"), while computed metrics carry two decimals
 * (e.g. "16.36%"); both become "16.4%". Non-numeric status strings are
 * returned unchanged. Underlying stored values are never modified.
 */
export function formatStatusPercent(status: string | undefined, completionPct: number): string {
  const raw = status ?? `${completionPct}%`
  const match = raw.trim().match(/^(-?\d+(?:\.\d+)?)%$/)
  if (!match) return raw
  return `${Number(match[1]).toFixed(1)}%`
}

/** Human-readable source label for a statistic card. */
export function provenanceLabel(
  provenance: StatProvenance,
  t?: (key: string, fallback?: string) => string,
): string {
  const tr = (key: string, fallback: string) => (t ? t(key, fallback) : fallback)
  switch (provenance) {
    case 'live':
      return tr('dashboard_provenance_launchpad', 'Launchpad (live)')
    case 'cached':
      return tr('dashboard_provenance_launchpad_cached', 'Launchpad (last verified)')
    case 'database':
      return tr('dashboard_provenance_database', 'Database')
    case 'supported':
      return tr('dashboard_provenance_supported', 'Supported by this tool')
    case 'unavailable':
    default:
      return STAT_UNAVAILABLE
  }
}
