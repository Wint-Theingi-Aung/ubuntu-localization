'use client'

import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react'
import en from '@/data/i18n/en.json'
import my from '@/data/i18n/my.json'
import shn from '@/data/i18n/shn.json'
import mnw from '@/data/i18n/mnw.json'
import ksw from '@/data/i18n/ksw.json'
import { normalizeUiLang, type UiLanguageCode } from './ui-locale'

type LanguageCode = UiLanguageCode

interface I18nContextType {
  lang: LanguageCode
  setLang: (lang: LanguageCode) => void
  t: (key: string, fallback?: string) => string
  ti: (key: string, params: Record<string, string | number>, fallback?: string) => string
  langName: string
}

const I18nContext = createContext<I18nContextType | null>(null)

const baseTranslations: Record<string, Record<string, string>> = { en, my, shn, mnw, ksw }
const langNames: Record<string, string> = {
  en: 'English',
  my: 'ဗမာ',
  shn: 'တႆး',
  mnw: 'မန်',
  ksw: 'စှီၤကရိ',
}


export function I18nProvider({ children, initialLang = 'en' }: { children: ReactNode; initialLang?: LanguageCode }) {
  const [lang, setLangState] = useState<LanguageCode>(normalizeUiLang(initialLang))

  useEffect(() => {
    try {
      const stored = localStorage.getItem('ubuntu-locale')
      const resolved = normalizeUiLang(stored || initialLang)
      setLangState(resolved)
      // Keep cookie in sync for SSR on next request.
      document.cookie = `ubuntu-locale=${resolved}; path=/; max-age=31536000; samesite=lax`
    } catch {}
  }, [initialLang])

  const setLang = useCallback((newLang: LanguageCode) => {
    const resolved = normalizeUiLang(newLang)
    setLangState(resolved)
    try { localStorage.setItem('ubuntu-locale', resolved) } catch {}
    try { document.cookie = `ubuntu-locale=${resolved}; path=/; max-age=31536000; samesite=lax` } catch {}
  }, [])

  const t = useCallback(
    (key: string, fallback?: string): string => {
      return baseTranslations[lang]?.[key] || baseTranslations['en']?.[key] || fallback || key
    },
    [lang],
  )

  const ti = useCallback(
    (key: string, params: Record<string, string | number>, fallback?: string): string => {
      const raw = t(key, fallback)
      return Object.entries(params).reduce(
        (str, [k, v]) => str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v)),
        raw,
      )
    },
    [t],
  )

  const value: I18nContextType = {
    lang,
    setLang,
    t,
    ti,
    langName: langNames[lang] || 'English',
  }

  return (
    <I18nContext.Provider value={value}>
      {children}
    </I18nContext.Provider>
  )
}

export function useI18n(): I18nContextType {
  const ctx = useContext(I18nContext)
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider')
  }
  return ctx
}

export type { LanguageCode }
