'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import LanguageCard from '@/components/LanguageCard'
import { Languages, FileCode, FileText, BookOpen, Users, ArrowRight, Sparkles, ExternalLink, Github, Rocket, Clock, Loader2 } from 'lucide-react'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n'
import { LANGUAGES, DASHBOARD_STATS, lpLanguageUrl, lpUbuntuUrl, UBUNTU_RELEASE } from '@/lib/constants'
import { formatStatValue, provenanceLabel, type StatProvenance } from '@/lib/stats-display'
import { getHistory, formatTimestamp, type HistoryEntry } from '@/lib/history'

const actionIconMap: Record<string, typeof Languages> = { translate: Languages, export: FileCode, upload: FileText, glossary: BookOpen }
const actionColorMap: Record<string, string> = { translate: 'text-ubuntu-orange', export: 'text-emerald-400', upload: 'text-blue-400', glossary: 'text-purple-400' }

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

  return (
    <div className="max-w-7xl mx-auto space-y-8">
      {/* Terminal-inspired hero */}
      <div className="glass-card overflow-hidden">
        <div className="border-b border-[var(--border-theme)] px-4 py-2.5 flex items-center gap-2 bg-[var(--surface-overlay)]">
          <span className="w-2.5 h-2.5 rounded-full bg-[#E95420]/80" aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--tx-dim)]/40" aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--tx-dim)]/40" aria-hidden="true" />
          <span className="ml-3 text-xs font-mono text-[var(--tx-muted)]">ubuntu-localization — dashboard</span>
        </div>
        <div className="p-6 md:p-8 flex flex-col md:flex-row md:items-end md:justify-between gap-6">
          <div className="space-y-3">
            <p className="font-mono text-sm text-ubuntu-orange">
              <span className="text-[var(--tx-dim)]">$</span> {t('dashboard_terminal_status', 'localization status --ubuntu')}
            </p>
            <div className="flex items-center gap-3">
              <h1 className="text-3xl md:text-4xl font-bold text-[var(--tx-primary)] tracking-tight">{t('dashboard_title', 'Dashboard')}</h1>
              <Sparkles className="text-ubuntu-orange animate-pulse-slow shrink-0" size={22} />
            </div>
            <p className="text-[var(--tx-secondary)] max-w-2xl">{t('dashboard_subtitle', 'AI-powered Ubuntu localization for indigenous Burmese languages')}</p>
          </div>
          <a href={lpUbuntuUrl()} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex items-center gap-2 text-sm self-start md:self-auto shrink-0">
            {t('dashboard_ubuntu_translations', 'Ubuntu Translations')} <ExternalLink size={14} />
          </a>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <Link key={stat.label} href={stat.href} className="stat-card glass-card p-4 glass-card-hover">
            <div className="flex items-center gap-3">
              <div className={`w-12 h-12 rounded-xl ${stat.bg} flex items-center justify-center`}>
                <stat.icon className={stat.color} size={24} />
              </div>
              <div>
                <p className={`font-bold text-[var(--tx-primary)] ${stat.value === 'Unavailable' ? 'text-sm' : 'text-2xl'}`}>{stat.value}</p>
                <p className="text-sm text-[var(--tx-secondary)]">{stat.label}</p>
                <p className="text-[10px] text-[var(--tx-dim)] mt-0.5">{stat.provenance}</p>
              </div>
            </div>
          </Link>
        ))}
      </div>

      <div>
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <h2 className="text-xl font-semibold text-[var(--tx-primary)]">{t('dashboard_translation_progress', 'Translation Progress')} ({UBUNTU_RELEASE})</h2>
          {statsLoading && <Loader2 size={16} className="animate-spin text-ubuntu-orange" />}
          {statsWarning && (
            <span className="text-xs text-amber-500">
              {cachedLanguages.length > 0 && (
                <>
                  Live Launchpad data unavailable for {cachedLanguages.map(l => l.name).join(', ')}. Showing the last successful fetch.{' '}
                </>
              )}
              {missingLanguages.length > 0 && (
                <>No Launchpad data available yet for {missingLanguages.map(l => l.name).join(', ')}.</>
              )}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {languageData.map((lang) => (
            <a
              key={lang.code}
              href={lpLanguageUrl(lang.code)}
              target="_blank"
              rel="noopener noreferrer"
              title={`${t('dashboard_view_launchpad', 'View on Launchpad')} — ${lang.name}`}
            >
              <LanguageCard
                code={lang.code}
                name={lang.name}
                native={lang.native}
                color={lang.color}
                progress={lang.stats?.progress}
                totalEntries={lang.stats?.totalEntries}
                translatedEntries={lang.stats?.translatedEntries}
                untranslatedEntries={lang.stats?.untranslatedEntries}
                needReview={lang.stats?.needReview}
                changed={lang.stats?.changed}
                templateCount={lang.stats?.templateCount}
                source={lang.source}
                fetchedAt={lang.stats?.fetchedAt}
              />
            </a>
          ))}
        </div>
      </div>

      <div>
        <h2 className="text-xl font-semibold text-[var(--tx-primary)] mb-4">{t('dashboard_quick_actions', 'Quick Actions')}</h2>
        <p className="text-xs text-[var(--tx-dim)] mb-4 -mt-2">{t('dashboard_new_contributor_note', 'New contributor? We recommend reading Get Started and the Translation Guide before translating.')}</p>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {quickActions.map((action) => (
            action.external ? (
              <div key={action.href} className="glass-card glass-card-hover p-6 group">
                <a href={action.href} target="_blank" rel="noopener noreferrer" className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60">
                  <action.icon className={`${action.iconColor} mb-3`} size={32} />
                  <h3 className={`font-semibold text-[var(--tx-primary)] ${action.hoverColor} transition-colors`}>
                    {action.title}
                  </h3>
                  <p className="text-sm text-[var(--tx-secondary)] mt-1">{action.desc}</p>
                </a>
                {mounted && lang === 'en' && action.href === 'https://launchpad.net/' && (
                  <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                    <a href="https://launchpad.net/~ubuntu-mm" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Myanmar LoCo Team
                    </a>
                    <a href="https://launchpad.net/~ubuntu-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Shan LoCo Team
                    </a>
                    <a href="https://launchpad.net/~lp-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Launchpad Mon Translation
                    </a>
                  </div>
                )}
                {mounted && lang === 'my' && action.href === 'https://launchpad.net/' && (
                  <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                    <a href="https://launchpad.net/~ubuntu-mm" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Myanmar LoCo Team
                    </a>
                    <a href="https://launchpad.net/~lp-l10n-my" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Launchpad Burmese Translators
                    </a>
                    <a href="https://launchpad.net/~ubuntu-l10n-my" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Burmese Localization Team
                    </a>
                  </div>
                )}
                {mounted && lang === 'shn' && action.href === 'https://launchpad.net/' && (
                  <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                    <a href="https://launchpad.net/~ubuntu-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Shan LoCo Team
                    </a>
                    <a href="https://launchpad.net/~lp-l10n-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Launchpad Shan Translators
                    </a>
                    <a href="https://launchpad.net/~ubuntu-l10n-shn" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Shan Localization
                    </a>
                  </div>
                )}
                {mounted && lang === 'mnw' && action.href === 'https://launchpad.net/' && (
                  <div className="mt-3 space-y-2 border-t border-[var(--border-light)] pt-3">
                    <a href="https://launchpad.net/~lp-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Launchpad Mon Translation
                    </a>
                    <a href="https://launchpad.net/~ubuntu-l10n-mnw" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-ubuntu-orange hover:underline">
                      <ExternalLink size={12} />
                      Ubuntu Mon Translation
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <Link key={action.href} href={action.href} className="glass-card glass-card-hover p-6 group">
                <action.icon className={`${action.iconColor} mb-3`} size={32} />
                <h3 className={`font-semibold text-[var(--tx-primary)] ${action.hoverColor} transition-colors`}>
                  {action.title}
                </h3>
                <p className="text-sm text-[var(--tx-secondary)] mt-1">{action.desc}</p>
              </Link>
            )
          ))}
        </div>
      </div>

      <div className="glass-card p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold text-[var(--tx-primary)]">{t('dashboard_recent_activity', 'Recent Activity')}</h2>
          {recentActivity.length > 0 && (
            <Link href="/history" className="text-sm text-ubuntu-orange hover:underline flex items-center gap-1">
              {t('dashboard_view_all', 'View All')} <ArrowRight size={14} />
            </Link>
          )}
        </div>
        <div className="space-y-3">
          {recentActivity.length === 0 ? (
            <div className="text-center py-6">
              <Clock className="mx-auto text-[var(--tx-faint)] mb-2" size={32} />
              <p className="text-[var(--tx-muted)] text-sm">{t('dashboard_no_activity', 'No recent activity')}</p>
              <p className="text-[var(--tx-dim)] text-xs mt-1">{t('dashboard_no_activity_hint', 'Start translating to see your history here')}</p>
            </div>
          ) : (
            recentActivity.map((entry) => {
              const Icon = actionIconMap[entry.action] || Languages
              const color = actionColorMap[entry.action] || 'text-[var(--tx-muted)]'
              return (
                <div key={entry.id} className="flex items-center justify-between py-2 border-b border-[var(--border-light)] last:border-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${entry.action === 'translate' ? 'bg-ubuntu-orange/20' : entry.action === 'export' ? 'bg-emerald-400/20' : entry.action === 'upload' ? 'bg-blue-400/20' : 'bg-purple-400/20'}`}>
                      <Icon className={color} size={16} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[var(--tx-primary)] text-sm truncate">{mounted && entry.descriptionKey ? ti(entry.descriptionKey, entry.descriptionParams || {}, entry.description) : entry.description}</p>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-[var(--tx-dim)]">{entry.user || t('history_user_you', 'You')}</span>
                        {entry.language && <span className="badge-orange text-[10px]">{entry.language}</span>}
                      </div>
                    </div>
                  </div>
                  <span className="text-xs text-[var(--tx-faint)] flex-shrink-0 ml-3">{formatTimestamp(entry.timestamp, t)}</span>
                </div>
              )
            })
          )}
        </div>
      </div>

      <div className="glass-card p-6 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Github className="text-[var(--tx-dim)]" size={32} />
          <div>
            <h3 className="font-semibold text-[var(--tx-primary)]">{t('dashboard_open_source', 'Open Source Project')}</h3>
            <p className="text-sm text-[var(--tx-secondary)]">{t('dashboard_contribute_cta', 'Contribute on GitHub — star, fork, and help translate Ubuntu')}</p>
          </div>
        </div>
        <a href="https://github.com/Wint-Theingi-Aung/ubuntu-localization" target="_blank" rel="noopener noreferrer" className="btn-outline flex items-center gap-2 text-sm">
          {t('dashboard_view_github', 'View on GitHub')}
          <ExternalLink size={14} />
        </a>
      </div>
    </div>
  )
}
