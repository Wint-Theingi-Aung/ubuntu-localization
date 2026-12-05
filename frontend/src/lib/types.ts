/**
 * Shared types for the Ubuntu Localization Tool
 */

/** Translation template stats from Launchpad */
export interface TranslationTemplate {
  name: string
  sourcePackage: string
  total: number
  translated: number
  untranslated: number
  /** Messages awaiting review on Launchpad (when available). */
  needReview?: number
  /** Messages whose source changed since they were translated (when available). */
  changed?: number
  completionPct: number
  /** Status percentage as displayed by Launchpad (may differ in precision). */
  status?: string
  lastEdited?: string | null
  lastEditedAt?: string | null
  lastEditedBy?: string | null
  lastEditedByUrl?: string | null
}

/** Aggregate translation statistics for one language/series. */
export interface LanguageProgressStats {
  templateCount: number
  totalMessages: number
  translated: number
  untranslated: number
  needReview: number
  changed: number
  /** Number of contributors Launchpad reports for this language. */
  contributors: number
  completionPct: number
}

/** Contributor entry returned by /api/contributors. */
export interface LaunchpadContributor {
  username: string
  display_name: string
  karma: number
  web_link: string
  language_codes: string[]
  teams: string[]
}
