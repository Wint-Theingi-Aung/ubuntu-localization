'use client'

import { useState, useMemo, useEffect, useCallback } from 'react'
import { History, Download, Languages, FileText, Clock, BookOpen, Trash2, Plus, Edit3, Trash } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/auth-context'
import { getHistory, clearHistory, mergeHistoryEntries, formatTimestamp, type HistoryEntry } from '@/lib/history'

const actionIcons: Record<string, typeof Languages> = { translate: Languages, export: Download, upload: FileText, glossary: BookOpen, glossary_add: Plus, glossary_update: Edit3, glossary_delete: Trash }
const actionColors: Record<string, string> = { translate: 'text-ubuntu-orange bg-ubuntu-orange/20', export: 'text-emerald-400 bg-emerald-400/20', upload: 'text-blue-400 bg-blue-400/20', glossary: 'text-purple-400 bg-purple-400/20', glossary_add: 'text-emerald-400 bg-emerald-400/20', glossary_update: 'text-amber-400 bg-amber-400/20', glossary_delete: 'text-red-400 bg-red-400/20' }

const filterOptions: { key: string | null; labelKey: string; fallback: string }[] = [
  { key: null, labelKey: 'history_filter_all', fallback: 'All' },
  { key: 'translate', labelKey: 'history_filter_translate', fallback: 'Translate' },
  { key: 'export', labelKey: 'history_filter_export', fallback: 'Export' },
  { key: 'upload', labelKey: 'history_filter_upload', fallback: 'Upload' },
  { key: 'glossary', labelKey: 'history_filter_glossary', fallback: 'Glossary' },
]

interface GlossaryHistoryApiEntry {
  id: number
  userId: number | null
  glossaryId: number | null
  action: 'add' | 'update' | 'delete'
  oldValues: Record<string, any> | null
  newValues: Record<string, any> | null
  termEn: string | null
  username: string | null
  displayName: string | null
  createdAt: number
}

function glossaryApiToHistoryEntry(e: GlossaryHistoryApiEntry): HistoryEntry {
  const actionType = `glossary_${e.action}` as 'glossary_add' | 'glossary_update' | 'glossary_delete'
  const termLabel = e.termEn ? ` "${e.termEn}"` : ''
  const actionKey = e.action === 'add' ? 'history_glossary_added' : e.action === 'update' ? 'history_glossary_updated' : 'history_glossary_deleted'
  const fallback = e.action === 'add' ? `Added glossary term${termLabel}` : e.action === 'update' ? `Updated glossary term${termLabel}` : `Deleted glossary term${termLabel}`
  return {
    id: `glossary-${e.id}`,
    timestamp: e.createdAt,
    user: e.displayName || e.username || undefined,
    action: actionType,
    description: fallback,
    descriptionKey: actionKey,
    descriptionParams: e.termEn ? { term: e.termEn } : undefined,
  }
}

