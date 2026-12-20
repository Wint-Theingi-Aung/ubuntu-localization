// ═══════════════════════════════════════════════════════════════════
// GLOSSARY VIEW HELPERS — failed loads never look like "0 terms"
// ═══════════════════════════════════════════════════════════════════

export interface GlossaryCountState {
  loading: boolean
  error: string | null
  count: number
}

/**
 * Label for the glossary term count in the page header.
 * - a failed request always reads "Unavailable" (never "0 terms")
 * - while loading it reads "Loading…"
 * - otherwise it shows the real count from the database
 */
export function glossaryCountLabel(
  state: GlossaryCountState,
  t?: (key: string, fallback?: string) => string,
): string {
  const tr = (key: string, fallback: string) => (t ? t(key, fallback) : fallback)
  if (state.error) return tr('common_unavailable', 'Unavailable')
  if (state.loading) return tr('common_loading', 'Loading…')
  return `${state.count} ${tr('glossary_terms', 'terms')}`
}
