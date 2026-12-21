'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import LanguageCard from '@/components/LanguageCard'
import { Languages, FileCode, FileText, BookOpen, Users, ArrowRight, ExternalLink, Github, Rocket, Clock, Loader2, Upload, CheckCircle2, Download } from 'lucide-react'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n'
import { LANGUAGES, DASHBOARD_STATS, lpLanguageUrl, lpUbuntuUrl, UBUNTU_RELEASE } from '@/lib/constants'
import { formatStatValue, provenanceLabel, type StatProvenance } from '@/lib/stats-display'
import { getHistory, formatTimestamp, type HistoryEntry } from '@/lib/history'

const actionIconMap: Record<string, typeof Languages> = { translate: Languages, export: FileCode, upload: FileText, glossary: BookOpen }
const actionColorMap: Record<string, string> = { translate: 'text-ubuntu-orange', export: 'text-emerald-400', upload: 'text-amber-500', glossary: 'text-sky-400' }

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

export default function Dashboard() {
  const { t, ti, lang } = useI18n()
  const [mounted, setMounted] = useState(false)
  const [recentActivity, setRecentActivity] = useState<HistoryEntry[]>([])
  const [liveStats, setLiveStats] = useState<LiveStatsMap>({})
  const liveStatsRef = useRef<LiveStatsMap>({})
  const [langSource, setLangSource] = useState<Record<string, LanguageSource>>({})
  const [liveTemplateCount, setLiveTemplateCount] = useState<number | null>(null)
  const [liveContributorCount, setLiveContributorCount] = useState<number | null>(null)
  const [contributorSource, setContributorSource] = useState<StatProvenance>('unavailable')
  const [glossaryCount, setGlossaryCount] = useState<number | null>(null)
  const [glossarySource, setGlossarySource] = useState<StatProvenance>('unavailable')
  const [statsLoading, setStatsLoading] = useState(false)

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
    setMounted(true)
    setRecentActivity(getHistory().slice(0, 5))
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

  const quickActions = [
    { href: '/translate', icon: Languages, iconColor: 'text-ubuntu-orange', hoverColor: 'group-hover:text-ubuntu-orange', title: t('dashboard_ai_translation', 'AI Translation'), desc: t('dashboard_ai_desc', 'Upload .po files and translate with Gemini AI') },
    { href: '/guide', icon: BookOpen, iconColor: 'text-sky-400', hoverColor: 'group-hover:text-sky-400', title: t('dashboard_guide_action', 'Translation Guide'), desc: t('dashboard_guide_desc', 'Best practices for Ubuntu localization') },
    { href: 'https://launchpad.net/', icon: Users, iconColor: 'text-amber-500', hoverColor: 'group-hover:text-amber-500', title: t('dashboard_join_contributors', 'Join Contributors'), desc: t('dashboard_join_contributors_desc', 'Connect with the translation community'), external: true },
    { href: '/get-started', icon: Rocket, iconColor: 'text-emerald-400', hoverColor: 'group-hover:text-emerald-400', title: t('dashboard_get_started', 'Get Started'), desc: t('dashboard_get_started_desc', 'Create account, join team, make your first translation') },
  ]

  const workflowSteps = [
    { icon: Upload, title: t('workflow_step1_title', 'Upload .po'), desc: t('workflow_step1_desc', 'Bring a Launchpad .po template into the workspace.'), href: '/translate' },
    { icon: CheckCircle2, title: t('workflow_step2_title', 'Translate & review'), desc: t('workflow_step2_desc', 'Use AI suggestions, then confirm every string before export.'), href: '/translate' },
    { icon: Download, title: t('workflow_step3_title', 'Export .po'), desc: t('workflow_step3_desc', 'Download a clean, reviewed .po file ready for Launchpad.'), href: '/translate' },
  ]

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-8 sm:space-y-10">
      {/* Hero */}
      <section className="grid grid-cols-1 xl:grid-cols-[1.1fr_0.9fr] gap-6 items-stretch">
        <div className="glass-card p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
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
        <div className="glass-card overflow-hidden bg-[#1a1412] border-[#3a2a26] dark:bg-[#1a1412]">
          <div className="flex items-center gap-2 px-4 py-3 border-b border-[#3a2a26] bg-[#221918]">
            <span className="w-2.5 h-2.5 rounded-full bg-[#E95420]" aria-hidden="true" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#7a6a66]" aria-hidden="true" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#7a6a66]" aria-hidden="true" />
            <span className="ml-3 text-xs font-mono text-[#c9b8b2]">ubuntu-localization — workflow</span>
          </div>
          <div className="p-5 sm:p-6 font-mono text-sm leading-7 text-[#e8ddda] min-h-[280px]">
            <p><span className="text-[#E95420]">$</span> <span className="text-[#f2e9e6]">upload</span> <span className="text-[#c9b8b2]">templates/my.po</span></p>
            <p className="text-[#9fd39f]">✓ strings loaded · ready for review</p>
            <p className="mt-3"><span className="text-[#E95420]">$</span> <span className="text-[#f2e9e6]">translate</span> <span className="text-[#c9b8b2]">--lang=my --review</span></p>
            <p className="text-[#c9b8b2]">msgid  &quot;Settings&quot;</p>
            <p className="text-[#f0c36a]">msgstr &quot;ဆက်တင်များ&quot;</p>
            <p className="text-[#c9b8b2] mt-2">msgid  &quot;Restart required&quot;</p>
            <p className="text-[#f0c36a]">msgstr &quot;ပြန်လည်စတင်ရန် လိုအပ်သည်&quot;</p>
            <p className="mt-3"><span className="text-[#E95420]">$</span> <span className="text-[#f2e9e6]">export</span> <span className="text-[#c9b8b2]">--format=po --ready</span></p>
            <p className="text-[#9fd39f]">✓ reviewed translations exported for Launchpad</p>
            <p className="mt-3 text-[#8f807c]"># community workflow · real data lives below</p>
          </div>
        </div>
      </section>

      {/* Summary strip */}
      <section aria-label={t('dashboard_title', 'Dashboard')} className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <Link key={stat.label} href={stat.href} className="glass-card p-4 sm:p-5 glass-card-hover">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--tx-muted)]">{stat.label}</p>
                <p className={`mt-2 font-bold text-[var(--tx-primary)] ${stat.value === 'Unavailable' ? 'text-base' : 'text-2xl sm:text-3xl'}`}>{stat.value}</p>
                <p className="text-[11px] text-[var(--tx-dim)] mt-2">{stat.provenance}</p>
              </div>
              <div className={`w-10 h-10 rounded-xl ${stat.bg} flex items-center justify-center shrink-0`}>
                <stat.icon className={stat.color} size={20} />
              </div>
            </div>
          </Link>
        ))}
      </section>

      {/* Workflow overview */}
      <section className="glass-card p-6 sm:p-7">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-6">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] uppercase text-ubuntu-orange mb-2">{t('workflow_title', 'Workflow')}</p>
            <h2 className="text-2xl font-bold text-[var(--tx-primary)]">{t('workflow_subtitle', 'A clear path from source file to Launchpad-ready export.')}</h2>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {workflowSteps.map((step, idx) => (
            <Link key={step.title} href={step.href} className="rounded-2xl border border-[var(--border-theme)] bg-[var(--surface-overlay)] p-5 hover:border-ubuntu-orange/40 hover:bg-[var(--surface-card-hover)] transition-colors group">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-9 h-9 rounded-lg bg-ubuntu-orange/10 text-ubuntu-orange flex items-center justify-center">
                  <step.icon size={18} />
                </div>
                <span className="text-xs font-mono text-[var(--tx-dim)]">0{idx + 1}</span>
              </div>
              <h3 className="font-semibold text-[var(--tx-primary)] group-hover:text-ubuntu-orange transition-colors">{step.title}</h3>
              <p className="text-sm text-[var(--tx-secondary)] mt-2 leading-relaxed">{step.desc}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Translation progress */}
      <section>
        <div className="flex items-center gap-3 mb-5 flex-wrap">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] uppercase text-ubuntu-orange mb-2">Launchpad</p>
            <h2 className="text-2xl font-bold text-[var(--tx-primary)]">{t('dashboard_translation_progress', 'Translation Progress')} ({UBUNTU_RELEASE})</h2>
          </div>
          {statsLoading && <Loader2 size={18} className="animate-spin text-ubuntu-orange" />}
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
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {languageData.map((l) => (
            <a
              key={l.code}
              href={lpLanguageUrl(l.code)}
              target="_blank"
              rel="noopener noreferrer"
              title={`${t('dashboard_view_launchpad', 'View on Launchpad')} — ${l.name}`}
              className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60"
            >
              <LanguageCard
                code={l.code}
                name={l.name}
                native={l.native}
                color={l.color}
                progress={l.stats?.progress}
                totalEntries={l.stats?.totalEntries}
                translatedEntries={l.stats?.translatedEntries}
                untranslatedEntries={l.stats?.untranslatedEntries}
                needReview={l.stats?.needReview}
                changed={l.stats?.changed}
                templateCount={l.stats?.templateCount}
                source={l.source}
                fetchedAt={l.stats?.fetchedAt}
              />
            </a>
          ))}
        </div>
      </section>

      {/* Quick actions + recent activity */}
      <section className="grid grid-cols-1 xl:grid-cols-[1.1fr_0.9fr] gap-6">
        <div>
          <h2 className="text-2xl font-bold text-[var(--tx-primary)] mb-2">{t('dashboard_quick_actions', 'Quick Actions')}</h2>
          <p className="text-sm text-[var(--tx-muted)] mb-5">{t('dashboard_new_contributor_note', 'New contributor? We recommend reading Get Started and the Translation Guide before translating.')}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {quickActions.map((action) => (
              action.external ? (
                <div key={action.href} className="glass-card glass-card-hover p-6 group">
                  <a href={action.href} target="_blank" rel="noopener noreferrer" className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60">
                    <action.icon className={`${action.iconColor} mb-3`} size={30} />
                    <h3 className={`font-semibold text-[var(--tx-primary)] ${action.hoverColor} transition-colors`}>{action.title}</h3>
                    <p className="text-sm text-[var(--tx-secondary)] mt-1">{action.desc}</p>
                  </a>
                  {mounted && lang === 'en' && action.href === 'https://launchpad.net/' && (
                    <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                      <a href="https://launchpad.net/~ubuntu-mm" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Myanmar LoCo Team</a>
                      <a href="https://launchpad.net/~ubuntu-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Shan LoCo Team</a>
                      <a href="https://launchpad.net/~lp-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Launchpad Mon Translation</a>
                    </div>
                  )}
                  {mounted && lang === 'my' && action.href === 'https://launchpad.net/' && (
                    <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                      <a href="https://launchpad.net/~ubuntu-mm" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Myanmar LoCo Team</a>
                      <a href="https://launchpad.net/~lp-l10n-my" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Launchpad Burmese Translators</a>
                      <a href="https://launchpad.net/~ubuntu-l10n-my" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Burmese Localization Team</a>
                    </div>
                  )}
                  {mounted && lang === 'shn' && action.href === 'https://launchpad.net/' && (
                    <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                      <a href="https://launchpad.net/~ubuntu-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Shan LoCo Team</a>
                      <a href="https://launchpad.net/~lp-l10n-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Launchpad Shan Translators</a>
                      <a href="https://launchpad.net/~ubuntu-l10n-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Shan Localization</a>
                    </div>
                  )}
                  {mounted && lang === 'mnw' && action.href === 'https://launchpad.net/' && (
                    <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                      <a href="https://launchpad.net/~lp-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Launchpad Mon Translation</a>
                      <a href="https://launchpad.net/~ubuntu-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline"><ExternalLink size={12} />Ubuntu Mon Translation</a>
                    </div>
                  )}
                </div>
              ) : (
                <Link key={action.href} href={action.href} className="glass-card glass-card-hover p-6 group">
                  <action.icon className={`${action.iconColor} mb-3`} size={30} />
                  <h3 className={`font-semibold text-[var(--tx-primary)] ${action.hoverColor} transition-colors`}>{action.title}</h3>
                  <p className="text-sm text-[var(--tx-secondary)] mt-1">{action.desc}</p>
                </Link>
              )
            ))}
          </div>
        </div>

        <div className="glass-card p-6">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-2xl font-bold text-[var(--tx-primary)]">{t('dashboard_recent_activity', 'Recent Activity')}</h2>
            {recentActivity.length > 0 && (
              <Link href="/history" className="text-sm text-ubuntu-orange hover:underline flex items-center gap-1">
                {t('dashboard_view_all', 'View All')} <ArrowRight size={14} />
              </Link>
            )}
          </div>
          <div className="space-y-3">
            {recentActivity.length === 0 ? (
              <div className="text-center py-10">
                <Clock className="mx-auto text-[var(--tx-faint)] mb-3" size={32} />
                <p className="text-[var(--tx-muted)] text-sm">{t('dashboard_no_activity', 'No recent activity')}</p>
                <p className="text-[var(--tx-dim)] text-xs mt-1">{t('dashboard_no_activity_hint', 'Start translating to see your history here')}</p>
              </div>
            ) : (
              recentActivity.map((entry) => {
                const Icon = actionIconMap[entry.action] || Languages
                const color = actionColorMap[entry.action] || 'text-[var(--tx-muted)]'
                return (
                  <div key={entry.id} className="flex items-center justify-between gap-4 py-3 border-b border-[var(--border-light)] last:border-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${entry.action === 'translate' ? 'bg-ubuntu-orange/15' : entry.action === 'export' ? 'bg-emerald-400/15' : entry.action === 'upload' ? 'bg-amber-500/15' : 'bg-sky-500/15'}`}>
                        <Icon className={color} size={16} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[var(--tx-primary)] text-sm truncate">{mounted && entry.descriptionKey ? ti(entry.descriptionKey, entry.descriptionParams || {}, entry.description) : entry.description}</p>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="text-xs text-[var(--tx-dim)]">{entry.user || t('history_user_you', 'You')}</span>
                          {entry.language && <span className="badge-orange text-[10px]">{entry.language}</span>}
                        </div>
                      </div>
                    </div>
                    <span className="text-xs text-[var(--tx-faint)] flex-shrink-0">{formatTimestamp(entry.timestamp, t)}</span>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </section>

      {/* Footer CTA */}
      <section className="glass-card p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-[var(--surface-overlay)] border border-[var(--border-theme)] flex items-center justify-center">
            <Github className="text-[var(--tx-secondary)]" size={22} />
          </div>
          <div>
            <h3 className="font-semibold text-[var(--tx-primary)]">{t('dashboard_open_source', 'Open Source Project')}</h3>
            <p className="text-sm text-[var(--tx-secondary)]">{t('dashboard_contribute_cta', 'Contribute on GitHub — star, fork, and help translate Ubuntu')}</p>
          </div>
        </div>
        <a href="https://github.com/Wint-Theingi-Aung/ubuntu-localization" target="_blank" rel="noopener noreferrer" className="btn-secondary flex items-center gap-2 text-sm">
          {t('dashboard_view_github', 'View on GitHub')}
          <ExternalLink size={14} />
        </a>
      </section>
    </div>
  )
}
