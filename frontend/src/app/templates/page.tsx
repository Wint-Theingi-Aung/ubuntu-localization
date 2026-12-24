'use client'

import { useState, useMemo, useEffect, useCallback } from 'react'
import SearchInput from '@/components/SearchInput'
import Pagination from '@/components/Pagination'
import { ExternalLink, Package, ArrowUpDown, Filter, Loader2 } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { lpTranslateUrl, lpLanguageUrl, LANGUAGES, UI_LANGUAGES, UBUNTU_RELEASE } from '@/lib/constants'
import templatesData from '@/data/templates.json'
import type { TranslationTemplate } from '@/lib/types'

const ITEMS_PER_PAGE = 20

const allPkgCategories = Array.from(new Set(templatesData.packages.map((p: { category: string }) => p.category))).sort()
const categories = ['All', ...allPkgCategories] as string[]
const priorities = ['All', 'high', 'medium', 'low']

const langLinks = LANGUAGES.map(l => ({ code: l.code, label: l.code.toUpperCase(), name: l.name }))

/**
 * Template search matches template identifiers only (template name and its
 * description), case-insensitively. Language names and language codes are
 * deliberately excluded: language filtering belongs to the language selector
 * above, so a query that is only a language name or code matches nothing.
 */
const LANGUAGE_SEARCH_TERMS = new Set(
  [...LANGUAGES, ...UI_LANGUAGES].flatMap(l => [l.name.toLowerCase(), l.code.toLowerCase(), l.native.toLowerCase()])
)

function matchesTemplateSearch(query: string, pkg: { name?: string; description?: string }): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (LANGUAGE_SEARCH_TERMS.has(q)) return false
  return [pkg.name, pkg.description].some(
    field => typeof field === 'string' && field.toLowerCase().includes(q)
  )
}

const priorityColors: Record<string, string> = {
  high: 'badge-orange',
  medium: 'badge-yellow',
  low: 'badge-green',
}

// ── Metrics type (per-package lookup) ─────────────────────────────────
type MetricsMap = Record<string, TranslationTemplate>

