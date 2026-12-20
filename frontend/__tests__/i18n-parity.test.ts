import en from '../src/data/i18n/en.json'
import my from '../src/data/i18n/my.json'
import shn from '../src/data/i18n/shn.json'
import mnw from '../src/data/i18n/mnw.json'
import ksw from '../src/data/i18n/ksw.json'
import { normalizeUiLang } from '../src/lib/ui-locale'

describe('i18n locale parity', () => {
  const locales = { my, shn, mnw, ksw } as const
  const enKeys = Object.keys(en).sort()

  it.each(Object.entries(locales))('%s has the same key set as en', (_name, locale) => {
    expect(Object.keys(locale).sort()).toEqual(enKeys)
  })
})

describe('normalizeUiLang', () => {
  it('accepts supported UI languages', () => {
    expect(normalizeUiLang('en')).toBe('en')
    expect(normalizeUiLang('my')).toBe('my')
    expect(normalizeUiLang('shn')).toBe('shn')
    expect(normalizeUiLang('mnw')).toBe('mnw')
    expect(normalizeUiLang('ksw')).toBe('ksw')
  })

  it('falls back to en for unsupported values', () => {
    expect(normalizeUiLang('fr')).toBe('en')
    expect(normalizeUiLang(undefined)).toBe('en')
    expect(normalizeUiLang('')).toBe('en')
  })
})
