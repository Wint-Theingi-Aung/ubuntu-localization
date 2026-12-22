'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import { Languages, FileCode, BookOpen, Users, ArrowRight, ExternalLink, Github, Loader2, Upload, CheckCircle2, Download, SearchCheck } from 'lucide-react'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n'
import { LANGUAGES, DASHBOARD_STATS, lpLanguageUrl, UBUNTU_RELEASE } from '@/lib/constants'
import { formatStatValue, provenanceLabel, type StatProvenance } from '@/lib/stats-display'

/** Where a language's displayed numbers came from on this page load. */
type LanguageSource = 'live' | 'cached' | 'unavailable'

/** Per-language stats shown on a card; `fetchedAt` is the last successful fetch. */
interface LanguageStats {
  totalEntries: number
  translatedEntries: number
  untranslatedEntries: number
  needReview: number
  changed: number
  templateCount: number
  progress: number
  fetchedAt: string
}

type LiveStatsMap = Record<string, LanguageStats>
type TerminalExample = 'a' | 'b'

export default function Dashboard() {
  const { t, ti, lang } = useI18n()
  const [liveStats, setLiveStats] = useState<LiveStatsMap>({})
  const liveStatsRef = useRef<LiveStatsMap>({})
  const [langSource, setLangSource] = useState<Record<string, LanguageSource>>({})
  const [liveTemplateCount, setLiveTemplateCount] = useState<number | null>(null)
  const [liveContributorCount, setLiveContributorCount] = useState<number | null>(null)
  const [contributorSource, setContributorSource] = useState<StatProvenance>('unavailable')
  const [glossaryCount, setGlossaryCount] = useState<number | null>(null)
  const [glossarySource, setGlossarySource] = useState<StatProvenance>('unavailable')
  const [statsLoading, setStatsLoading] = useState(false)
  const [terminalExample, setTerminalExample] = useState<TerminalExample>('a')

  // Fetch translation progress for all languages. Each language is an
  // independent request, so one failing never blocks the other three.
  const fetchLiveStats = useCallback(async () => {
    setStatsLoading(true)
    try {
      const results: LiveStatsMap = {}
      const sources: Record<string, LanguageSource> = {}

      const promises = LANGUAGES.map(async (l) => {
        try {
          const res = await fetch(`/api/translation-progress?lang=${l.code}`)
          const data = await res.json()
          if (res.ok && data.stats) {
            results[l.code] = {
              totalEntries: data.stats.totalMessages,
              translatedEntries: data.stats.translated,
              untranslatedEntries: data.stats.untranslated,
              needReview: data.stats.needReview,
              changed: data.stats.changed,
              templateCount: data.stats.templateCount,
              progress: data.stats.completionPct,
              fetchedAt: data.fetchedAt,
            }
            // `error`/`stale` mean the live refresh failed and these numbers
            // are the last successful Launchpad result.
            sources[l.code] = data.error || data.stale ? 'cached' : 'live'
          } else {
            sources[l.code] = 'unavailable'
          }
        } catch {
          sources[l.code] = 'unavailable'
        }
      })

      const contributorPromise = fetch('/api/contributors?summary=1')
        .then(async res => {
          const data = await res.json()
          if (res.ok && typeof data.meta?.total === 'number' && data.meta.total > 0) {
            setLiveContributorCount(data.meta.total)
            setContributorSource(data.error || data.stale ? 'cached' : 'live')
          } else {
            setLiveContributorCount(null)
            setContributorSource('unavailable')
          }
        })
        .catch(() => {
          setLiveContributorCount(null)
          setContributorSource('unavailable')
        })

      const glossaryPromise = fetch('/api/glossary?summary=1')
        .then(async res => {
          const data = await res.json()
          if (res.ok && typeof data.count === 'number' && Number.isFinite(data.count)) {
            setGlossaryCount(data.count)
            setGlossarySource('database')
          } else {
            setGlossaryCount(null)
            setGlossarySource('unavailable')
          }
        })
        .catch(() => {
          setGlossaryCount(null)
          setGlossarySource('unavailable')
        })

      await Promise.all([...promises, contributorPromise, glossaryPromise])

      // A language whose refresh failed keeps whatever was last shown for it;
      // only languages with no verified data at all are 'unavailable'.
      const previouslyShown = liveStatsRef.current
      const mergedStats: LiveStatsMap = { ...previouslyShown, ...results }
      for (const l of LANGUAGES) {
        if (sources[l.code] === 'unavailable' && mergedStats[l.code]) sources[l.code] = 'cached'
      }

      // Never replace valid data with empty or failed responses.
      if (Object.keys(results).length > 0) {
        setLiveStats(prev => ({ ...prev, ...results }))
      }
      setLangSource(sources)
      // The template count belongs to the series, not one language: show it
      // only when every language listing agrees.
      const templateCounts = LANGUAGES
        .map(l => mergedStats[l.code]?.templateCount)
        .filter((count): count is number => typeof count === 'number')
      const consistent =
        templateCounts.length === LANGUAGES.length && templateCounts.every(count => count === templateCounts[0])
      setLiveTemplateCount(consistent ? templateCounts[0] : null)
    } finally {
      setStatsLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchLiveStats()
  }, [fetchLiveStats])

  useEffect(() => {
    liveStatsRef.current = liveStats
  }, [liveStats])

  const languageData = LANGUAGES.map(language => ({
    ...language,
    stats: liveStats[language.code],
    source: langSource[language.code],
  }))

  const cachedLanguages = languageData.filter(l => l.source === 'cached')
  const missingLanguages = languageData.filter(l => l.source === 'unavailable')
  const statsWarning = !statsLoading && (cachedLanguages.length > 0 || missingLanguages.length > 0)

  const stats = [
    { label: t('dashboard_languages', 'Languages'), value: formatStatValue(DASHBOARD_STATS.languages), provenance: provenanceLabel('supported', t), icon: Languages, color: 'text-ubuntu-orange', bg: 'bg-ubuntu-orange/10', href: '/translate' },
    { label: t('dashboard_templates', 'Templates'), value: formatStatValue(liveTemplateCount), provenance: provenanceLabel(liveTemplateCount === null ? 'unavailable' : 'live', t), icon: FileCode, color: 'text-amber-500', bg: 'bg-amber-500/10', href: '/templates' },
    { label: t('dashboard_glossary_terms', 'Glossary Terms'), value: formatStatValue(glossaryCount), provenance: provenanceLabel(glossarySource, t), icon: BookOpen, color: 'text-emerald-400', bg: 'bg-emerald-500/10', href: '/glossary' },
    { label: t('dashboard_contributors', 'Contributors'), value: formatStatValue(liveContributorCount), provenance: provenanceLabel(contributorSource, t), icon: Users, color: 'text-sky-400', bg: 'bg-sky-500/10', href: '/contributors' },
  ]

  const workflowSteps = [
    { icon: Upload, title: t('workflow_step1_title', 'Upload'), href: '/translate' },
    { icon: Languages, title: t('workflow_step2_title', 'Translate'), href: '/translate' },
    { icon: SearchCheck, title: t('workflow_step3_title', 'Review'), href: '/translate' },
    { icon: Download, title: t('workflow_step4_title', 'Export'), href: '/translate' },
  ]


  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-8 sm:space-y-10">
      {/* Hero */}
      <section className="grid grid-cols-1 xl:grid-cols-[1.1fr_0.9fr] gap-8 xl:gap-10 items-stretch">
        <div className="py-2 sm:py-4 flex flex-col justify-center">
          <p className="text-xs font-semibold tracking-[0.18em] uppercase text-ubuntu-orange mb-4">
            {t('hero_eyebrow', 'Community · Launchpad-powered')}
          </p>
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[var(--tx-primary)] leading-[1.05]">
            {t('hero_title_prefix', 'Ubuntu in your')}{' '}
            <span className="text-ubuntu-orange">{t('hero_title_accent', 'own language.')}</span>
          </h1>
          <p className="mt-5 text-base sm:text-lg text-[var(--tx-secondary)] max-w-2xl leading-relaxed">
            {t('hero_body', 'Translate Ubuntu into Burmese and indigenous languages through a clear workflow: upload a .po file, review translations carefully, and export work that is ready for Launchpad.')}
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/translate" className="btn-primary inline-flex items-center gap-2">
              {t('hero_start_translating', 'Start translating')}
              <ArrowRight size={16} />
            </Link>
            <Link href="/get-started" className="btn-secondary inline-flex items-center gap-2">
              {t('hero_get_started', 'Get started')}
            </Link>
          </div>
        </div>

        {/* Terminal panel */}
        <div className="rounded-2xl overflow-hidden border border-[#5c3566] bg-[#300a24] shadow-[0_10px_30px_rgba(0,0,0,0.25)]">
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[#5c3566]/70 bg-[#2a0a20]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E95420]" aria-hidden="true" />
              <span className="w-2.5 h-2.5 rounded-full bg-[#AEA79F]" aria-hidden="true" />
              <span className="w-2.5 h-2.5 rounded-full bg-[#AEA79F]" aria-hidden="true" />
              <span className="ml-3 text-xs font-mono text-[#d7c9d4] truncate">wint@wint: ~</span>
            </div>
            <div className="flex items-center gap-1 shrink-0" role="tablist" aria-label={t('dashboard_terminal_examples', 'Terminal examples')}>
              <button
                type="button"
                role="tab"
                aria-selected={terminalExample === 'a'}
                aria-controls="terminal-example-a"
                id="terminal-tab-a"
                onClick={() => setTerminalExample('a')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E95420]/70 ${terminalExample === 'a' ? 'bg-[#E95420]/20 text-[#f6e9f4]' : 'text-[#cdbfca] hover:text-[#f6e9f4] hover:bg-white/5'}`}
              >
                {t('dashboard_terminal_tab_a', 'Release check')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={terminalExample === 'b'}
                aria-controls="terminal-example-b"
                id="terminal-tab-b"
                onClick={() => setTerminalExample('b')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E95420]/70 ${terminalExample === 'b' ? 'bg-[#E95420]/20 text-[#f6e9f4]' : 'text-[#cdbfca] hover:text-[#f6e9f4] hover:bg-white/5'}`}
              >
                {t('dashboard_terminal_tab_b', 'Restart notice')}
              </button>
            </div>
          </div>

          <div className="p-5 sm:p-6 font-mono text-[13px] sm:text-sm leading-7 text-[#f2ecef] min-h-[240px] overflow-x-hidden">
            <p className="text-[11px] text-[#c9b8c7] mb-3 font-sans tracking-wide uppercase">
              {terminalExample === 'a'
                ? t('dashboard_terminal_state_a', 'Example state: release check')
                : t('dashboard_terminal_state_b', 'Example state: after-upgrade restart notice')}
            </p>

            {terminalExample === 'a' ? (
              <div id="terminal-example-a" role="tabpanel" aria-labelledby="terminal-tab-a" className="space-y-1 break-words [overflow-wrap:anywhere]">
                <p className="break-words [overflow-wrap:anywhere]"><span className="text-[#87d441]">wint@wint</span><span className="text-[#f2ecef]">:</span><span className="text-[#729fcf]">~</span><span className="text-[#f2ecef]">$ </span><span className="text-[#f2ecef]">do-release-upgrade</span></p>
                <p className="text-[#e6dce4] break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_a_checking', 'Ubuntu အသစ်ထွက်ရှိမှုကို စစ်ဆေးနေခြင်း။')}</p>
                <p className="text-[#f2ecef] break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_a_none', 'ထုတ်ဝေမှုအသစ် မတွေ့ရှိပါ။')}</p>
                <p className="break-words [overflow-wrap:anywhere]"><span className="text-[#87d441]">wint@wint</span><span className="text-[#f2ecef]">:</span><span className="text-[#729fcf]">~</span><span className="text-[#f2ecef]">$ </span><span className="terminal-cursor" aria-hidden="true"></span></p>
              </div>
            ) : (
              <div id="terminal-example-b" role="tabpanel" aria-labelledby="terminal-tab-b" className="space-y-1 break-words [overflow-wrap:anywhere]">
                <p className="text-[#e6dce4] break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_complete', 'စနစ်အဆင့်မြှင့်တင် ပြီးပါပြီ။')}</p>
                <p className="text-[#f6c56a] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_restart_required', 'ပြန်လည်စတင်ရန် လိုအပ်ပါသည်။')}</p>
                <p className="text-[#e6dce4] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_restart_body', "အဆင့်မြှင့်တင် အပြီးသတ်ရန်အတွက် ပြန်လည်စတင်ရန် လိုအပ်ပါသည်။ 'y' ကို ရွေးချယ်ပါက စနစ် ပြန်လည်စတင်မည်ဖြစ်ပါသည်။")}</p>
                <p className="text-[#f2ecef] mt-3 break-words [overflow-wrap:anywhere]">{t('dashboard_terminal_b_continue', 'ဆက်ရန် [yN]')}</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Summary strip */}
      <section aria-label={t('dashboard_title', 'Dashboard')} className="border-y border-[var(--border-theme)] py-4 sm:py-5">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-4">
          {stats.map((stat, i) => (
            <Link
              key={stat.label}
              href={stat.href}
              className={`group min-w-0 ${i > 0 ? 'lg:border-l lg:border-[var(--border-theme)] lg:pl-6' : ''}`}
            >
              <div className="flex items-center gap-2 mb-1.5">
                <stat.icon className={`${stat.color}`} size={15} />
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--tx-muted)]">{stat.label}</p>
              </div>
              <p className={`font-semibold text-[var(--tx-primary)] group-hover:text-ubuntu-orange transition-colors ${stat.value === 'Unavailable' ? 'text-base' : 'text-2xl'}`}>{stat.value}</p>
              <p className="text-[11px] text-[var(--tx-dim)] mt-1">{stat.provenance}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Workflow strip */}
      <section className="py-1" aria-label={t('workflow_title', 'Workflow')}>
        <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
          <h2 className="text-sm font-semibold tracking-[0.16em] uppercase text-ubuntu-orange">{t('workflow_title', 'Workflow')}</h2>
          <p className="text-sm text-[var(--tx-muted)]">{t('workflow_subtitle', 'From .po file to Launchpad-ready export.')}</p>
        </div>
        <ol className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-0">
          {workflowSteps.map((step, idx) => (
            <li key={step.title} className={`min-w-0 ${idx > 0 ? 'md:border-l md:border-[var(--border-theme)] md:pl-5' : ''} ${idx < workflowSteps.length - 1 ? 'md:pr-5' : ''}`}>
              <Link href={step.href} className="group flex items-center gap-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60">
                <span className="w-7 h-7 rounded-full border border-ubuntu-orange/35 text-ubuntu-orange flex items-center justify-center text-xs font-semibold bg-ubuntu-orange/5 shrink-0">
                  {idx + 1}
                </span>
                <step.icon size={15} className="text-[var(--tx-dim)] group-hover:text-ubuntu-orange transition-colors shrink-0" aria-hidden="true" />
                <span className="text-sm font-medium text-[var(--tx-primary)] group-hover:text-ubuntu-orange transition-colors truncate">{step.title}</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      {/* Translation progress */}
      <section>
        <div className="flex items-center gap-3 mb-4 flex-wrap">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-[0.16em] uppercase text-ubuntu-orange mb-2">Launchpad</p>
            <h2 className="text-xl sm:text-2xl font-bold text-[var(--tx-primary)]">{t('dashboard_translation_progress', 'Translation Progress')} ({UBUNTU_RELEASE})</h2>
          </div>
          {statsLoading && <Loader2 size={18} className="animate-spin text-ubuntu-orange shrink-0" />}
          {statsWarning && (
            <span className="text-sm text-amber-500 max-w-2xl">
              {cachedLanguages.length > 0 && (
                <>Live Launchpad data unavailable for {cachedLanguages.map(l => l.name).join(', ')}. Showing the last successful fetch. </>
              )}
              {missingLanguages.length > 0 && (
                <>No Launchpad data available yet for {missingLanguages.map(l => l.name).join(', ')}.</>
              )}
            </span>
          )}
        </div>

        <div className="border border-[var(--border-theme)] rounded-2xl overflow-hidden bg-[var(--surface-card)]/40">
          <div className="hidden md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] gap-4 px-5 py-3 border-b border-[var(--border-theme)] text-[11px] font-semibold uppercase tracking-wider text-[var(--tx-dim)] bg-[var(--surface-overlay)]">
            <span>{t('sidebar_interface_language', 'Interface Language')}</span>
            <span>{t('dashboard_translation_progress', 'Translation Progress')}</span>
            <span>{t('dashboard_templates', 'Templates')}</span>
            <span className="text-right">Launchpad</span>
          </div>
          {languageData.map((l) => {
            const progress = l.stats?.progress
            const translated = l.stats?.translatedEntries
            const total = l.stats?.totalEntries
            const untranslated = l.stats?.untranslatedEntries
            const needReview = l.stats?.needReview
            const changed = l.stats?.changed
            const templates = l.stats?.templateCount
            return (
              <div key={l.code} className="grid grid-cols-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] gap-3 md:gap-4 px-5 py-4 border-b border-[var(--border-light)] last:border-b-0 items-center">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-[var(--tx-primary)]">{l.name}</span>
                    <span className="text-sm text-[var(--tx-secondary)] font-myanmar">{l.native}</span>
                    {l.source === 'live' && (
                      <span className="badge-green text-[10px]" title={`Fresh data from Launchpad${l.stats?.fetchedAt ? `, fetched at ${l.stats.fetchedAt}` : ''}.`}>live</span>
                    )}
                    {l.source === 'cached' && (
                      <span className="badge-yellow text-[10px]" title={`Live Launchpad refresh failed. Showing the last successful fetch${l.stats?.fetchedAt ? ` from ${l.stats.fetchedAt}` : ''}.`}>cached</span>
                    )}
                    {l.source === 'unavailable' && (
                      <span className="badge-red text-[10px]" title="Launchpad returned no data for this language and nothing has been cached yet.">no data</span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--tx-dim)] mt-1">
                    {translated?.toLocaleString('en-US') ?? '—'} translated · {total?.toLocaleString('en-US') ?? '—'} total
                  </p>
                </div>

                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-3 mb-1.5">
                    <span className="text-sm font-medium text-[var(--tx-primary)]">
                      {progress === undefined ? '—' : `${progress % 1 === 0 ? progress : Number(progress.toFixed(2))}%`}
                    </span>
                    <span className="text-xs text-[var(--tx-dim)]">
                      {untranslated !== undefined ? `${untranslated.toLocaleString('en-US')} untranslated` : ''}
                      {needReview !== undefined ? ` · ${needReview.toLocaleString('en-US')} need review` : ''}
                    </span>
                  </div>
                  <div className="w-full bg-[var(--surface-progress)] rounded-full h-1.5">
                    <div className="h-1.5 rounded-full transition-all duration-500" style={{ width: `${progress ?? 0}%`, backgroundColor: l.color }} />
                  </div>
                </div>

                <div className="text-xs text-[var(--tx-secondary)] space-y-1">
                  <p><span className="text-[var(--tx-dim)]">{t('dashboard_templates', 'Templates')}:</span> {templates?.toLocaleString('en-US') ?? '—'}</p>
                  <p><span className="text-[var(--tx-dim)]">{t('dashboard_changed', 'Changed')}:</span> {changed?.toLocaleString('en-US') ?? '—'}</p>
                </div>

                <div className="md:text-right">
                  <a
                    href={lpLanguageUrl(l.code)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm text-ubuntu-orange hover:underline"
                    title={`${t('dashboard_view_launchpad', 'View on Launchpad')} — ${l.name}`}
                  >
                    {t('dashboard_view_launchpad', 'View on Launchpad')}
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>
            )
          })}
        </div>
      </section>


      {/* Footer CTA */}
      <section className="border-t border-[var(--border-theme)] pt-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Github className="text-[var(--tx-muted)] shrink-0" size={22} />
          <div>
            <h3 className="font-semibold text-[var(--tx-primary)]">{t('dashboard_open_source', 'Open Source Project')}</h3>
            <p className="text-sm text-[var(--tx-secondary)]">{t('dashboard_contribute_cta', 'Contribute on GitHub — star, fork, and help translate Ubuntu')}</p>
          </div>
        </div>
        <a href="https://github.com/Wint-Theingi-Aung/ubuntu-localization" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm text-ubuntu-orange hover:underline font-medium">
          {t('dashboard_view_github', 'View on GitHub')}
          <ExternalLink size={14} />
        </a>
      </section>
    </div>
  )
}