export default function TemplatesPage() {
  const { t } = useI18n()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('All')
  const [priority, setPriority] = useState('All')
  const [currentPage, setCurrentPage] = useState(1)
  const [sortBy, setSortBy] = useState<'name' | 'untranslated' | 'priority' | 'total'>('name')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')

  // ── Localization metrics state ────────────────────────────────────
  const [selectedLang, setSelectedLang] = useState('my')
  const [metrics, setMetrics] = useState<MetricsMap>({})
  const [metricsLoading, setMetricsLoading] = useState(false)
  const [metricsError, setMetricsError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setMetrics({})
    setMetricsLoading(true)
    setMetricsError(false)
    async function load() {
      try {
        const res = await fetch(`/api/translation-progress?lang=${selectedLang}&mode=full`, { signal: controller.signal })
        const data = await res.json()
        if (!res.ok || !Array.isArray(data.templates) || !data.stats) throw new Error('Metrics unavailable')
        const next: MetricsMap = {}
        for (const template of data.templates as TranslationTemplate[]) {
          next[`${template.sourcePackage}/${template.name}`] = template
        }
        if (!controller.signal.aborted) {
          setMetrics(next)
          setMetricsError(!!data.error)
        }
      } catch {
        if (!controller.signal.aborted) setMetricsError(true)
      } finally {
        if (!controller.signal.aborted) setMetricsLoading(false)
      }
    }
    load()
    return () => controller.abort()
  }, [selectedLang])

  // Static catalog supplies optional editorial labels only, never rows or counts.
  const packages = useMemo(() => Object.entries(metrics).map(([id, metric]) => {
    const metadata = templatesData.packages.find(p => p.name === metric.name && p.sourcePackage === metric.sourcePackage)
    return {
      ...metadata,
      id,
      name: metric.name,
      sourcePackage: metric.sourcePackage,
      description: metadata?.description || metric.sourcePackage,
      category: metadata?.category || 'Other',
      priority: metadata?.priority || 'medium',
      metrics: metric,
    }
  }), [metrics])

  const metricForPackage = useCallback((pkg: { metrics: TranslationTemplate }) => pkg.metrics, [])

  const filtered = useMemo(() => {
    let result = packages
    if (search) {
      result = result.filter((p: any) => matchesTemplateSearch(search, p))
    }
    if (category !== 'All') result = result.filter((p: any) => p.category === category)
    if (priority !== 'All') result = result.filter((p: any) => p.priority === priority)

    result = [...result].sort((a: any, b: any) => {
      let cmp = 0
      if (sortBy === 'name') cmp = a.name.localeCompare(b.name)
      else if (sortBy === 'untranslated') {
        const aUn = metricForPackage(a)?.untranslated ?? a.entries
        const bUn = metricForPackage(b)?.untranslated ?? b.entries
        cmp = aUn - bUn
      }
      else if (sortBy === 'priority') {
        const order = { high: 0, medium: 1, low: 2 }
        cmp = (order[a.priority as keyof typeof order] ?? 1) - (order[b.priority as keyof typeof order] ?? 1)
      }
      else if (sortBy === 'total') {
        const aTotal = metricForPackage(a)?.total ?? a.entries
        const bTotal = metricForPackage(b)?.total ?? b.entries
        cmp = aTotal - bTotal
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
    return result
  }, [packages, search, category, priority, sortBy, sortDir, metricForPackage])

  const totalPages = Math.ceil(filtered.length / ITEMS_PER_PAGE)
  const paginated = filtered.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE)

  const toggleSort = (field: 'name' | 'untranslated' | 'priority' | 'total') => {
    if (sortBy === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortBy(field); setSortDir('asc') }
  }

  // Merge metrics into paginated items
  const paginatedWithMetrics = useMemo(() => {
    return paginated.map((pkg: any) => ({
      ...pkg,
      metrics: metricForPackage(pkg),
    }))
  }, [paginated, metricForPackage])

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-[var(--tx-primary)]">{t('templates_title', 'Templates')}</h1>
          <p className="text-[var(--tx-muted)] mt-1">
            {t('templates_subtitle', 'Ubuntu packages requiring translation')} — {packages.length} {t('templates_total', 'total')}
          </p>
        </div>
        <a href={lpLanguageUrl(selectedLang)} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex items-center gap-2 text-sm">
          {t('templates_view_launchpad', 'View on Launchpad')} ({UBUNTU_RELEASE})
          <ExternalLink size={14} />
        </a>
      </div>

      <div className="flex flex-col md:flex-row gap-3">
        <div className="flex-1 min-w-0">
          <SearchInput value={search} onChange={(v) => { setSearch(v); setCurrentPage(1) }} placeholder={t('templates_search', 'Search packages by name or description...')} />
        </div>
        <div className="flex gap-2 flex-wrap shrink-0">
          <select aria-label="Template language" value={selectedLang} onChange={e => { setSelectedLang(e.target.value); setCurrentPage(1) }} className="input-field text-sm">
            {LANGUAGES.map(language => <option key={language.code} value={language.code}>{language.name}</option>)}
          </select>
          <select value={category} onChange={(e) => { setCategory(e.target.value); setCurrentPage(1) }} className="input-field text-sm">
            {categories.map((c: string) => (
              <option key={c} value={c}>{c === 'All' ? t('templates_all_categories', 'All Categories') : c}</option>
            ))}
          </select>
          <select value={priority} onChange={(e) => { setPriority(e.target.value); setCurrentPage(1) }} className="input-field text-sm">
            {priorities.map((p: string) => (
              <option key={p} value={p}>{p === 'All' ? t('templates_all_priorities', 'All Priorities') : p.charAt(0).toUpperCase() + p.slice(1)}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--tx-dim)]">
          {t('templates_showing', 'Showing')} {paginated.length} {t('templates_of', 'of')} {filtered.length} {t('templates_packages', 'packages')}
          {metricsLoading && <span className="ml-2 inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> {t('templates_loading_metrics', 'Loading metrics...')}</span>}
          {metricsError && <span className="ml-2 text-amber-500">{t('templates_metrics_unavailable', 'Metrics unavailable')}</span>}
        </p>
        <div className="flex items-center gap-2 text-sm text-[var(--tx-dim)]">
          <Filter size={12} />
          {category !== 'All' && <span className="badge-blue">{category}</span>}
          {priority !== 'All' && <span className={priorityColors[priority]}>{priority}</span>}
        </div>
      </div>

      {/* Desktop Table */}
      <div className="glass-card overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="data-table responsive-table">
            <thead>
              <tr>
                <th>
                  <button onClick={() => toggleSort('name')} className="flex items-center gap-1 hover:text-[var(--tx-secondary)] transition-colors text-sm font-semibold">
                    {t('templates_package', 'Package')}
                    <ArrowUpDown size={12} />
                  </button>
                </th>
                <th className="text-sm font-semibold">{t('templates_category', 'Category')}</th>
                <th>
                  <button onClick={() => toggleSort('priority')} className="flex items-center gap-1 hover:text-[var(--tx-secondary)] transition-colors text-sm font-semibold">
                    {t('templates_priority', 'Priority')}
                    <ArrowUpDown size={12} />
                  </button>
                </th>
                <th>
                  <button onClick={() => toggleSort('untranslated')} className="flex items-center gap-1 hover:text-[var(--tx-secondary)] transition-colors text-sm font-semibold">
                    {t('templates_untranslated', 'Untranslated')}
                    <ArrowUpDown size={12} />
                  </button>
                </th>
                <th className="text-sm font-semibold">{t('templates_status', 'Status')}</th>
                <th>
                  <button onClick={() => toggleSort('total')} className="flex items-center gap-1 hover:text-[var(--tx-secondary)] transition-colors text-sm font-semibold">
                    {t('templates_total_strings', 'Total')}
                    <ArrowUpDown size={12} />
                  </button>
                </th>
                <th className="text-sm font-semibold">Need review</th>
                <th className="text-sm font-semibold">Changed</th>
                <th className="text-sm font-semibold">Last edited</th>
                <th className="text-sm font-semibold">Last edited by</th>
                <th className="text-sm font-semibold">{t('templates_translate', 'Translate')}</th>
              </tr>
            </thead>
            <tbody>
              {paginatedWithMetrics.map((pkg: any) => (
                <tr key={pkg.id}>
                  <td data-label={t('templates_package', 'Package')}>
                    <div>
                      <p className="font-medium text-[var(--tx-primary)] text-[15px]">{pkg.name}</p>
                      <p className="text-xs text-[var(--tx-dim)] mt-0.5 font-mono">{pkg.description}</p>
                    </div>
                  </td>
                  <td data-label={t('templates_category', 'Category')}>
                    <span className="badge-blue text-xs">{pkg.category}</span>
                  </td>
                  <td data-label={t('templates_priority', 'Priority')}>
                    <span className={`${priorityColors[pkg.priority]} text-xs`}>{pkg.priority}</span>
                  </td>
                  <td data-label={t('templates_untranslated', 'Untranslated')} className="font-mono text-sm">
                    {pkg.metrics ? (
                      <span
                        className={pkg.metrics.untranslated > 0 ? 'text-red-400 font-semibold' : 'text-green-400'}
                        title={`${pkg.metrics.translated.toLocaleString('en-US')} translated · ${(pkg.metrics.needReview ?? 0).toLocaleString('en-US')} need review`}
                      >
                        {pkg.metrics.untranslated > 0 ? pkg.metrics.untranslated.toLocaleString('en-US') : '0'}
                      </span>
                    ) : (
                      <span className="text-xs text-[var(--tx-faint)]">—</span>
                    )}
                  </td>
                  <td data-label={t('templates_status', 'Status')}>
                    {pkg.metrics ? (
                      <div
                        className="flex items-center gap-2"
                        title={`${pkg.metrics.translated.toLocaleString('en-US')} translated · ${(pkg.metrics.needReview ?? 0).toLocaleString('en-US')} need review`}
                      >
                        <div className="w-16 h-1.5 bg-[var(--surface-progress)] rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${pkg.metrics.status ?? `${pkg.metrics.completionPct}%`}`,
                              backgroundColor: pkg.metrics.completionPct >= 50 ? '#22c55e' : pkg.metrics.completionPct >= 20 ? '#eab308' : '#ef4444',
                            }}
                          />
                        </div>
                        <span className={`text-xs font-mono font-semibold ${pkg.metrics.completionPct >= 50 ? 'text-green-400' : pkg.metrics.completionPct >= 20 ? 'text-yellow-400' : 'text-red-400'}`}>
                          {pkg.metrics.status ?? `${pkg.metrics.completionPct}%`}
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs text-[var(--tx-faint)]">—</span>
                    )}
                  </td>
                  <td data-label={t('templates_total_strings', 'Total')} className="font-mono text-sm font-semibold text-sky-400">
                    {pkg.metrics ? pkg.metrics.total.toLocaleString('en-US') : <span className="text-xs text-[var(--tx-faint)]">—</span>}
                  </td>
                  <td data-label="Need review" className="font-mono text-sm">{pkg.metrics.needReview?.toLocaleString('en-US') ?? '—'}</td>
                  <td data-label="Changed" className="font-mono text-sm">{pkg.metrics.changed?.toLocaleString('en-US') ?? '—'}</td>
                  <td data-label="Last edited" className="text-xs whitespace-nowrap"><time dateTime={pkg.metrics.lastEditedAt ?? undefined}>{pkg.metrics.lastEdited ?? '—'}</time></td>
                  <td data-label="Last edited by" className="text-xs">{pkg.metrics.lastEditedByUrl ? <a href={pkg.metrics.lastEditedByUrl} target="_blank" rel="noopener noreferrer" className="hover:underline">{pkg.metrics.lastEditedBy}</a> : '—'}</td>
                  <td data-label={t('templates_translate', 'Translate')}>
                    <div className="flex gap-1">
                      {langLinks.map((lang) => (
                        <a key={lang.code} href={lpTranslateUrl(pkg.name, lang.code, pkg.sourcePackage)} target="_blank" rel="noopener noreferrer" className="lp-link"
                          title={`${t('templates_translate', 'Translate')} ${pkg.name} → ${lang.name}`}>
                          {lang.label}
                          <ExternalLink size={8} />
                        </a>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-3">
        {paginatedWithMetrics.map((pkg: any) => (
          <div key={pkg.id} className="glass-card p-4 space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <p className="font-medium text-[var(--tx-primary)] text-[15px]">{pkg.name}</p>
                <p className="text-xs text-[var(--tx-dim)] mt-0.5 font-mono">{pkg.description}</p>
              </div>
              <div className="flex gap-1.5">
                <span className="badge-blue text-xs">{pkg.category}</span>
                <span className={`${priorityColors[pkg.priority]} text-xs`}>{pkg.priority}</span>
              </div>
            </div>

            {/* Metrics row */}
            {pkg.metrics && (
              <div className="flex items-center gap-3 text-xs">
                <span className={`font-mono ${pkg.metrics.untranslated > 0 ? 'text-red-400' : 'text-green-400'}`}>
                  {pkg.metrics.untranslated > 0 ? pkg.metrics.untranslated.toLocaleString('en-US') : '0'} {t('templates_untranslated_short', 'untrans')}
                </span>
                <div className="flex items-center gap-1.5">
                  <div className="w-12 h-1.5 bg-[var(--surface-progress)] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pkg.metrics.status ?? `${pkg.metrics.completionPct}%`}`,
                        backgroundColor: pkg.metrics.completionPct >= 50 ? '#22c55e' : pkg.metrics.completionPct >= 20 ? '#eab308' : '#ef4444',
                      }}
                    />
                  </div>
                  <span className={`font-mono font-semibold ${pkg.metrics.completionPct >= 50 ? 'text-green-400' : pkg.metrics.completionPct >= 20 ? 'text-yellow-400' : 'text-red-400'}`}>
                    {pkg.metrics.status ?? `${pkg.metrics.completionPct}%`}
                  </span>
                </div>
                <span className="font-mono font-semibold text-sky-400">
                  {pkg.metrics.total.toLocaleString('en-US')} {t('templates_total_short', 'total')}
                </span>
              </div>
            )}

            <div className="text-xs text-[var(--tx-dim)] flex flex-wrap gap-x-4 gap-y-1">
              <span>{pkg.metrics.needReview ?? 0} need review</span>
              <span>{pkg.metrics.changed ?? 0} changed</span>
              <span>Last edited: {pkg.metrics.lastEdited ?? '—'}</span>
              <span>By: {pkg.metrics.lastEditedByUrl ? <a href={pkg.metrics.lastEditedByUrl} target="_blank" rel="noopener noreferrer" className="hover:underline">{pkg.metrics.lastEditedBy}</a> : '—'}</span>
            </div>
            <div className="flex items-center justify-end">
              <div className="flex gap-1.5 lp-links-cell">
                {langLinks.map((lang) => (
                  <a key={lang.code} href={lpTranslateUrl(pkg.name, lang.code, pkg.sourcePackage)} target="_blank" rel="noopener noreferrer" className="lp-link"
                    title={`${t('templates_translate', 'Translate')} → ${lang.name}`}>
                    {lang.label}
                    <ExternalLink size={8} />
                  </a>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>

      {!metricsLoading && !metricsError && filtered.length === 0 && (
        <div className="text-center py-16">
          <Package className="mx-auto text-[var(--tx-faint)] mb-4" size={48} />
          <p className="text-[var(--tx-dim)] text-lg font-medium">{t('templates_empty', 'No packages match your filters')}</p>
          <p className="text-[var(--tx-faint)] text-sm mt-1">{t('templates_empty_hint', 'Try adjusting your search or filters')}</p>
        </div>
      )}

      <Pagination currentPage={currentPage} totalPages={totalPages} onPageChange={setCurrentPage} />
    </div>
  )
}
