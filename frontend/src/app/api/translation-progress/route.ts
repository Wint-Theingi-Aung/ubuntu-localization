import { NextRequest, NextResponse } from 'next/server'
import { LANGUAGES, UBUNTU_RELEASE, lpLanguageUrl } from '@/lib/constants'
import { fetchLanguageTemplates } from '@/lib/launchpad-templates'
import { statsFromTemplates } from '@/lib/launchpad-stats'
import type { LanguageProgressStats, TranslationTemplate } from '@/lib/types'

export const runtime = 'nodejs'
export const maxDuration = 120
const CACHE_TTL_MS = 10 * 60 * 1000
interface LanguageCache {
  templates: TranslationTemplate[]
  stats: LanguageProgressStats
  fetchedAt: number
}
// Both modes share the same complete snapshot, isolated by language.
const cache = new Map<string, LanguageCache>()
const pending = new Map<string, Promise<LanguageCache>>()

async function getLanguage(lang: string): Promise<LanguageCache> {
  const cached = cache.get(lang)
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached
  const existing = pending.get(lang)
  if (existing) return existing
  const request = (async () => {
    const templates = await fetchLanguageTemplates(lang)
    const result = { templates, stats: statsFromTemplates(templates), fetchedAt: Date.now() }
    cache.set(lang, result)
    return result
  })()
  pending.set(lang, request)
  try {
    return await request
  } finally {
    pending.delete(lang)
  }
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const lang = searchParams.get('lang') || 'my'
  const mode = searchParams.get('mode') || 'aggregate'
  if (!LANGUAGES.some(language => language.code === lang)) {
    return NextResponse.json({ error: `Invalid lang. Supported: ${LANGUAGES.map(l => l.code).join(', ')}` }, { status: 400 })
  }
  if (mode !== 'aggregate' && mode !== 'full') {
    return NextResponse.json({ error: 'Invalid mode. Supported: aggregate, full' }, { status: 400 })
  }
  const previous = cache.get(lang)
  const cached = !!previous && Date.now() - previous.fetchedAt < CACHE_TTL_MS
  let data: LanguageCache
  let error: string | undefined
  try {
    data = await getLanguage(lang)
  } catch {
    error = 'Failed to fetch complete translation statistics from Launchpad'
    if (!previous) {
      return NextResponse.json({ lang, series: UBUNTU_RELEASE, templates: [], stats: null, cached: false, stale: false, error }, { status: 502 })
    }
    data = previous
  }
  return NextResponse.json({
    lang,
    series: UBUNTU_RELEASE,
    sourceUrl: lpLanguageUrl(lang),
    stats: data.stats,
    templates: mode === 'full' ? data.templates : [],
    cached: cached || !!error,
    stale: !!error,
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    ...(error ? { error } : {}),
  })
}
