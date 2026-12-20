// ═══════════════════════════════════════════════════════════════════
// CENTRALIZED CONSTANTS — Update once, propagate everywhere
// ═══════════════════════════════════════════════════════════════════

/** Current Ubuntu release codename used for all translation links */
export const UBUNTU_RELEASE = 'tenacious'

// ── Language Codes ──────────────────────────────────────────────────

export interface Language {
  code: string
  name: string
  native: string
  color: string
}

export const LANGUAGES: Language[] = [
  { code: 'my',  name: 'Burmese',     native: 'ဗမာ',          color: '#E95420' },
  { code: 'shn', name: 'Shan',        native: 'ရှမ်း',        color: '#772953' },
  { code: 'mnw', name: 'Mon',         native: 'မွန်',         color: '#0E8420' },
  { code: 'ksw', name: "S'gaw Karen", native: 'စကောကရင်',    color: '#007AA6' },
]

export const UI_LANGUAGES = [
  { code: 'en',  label: 'EN',  name: 'English',      native: 'English'       },
  { code: 'my',  label: 'MY',  name: 'Burmese',      native: 'ဗမာ'          },
  { code: 'shn', label: 'SHN', name: 'Shan',         native: 'ရှမ်း'         },
  { code: 'mnw', label: 'MNW', name: 'Mon',          native: 'မွန်'          },
  { code: 'ksw', label: 'KSW', name: 'Karen',        native: 'စကောကရင်'    },
] as const

// ── Launchpad URL Builders ───────────────────────────────────────────

/**
 * Build a Launchpad translate URL for a specific package and language.
 * Pattern: /ubuntu/${release}/+source/${sourcePackage}/+pots/${templateName}/${lang}/+translate
 * @param templateName - The translation template name (used in +pots/ and shown to users)
 * @param langCode - The language code (e.g. 'my', 'shn')
 * @param sourcePackage - The actual Launchpad source package name (used in +source/). Defaults to templateName.
 */
export function lpTranslateUrl(templateName: string, langCode: string, sourcePackage?: string): string {
  const src = sourcePackage || templateName
  return `https://translations.launchpad.net/ubuntu/${UBUNTU_RELEASE}/+source/${src}/+pots/${templateName}/${langCode}/+translate`
}

/**
 * Build a Launchpad language overview URL.
 * Pattern: /ubuntu/${release}/+lang/${lang}
 */
export function lpLanguageUrl(langCode: string): string {
  return `https://translations.launchpad.net/ubuntu/${UBUNTU_RELEASE}/+lang/${langCode}`
}

/**
 * Build the Launchpad Ubuntu translations home URL.
 */
export function lpUbuntuUrl(): string {
  return 'https://translations.launchpad.net/ubuntu/'
}

/** Ubuntu Myanmar (Burmese) localization team used by the contributors page. */
export const LP_MYANMAR_TEAM = {
  name: 'ubuntu-l10n-my',
  displayName: 'Burmese Localization Team',
  url: 'https://launchpad.net/~ubuntu-l10n-my',
} as const

// ── API Endpoints ─────────────────────────────────────────────────────

export const API = {
  UPLOAD:   '/api/upload',
  TRANSLATE:'/api/translate',
  EXPORT:   '/api/export',
  PROGRESS: '/api/progress',
} as const

// ── Dashboard Stats ───────────────────────────────────────────────────
// Only values this tool can actually verify belong here. Glossary counts
// come from the database and contributor counts from the Launchpad API;
// when either is unavailable the UI must say so instead of showing a
// hardcoded fallback.

export const DASHBOARD_STATS = {
  /** Languages this tool supports (see LANGUAGES). */
  languages: 4,
} as const

/** Label shown wherever a live statistic could not be loaded. */
export const STAT_UNAVAILABLE = 'Unavailable'

// ── AI Translation Config ─────────────────────────────────────────────

export const TRANSLATION_CONFIG = {
  BATCH_SIZE:        10,
  MAX_FILE_SIZE_MB:  50,
  ALLOWED_EXTENSIONS: ['.po'],
  ENDPOINT:          '/api/translate',
} as const
