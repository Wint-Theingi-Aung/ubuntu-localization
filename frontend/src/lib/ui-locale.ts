export type UiLanguageCode = 'en' | 'my' | 'shn' | 'mnw' | 'ksw'

export const SUPPORTED_UI_LANGS: readonly UiLanguageCode[] = ['en', 'my', 'shn', 'mnw', 'ksw'] as const

export function normalizeUiLang(value: unknown): UiLanguageCode {
  return typeof value === 'string' && (SUPPORTED_UI_LANGS as readonly string[]).includes(value)
    ? (value as UiLanguageCode)
    : 'en'
}