export default function HistoryPage() {
  const { t, ti } = useI18n()
  const { user } = useAuth()
  const [mounted, setMounted] = useState(false)
  const [allHistory, setAllHistory] = useState<HistoryEntry[]>([])
  const [filter, setFilter] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [syncError, setSyncError] = useState(false)

  const loadHistory = useCallback(async () => {
    const localEntries = getHistory()
    if (user) {
      try {
        const [historyRes, glossaryRes] = await Promise.all([
          fetch('/api/history', { credentials: 'include' }),
          fetch('/api/glossary/history?limit=100', { credentials: 'include' }),
        ])

        const remoteEntries: HistoryEntry[] = []
        if (historyRes.ok) {
          const data = await historyRes.json()
          remoteEntries.push(...(data.entries || []))
        }

        const glossaryEntries: HistoryEntry[] = []
        if (glossaryRes.ok) {
          const data = await glossaryRes.json()
          const raw: GlossaryHistoryApiEntry[] = data.entries || []
          for (const entry of raw) {
            glossaryEntries.push(glossaryApiToHistoryEntry(entry))
          }
        }

        // Keep local activity and account history together, one entry each.
        const merged = mergeHistoryEntries(localEntries, [...remoteEntries, ...glossaryEntries])
        setAllHistory(merged)
        setSyncError(!historyRes.ok)
      } catch {
        setAllHistory(localEntries)
        setSyncError(true)
      }
    } else {
      setAllHistory(localEntries)
      setSyncError(false)
    }
  }, [user])

  // Load history after mount so server and client both render [] during hydration
  useEffect(() => {
    setMounted(true)
    loadHistory()
  }, [refreshKey, loadHistory])

  const filtered = useMemo(() => {
    if (!filter) return allHistory
    if (filter === 'glossary') {
      return allHistory.filter(h => h.action === 'glossary' || h.action === 'glossary_add' || h.action === 'glossary_update' || h.action === 'glossary_delete')
    }
    return allHistory.filter(h => h.action === filter)
  }, [filter, allHistory])

  const handleClear = async () => {
    if (!window.confirm(t('history_clear_confirm', 'Are you sure you want to clear all translation history? This cannot be undone.'))) {
      return
    }
    if (user) {
      try {
        const res = await fetch('/api/history', { method: 'DELETE', credentials: 'include' })
        if (!res.ok) throw new Error('Failed to clear history')
      } catch {
        setSyncError(true)
        return
      }
    }
    clearHistory()
    setRefreshKey(k => k + 1)
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-[var(--tx-primary)]">{t('history_title', 'History')}</h1>
          <p className="text-[var(--tx-muted)] mt-1">
            {user
              ? t('history_subtitle_auth', 'Your translation activities')
              : t('history_subtitle', 'Recent translation activities')
            } — {allHistory.length} {t('history_entries', 'entries')}
          </p>
        </div>
        {allHistory.length > 0 && (
          <button onClick={handleClear} className="btn-ghost flex items-center gap-2 text-sm text-[var(--tx-muted)] hover:text-red-400">
            <Trash2 size={14} />{t('history_clear', 'Clear History')}
          </button>
        )}
      </div>

      {user && (
        <div className="glass-card p-4 border-l-4 border-ubuntu-orange/50">
          <div className="flex gap-3">
            <div className="w-8 h-8 rounded-full bg-ubuntu-orange/20 flex items-center justify-center flex-shrink-0">
              <span className="text-ubuntu-orange font-bold text-xs">{user.username.charAt(0).toUpperCase()}</span>
            </div>
            <div>
              <p className="text-sm text-[var(--tx-secondary)] font-medium">{t('history_signed_in_as', 'Signed in as')} @{user.username}</p>
              <p className="text-xs text-[var(--tx-muted)] mt-0.5">{t('history_synced_note', 'History is saved to your account')}</p>
            </div>
          </div>
        </div>
      )}

      {user && syncError && (
        <div className="glass-card p-3 border-l-4 border-amber-500/60 text-xs text-amber-500">
          {t('history_sync_failed', 'Could not load saved history right now — showing this device’s activity only.')}
        </div>
      )}


      <div className="flex gap-2 flex-wrap">
        {filterOptions.map(opt => (
          <button key={opt.key || 'all'} onClick={() => setFilter(opt.key)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 whitespace-nowrap ${filter === opt.key ? 'bg-ubuntu-orange text-white shadow-lg shadow-ubuntu-orange/20' : 'bg-[var(--surface-overlay)] text-[var(--tx-muted)] hover:text-[var(--tx-primary)]'}`}>
            {t(opt.labelKey, opt.fallback)}
          </button>
        ))}
      </div>

      {/* Desktop Timeline */}
      <div className="hidden md:block relative">
        <div className="absolute left-8 top-0 bottom-0 w-px bg-[var(--border-theme)]" />
        <div className="space-y-6">
          {filtered.map(entry => {
            const Icon = actionIcons[entry.action]; const c = actionColors[entry.action]
            return (
              <div key={entry.id} className="timeline-item">
                <div className={`timeline-icon ${c}`}><Icon size={24} /></div>
                <div className="timeline-content glass-card p-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="text-[var(--tx-primary)] font-medium">{mounted && entry.descriptionKey ? ti(entry.descriptionKey, entry.descriptionParams || {}, entry.description) : entry.description}</p>
                      <div className="flex items-center gap-3 mt-1">
                        <span className="text-sm text-[var(--tx-muted)]">{entry.user || t('history_user_you', 'You')}</span>
                        {entry.language && <span className="badge-orange">{entry.language}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 text-xs text-[var(--tx-dim)] flex-shrink-0 ml-4"><Clock size={12} />{formatTimestamp(entry.timestamp, t)}</div>
                  </div>
                  {entry.details && <p className="text-sm text-[var(--tx-muted)] mt-2">{mounted && entry.detailsKey ? ti(entry.detailsKey, entry.detailsParams || {}, entry.details) : entry.details}</p>}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-3">
        {filtered.map(entry => {
          const Icon = actionIcons[entry.action]; const c = actionColors[entry.action]
          return (
            <div key={entry.id} className="glass-card p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${c}`}><Icon size={18} /></div>
                <div className="flex-1 min-w-0">
                  <p className="text-[var(--tx-primary)] font-medium text-sm">{mounted && entry.descriptionKey ? ti(entry.descriptionKey, entry.descriptionParams || {}, entry.description) : entry.description}</p>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <span className="text-xs text-[var(--tx-dim)]">{entry.user || t('history_user_you', 'You')}</span>
                    {entry.language && <span className="badge-orange text-[10px]">{entry.language}</span>}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-xs text-[var(--tx-dim)]">
                <span>{mounted && entry.detailsKey ? ti(entry.detailsKey, entry.detailsParams || {}, entry.details || '') : entry.details}</span>
                <span className="flex items-center gap-1 flex-shrink-0"><Clock size={10} />{formatTimestamp(entry.timestamp, t)}</span>
              </div>
            </div>
          )
        })}
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-12">
          <History className="mx-auto text-[var(--tx-faint)] mb-4" size={48} />
          <p className="text-[var(--tx-muted)] text-lg font-medium">{t('history_empty', 'No activities match your filter')}</p>
          <p className="text-[var(--tx-dim)] text-sm mt-1">{t('history_empty_hint', 'Try selecting a different filter')}</p>
        </div>
      )}
    </div>
  )
}
