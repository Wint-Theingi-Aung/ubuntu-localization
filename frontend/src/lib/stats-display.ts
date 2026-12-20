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
