'use client'

import { useState, useMemo, useEffect, useCallback } from 'react'
import Link from 'next/link'
import SearchInput from '@/components/SearchInput'
import Pagination from '@/components/Pagination'
import AuthModal from '@/components/AuthModal'
import { BookOpen, AlertCircle, CheckCircle2, Clock, HelpCircle, Plus, Edit3, Trash2, X, Loader2, Send, History } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/auth-context'
import { glossaryCountLabel } from '@/lib/glossary-view'

const ITEMS_PER_PAGE = 20

// Language columns are labelled with their ISO code — no country flags, which
// would misattribute Shan, Mon and S'gaw Karen to a single country.
const langColumns = [
  { code: 'en', label: 'English', labelKey: 'glossary_english' },
  { code: 'my', label: 'Burmese', labelKey: 'glossary_myanmar' },
  { code: 'shn', label: 'Shan', labelKey: 'glossary_shan' },
  { code: 'mnw', label: 'Mon', labelKey: 'glossary_mon' },
  { code: 'ksw', label: "S'gaw Karen", labelKey: 'glossary_karen' },
]

type GlossaryEntry = { id: number; en: string; my: string; shn: string; mnw: string; ksw: string; note?: string }

function getTranslationStatus(entry: GlossaryEntry): 'translated' | 'partial' | 'pending' {
  const c = [entry.my, entry.shn, entry.mnw, entry.ksw].filter(f => f && f.trim().length > 0).length
  if (c === 4) return 'translated'; if (c > 0) return 'partial'; return 'pending'
}
function getTranslatedCount(entry: GlossaryEntry): number {
  return [entry.my, entry.shn, entry.mnw, entry.ksw].filter(f => f && f.trim().length > 0).length
}

// ── Suggestion Modal ────────────────────────────────────────────

interface SuggestionModalProps {
  onClose: () => void
}

function SuggestionModal({ onClose }: SuggestionModalProps) {
  const { t } = useI18n()
  const [form, setForm] = useState({ en: '', my: '', shn: '', mnw: '', ksw: '', note: '' })
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async () => {
    if (!form.en.trim()) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/glossary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'add', ...form }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to submit suggestion')
      setSuccess(true)
    } catch (err: any) {
      setError(err.message || 'Failed to submit suggestion')
    } finally {
      setSaving(false)
    }
  }

  if (success) {
    return (
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
        <div className="glass-card p-6 w-full max-w-md text-center space-y-4" onClick={e => e.stopPropagation()}>
          <div className="w-12 h-12 rounded-full bg-emerald-500/20 flex items-center justify-center mx-auto">
            <CheckCircle2 size={24} className="text-emerald-400" />
          </div>
          <h3 className="text-lg font-semibold text-[var(--tx-primary)]">{t('glossary_suggestion_submitted', 'Suggestion Submitted')}</h3>
          <p className="text-sm text-[var(--tx-muted)]">{t('glossary_suggestion_pending_review', 'Your suggestion has been submitted for review. An admin will review it soon.')}</p>
          <button onClick={onClose} className="btn-primary text-sm">{t('glossary_close', 'Close')}</button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="glass-card p-6 w-full max-w-lg space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-[var(--tx-primary)]">
            {t('glossary_suggest_term', 'Suggest Term')}
          </h3>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-[var(--surface-overlay)] text-[var(--tx-muted)]"><X size={18} /></button>
        </div>

        <p className="text-xs text-[var(--tx-muted)]">
          {t('glossary_suggestion_note', 'Your suggestion will be reviewed by an admin before being added to the glossary.')}
        </p>

        {error && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-400">
            {error}
          </div>
        )}

        <div className="space-y-3">
          {langColumns.map(col => (
            <div key={col.code}>
              <label className="text-xs text-[var(--tx-dim)] mb-1 block">
                <span className="inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--surface-overlay)] mr-1">{col.code.toUpperCase()}</span>
                {t(col.labelKey, col.label)}
              </label>
              <input
                type="text"
                value={form[col.code as keyof typeof form]}
                onChange={e => setForm({ ...form, [col.code]: e.target.value })}
                placeholder={col.code === 'en' ? t('glossary_english_placeholder', 'English term (required)') : ''}
                className="input-field w-full"
              />
            </div>
          ))}
          <div>
            <label className="text-xs text-[var(--tx-dim)] mb-1 block">📝 {t('glossary_note', 'Note')}</label>
            <input
              type="text"
              value={form.note}
              onChange={e => setForm({ ...form, note: e.target.value })}
              placeholder={t('glossary_note_placeholder', 'Optional note about this term')}
              className="input-field w-full"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button onClick={onClose} className="btn-ghost text-sm">{t('glossary_cancel', 'Cancel')}</button>
          <button onClick={handleSubmit} disabled={saving || !form.en.trim()} className="btn-primary text-sm flex items-center gap-1.5">
            {saving && <Loader2 size={14} className="animate-spin" />}
            <Send size={14} />
            {t('glossary_submit_suggestion', 'Submit Suggestion')}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Edit Modal (logged-in users) ─────────────────────────────

interface EditModalProps {
  entry: GlossaryEntry
  onSave: (data: { en: string; my: string; shn: string; mnw: string; ksw: string }) => Promise<void>
  onDelete?: () => Promise<void>
  onClose: () => void
}

function EditModal({ entry, onSave, onDelete, onClose }: EditModalProps) {
  const { t } = useI18n()
  const [form, setForm] = useState({ en: entry.en, my: entry.my, shn: entry.shn, mnw: entry.mnw, ksw: entry.ksw })
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [success, setSuccess] = useState<'edit' | 'delete' | null>(null)
  const [error, setError] = useState('')

  const handleSave = async () => {
    if (!form.en.trim()) return
    setSaving(true)
    setError('')
    try {
      await onSave(form)
      setSuccess('edit')
    } catch (err: any) {
      setError(err.message || 'Failed to submit edit')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!onDelete) return
    if (!window.confirm(t('glossary_delete_confirm', 'Are you sure you want to delete this term?'))) return
    setDeleting(true)
    setError('')
    try {
      await onDelete()
      setSuccess('delete')
    } catch (err: any) {
      setError(err.message || 'Failed to submit deletion')
    } finally {
      setDeleting(false)
    }
  }

  if (success) {
    return (
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
        <div className="glass-card p-6 w-full max-w-md text-center space-y-4" onClick={e => e.stopPropagation()}>
          <div className="w-12 h-12 rounded-full bg-emerald-500/20 flex items-center justify-center mx-auto">
            <CheckCircle2 size={24} className="text-emerald-400" />
          </div>
          <h3 className="text-lg font-semibold text-[var(--tx-primary)]">
            {success === 'edit'
              ? t('glossary_edit_submitted', 'Edit Submitted for Review')
              : t('glossary_delete_submitted', 'Deletion Submitted for Review')}
          </h3>
          <p className="text-sm text-[var(--tx-muted)]">
            {success === 'edit'
              ? t('glossary_edit_pending_review', 'Your edit has been submitted for review. An admin will review it soon.')
              : t('glossary_delete_pending_review', 'Your deletion request has been submitted for review. An admin will review it soon.')}
          </p>
          <button onClick={onClose} className="btn-primary text-sm">{t('glossary_close', 'Close')}</button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="glass-card p-6 w-full max-w-lg space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-[var(--tx-primary)]">
            {t('glossary_edit_term', 'Edit Term')}
          </h3>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-[var(--surface-overlay)] text-[var(--tx-muted)]"><X size={18} /></button>
        </div>

        <p className="text-xs text-[var(--tx-muted)]">
          {t('glossary_edit_note', 'Your changes will be reviewed by an admin before being applied to the glossary.')}
        </p>

        {error && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-400">
            {error}
          </div>
        )}

        <div className="space-y-3">
          {langColumns.map(col => (
            <div key={col.code}>
              <label className="text-xs text-[var(--tx-dim)] mb-1 block">
                <span className="inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--surface-overlay)] mr-1">{col.code.toUpperCase()}</span>
                {t(col.labelKey, col.label)}
              </label>
              <input
                type="text"
                value={form[col.code as keyof typeof form]}
                onChange={e => setForm({ ...form, [col.code]: e.target.value })}
                placeholder={col.code === 'en' ? t('glossary_english_placeholder', 'English term (required)') : ''}
                className="input-field w-full"
                disabled={col.code === 'en'}
              />
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between pt-2">
          <div>
            {onDelete && (
              <button onClick={handleDelete} disabled={deleting} className="btn-ghost text-sm text-red-400 hover:text-red-300 flex items-center gap-1.5">
                {deleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                {t('glossary_request_delete', 'Request Delete')}
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={onClose} className="btn-ghost text-sm">{t('glossary_cancel', 'Cancel')}</button>
            <button onClick={handleSave} disabled={saving || !form.en.trim()} className="btn-primary text-sm flex items-center gap-1.5">
              {saving && <Loader2 size={14} className="animate-spin" />}
              <Send size={14} />
              {t('glossary_request_edit', 'Request Edit')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Main Page ───────────────────────────────────────────────────

export default function GlossaryPage() {
  const { t } = useI18n()
  const { user, loading: authLoading } = useAuth()
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [selectedLang, setSelectedLang] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<string | null>(null)

  const [dbEntries, setDbEntries] = useState<GlossaryEntry[]>([])
  const [dbLoading, setDbLoading] = useState(true)
  const [dbError, setDbError] = useState<string | null>(null)
  const [showSuggestionModal, setShowSuggestionModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [editingEntry, setEditingEntry] = useState<GlossaryEntry | null>(null)
  const [showAuthModal, setShowAuthModal] = useState(false)

  const isLoggedIn = user !== null
  const isAdmin = user?.isAdmin === true

  const loadDbGlossary = useCallback(async () => {
    setDbLoading(true)
    setDbError(null)
    try {
      const res = await fetch('/api/glossary')
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || `Failed to load glossary (${res.status})`)
      }
      const data = await res.json()
      setDbEntries(data.entries || [])
    } catch (err: any) {
      // A failed request must never look like an empty glossary.
      setDbEntries([])
      setDbError(err?.message || 'Failed to load glossary')
    } finally {
      setDbLoading(false)
    }
  }, [])

  useEffect(() => { loadDbGlossary() }, [loadDbGlossary])

  const allEntries = useMemo(() => dbEntries.length > 0 ? dbEntries : [], [dbEntries])

  const filtered = useMemo(() => {
    let result = allEntries
    if (search) {
      const q = search.toLowerCase()
      if (selectedLang) {
        result = result.filter(e => String(e[selectedLang as keyof GlossaryEntry] || '').toLowerCase().includes(q))
      } else {
        result = result.filter(e => e.en.toLowerCase().includes(q) || e.my.toLowerCase().includes(q) || e.shn.toLowerCase().includes(q) || e.mnw.toLowerCase().includes(q) || e.ksw.toLowerCase().includes(q))
      }
    }
    if (statusFilter) result = result.filter(e => getTranslationStatus(e) === statusFilter)
    return result
  }, [search, statusFilter, selectedLang, allEntries])

  const totalPages = Math.ceil(filtered.length / ITEMS_PER_PAGE)
  const paginated = filtered.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE)

  const totalTranslated = allEntries.filter(e => getTranslationStatus(e) === 'translated').length
  const totalPartial = allEntries.filter(e => getTranslationStatus(e) === 'partial').length
  const totalPending = allEntries.filter(e => getTranslationStatus(e) === 'pending').length

  const handleUpdate = async (data: { en: string; my: string; shn: string; mnw: string; ksw: string }) => {
    if (!editingEntry) return
    const res = await fetch('/api/glossary', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ id: editingEntry.id, ...data }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || 'Failed to submit edit')
    }
  }

  const handleDelete = async () => {
    if (!editingEntry) return
    const res = await fetch(`/api/glossary?id=${editingEntry.id}`, {
      method: 'DELETE',
      credentials: 'include',
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || 'Failed to submit deletion')
    }
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-[var(--tx-primary)]">{t('glossary_title', 'Glossary')}</h1>
          <p className="text-[var(--tx-muted)] mt-1">{t('glossary_subtitle', 'Standardized terminology for consistent translations')}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link href="/glossary/history" className="btn-ghost flex items-center gap-2 text-sm text-[var(--tx-muted)] hover:text-[var(--tx-primary)]">
            <History size={16} />{t('sidebar_glossary_history', 'Glossary History')}
          </Link>
          {isLoggedIn ? (
            <button onClick={() => setShowSuggestionModal(true)} className="btn-primary flex items-center gap-2 text-sm">
              <Plus size={16} />{t('glossary_suggest_term', 'Suggest Term')}
            </button>
          ) : (
            <button onClick={() => setShowAuthModal(true)} className="btn-primary flex items-center gap-2 text-sm">
              <Plus size={16} />{t('glossary_suggest_term', 'Suggest Term')}
            </button>
          )}
          <span className="text-sm text-[var(--tx-dim)]">
            {glossaryCountLabel({ loading: dbLoading, error: dbError, count: allEntries.length }, t)}
          </span>
        </div>
      </div>

      <div className="glass-card p-4 border-l-4 border-amber-500/50">
        <div className="flex gap-3">
          <AlertCircle className="text-amber-400 flex-shrink-0 mt-0.5" size={18} />
          <div>
            <p className="text-sm text-[var(--tx-secondary)] font-medium">{t('glossary_personal_note', 'Community Glossary')}</p>
            <p className="text-xs text-[var(--tx-muted)] mt-0.5">{t('glossary_disclaimer', 'Community-maintained terminology. Suggested edits and additions are reviewed by an administrator before they appear here.')}</p>
          </div>
        </div>
      </div>

      {dbError && (
        <div className="glass-card p-8 text-center border-l-4 border-red-500/60">
          <AlertCircle className="mx-auto text-red-400 mb-3" size={36} />
          <p className="text-[var(--tx-primary)] font-semibold mb-1">
            {t('glossary_load_failed', 'Could not load the glossary')}
          </p>
          <p className="text-sm text-red-400 mb-4">{dbError}</p>
          <button onClick={loadDbGlossary} className="btn-outline inline-flex items-center gap-2">
            {t('glossary_retry', 'Retry')}
          </button>
        </div>
      )}

      {dbLoading && !dbError && (
        <div className="glass-card p-8 text-center text-sm text-[var(--tx-muted)] flex items-center justify-center gap-2">
          <Loader2 size={18} className="animate-spin text-ubuntu-orange" />
          {t('glossary_loading', 'Loading glossary…')}
        </div>
      )}

      {!dbError && !dbLoading && (
      <>
      <div className="grid grid-cols-3 gap-3">
        {[{ key: 'translated', icon: CheckCircle2, color: 'text-emerald-400', ring: 'ring-emerald-500/30', bg: 'bg-emerald-500/10', count: totalTranslated, label: t('glossary_fully_translated', 'Fully Translated') },
          { key: 'partial', icon: Clock, color: 'text-amber-400', ring: 'ring-amber-500/30', bg: 'bg-amber-500/10', count: totalPartial, label: t('glossary_partial', 'Partial') },
          { key: 'pending', icon: HelpCircle, color: 'text-[var(--tx-dim)]', ring: 'ring-white/20', bg: 'bg-[var(--surface-overlay)]', count: totalPending, label: t('glossary_pending', 'Pending') }].map(stat => (
          <button key={stat.key} onClick={() => setStatusFilter(statusFilter === stat.key ? null : stat.key)}
            className={`glass-card p-3 text-center transition-all duration-200 ${statusFilter === stat.key ? `ring-2 ${stat.ring}` : 'hover:bg-[var(--surface-card-hover)]'}`}>
            <div className="flex items-center justify-center gap-2">
              <stat.icon size={16} className={stat.color} />
              <span className={`text-lg font-bold ${stat.color}`}>{stat.count}</span>
            </div>
            <p className="text-[10px] text-[var(--tx-dim)] mt-1">{stat.label}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-col md:flex-row gap-4">
        <div className="flex-1">
          <SearchInput value={search} onChange={(v) => { setSearch(v); setCurrentPage(1) }} placeholder={t('glossary_search', 'Search glossary terms...')} />
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={() => { setSelectedLang(null); setCurrentPage(1) }}
            className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${selectedLang === null ? 'bg-ubuntu-orange text-white shadow-lg shadow-ubuntu-orange/20' : 'bg-[var(--surface-overlay)] text-[var(--tx-muted)] hover:text-[var(--tx-primary)]'}`}>
            {t('glossary_all', 'All')}
          </button>
          {langColumns.slice(1).map(lang => (
            <button key={lang.code} onClick={() => { setSelectedLang(selectedLang === lang.code ? null : lang.code); setCurrentPage(1) }}
              className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${selectedLang === lang.code ? 'bg-ubuntu-orange text-white shadow-lg shadow-ubuntu-orange/20' : 'bg-[var(--surface-overlay)] text-[var(--tx-muted)] hover:text-[var(--tx-primary)]'}`}>
              <span className="text-[10px] font-semibold opacity-70 mr-1">{lang.code.toUpperCase()}</span>{t(lang.labelKey, lang.label)}
            </button>
          ))}
        </div>
      </div>

      {/* Desktop Table */}
      <div className="glass-card overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="data-table responsive-table">
            <thead>
              <tr>
                {langColumns.map(lang => (
                  <th key={lang.code} className={selectedLang && selectedLang !== lang.code ? 'hidden' : ''}>
                    <span className="text-[10px] font-semibold opacity-70 mr-1">{lang.code.toUpperCase()}</span>{t(lang.labelKey, lang.label)}
                  </th>
                ))}
                <th className="w-24">{t('glossary_status', 'Status')}</th>
                {isLoggedIn && <th className="w-20">{t('glossary_actions', 'Actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {paginated.map(entry => {
                const s = getTranslationStatus(entry); const c = getTranslatedCount(entry)
                return (
                  <tr key={entry.id}>
                    <td data-label={t('glossary_english', 'English')} className="font-medium text-[var(--tx-primary)]">{entry.en}</td>
                    <td data-label={t('glossary_myanmar', 'Burmese')} className={`font-myanmar ${selectedLang && selectedLang !== 'my' ? 'hidden' : ''}`}>{entry.my || <span className="text-[var(--tx-faint)]">—</span>}</td>
                    <td data-label={t('glossary_shan', 'Shan')} className={`font-myanmar ${selectedLang && selectedLang !== 'shn' ? 'hidden' : ''}`}>{entry.shn || <span className="text-[var(--tx-faint)] italic">—</span>}</td>
                    <td data-label={t('glossary_mon', 'Mon')} className={`font-myanmar ${selectedLang && selectedLang !== 'mnw' ? 'hidden' : ''}`}>{entry.mnw || <span className="text-[var(--tx-faint)] italic">—</span>}</td>
                    <td data-label={t('glossary_karen', "S'gaw Karen")} className={`font-myanmar ${selectedLang && selectedLang !== 'ksw' ? 'hidden' : ''}`}>{entry.ksw || <span className="text-[var(--tx-faint)] italic">—</span>}</td>
                    <td data-label={t('glossary_status', 'Status')}>
                      {s === 'translated' && <span className="status-translated"><CheckCircle2 size={10} className="mr-1" />{t('glossary_full', 'Full')}</span>}
                      {s === 'partial' && <span className="status-partial"><Clock size={10} className="mr-1" />{c}/4</span>}
                      {s === 'pending' && <span className="status-pending">{t('glossary_pending', 'Pending')}</span>}
                    </td>
                    {isLoggedIn && (
                      <td data-label={t('glossary_actions', 'Actions')}>
                        <button onClick={() => { setEditingEntry(entry); setShowEditModal(true) }}
                          className="p-1.5 rounded-lg hover:bg-[var(--surface-overlay)] text-[var(--tx-dim)] hover:text-[var(--tx-primary)] transition-colors">
                          <Edit3 size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-3">
        {paginated.map(entry => {
          const s = getTranslationStatus(entry); const c = getTranslatedCount(entry)
          return (
            <div key={entry.id} className="glass-card p-4 space-y-3">
              <div className="flex items-start justify-between">
                <p className="font-medium text-[var(--tx-primary)] text-sm">{entry.en}</p>
                <div className="flex items-center gap-2">
                  {s === 'translated' && <span className="status-translated"><CheckCircle2 size={10} className="mr-1" />{t('glossary_full', 'Full')}</span>}
                  {s === 'partial' && <span className="status-partial"><Clock size={10} className="mr-1" />{c}/4</span>}
                  {s === 'pending' && <span className="status-pending">{t('glossary_pending', 'Pending')}</span>}
                  {isLoggedIn && (
                    <button onClick={() => { setEditingEntry(entry); setShowEditModal(true) }}
                      className="p-1 rounded-lg hover:bg-[var(--surface-overlay)] text-[var(--tx-dim)]">
                      <Edit3 size={12} />
                    </button>
                  )}
                </div>
              </div>
              <div className={`grid gap-2 ${selectedLang ? 'grid-cols-1' : 'grid-cols-2'}`}>
                {[{ code: 'my', label: t('glossary_myanmar', 'Burmese'), value: entry.my }, { code: 'shn', label: t('glossary_shan', 'Shan'), value: entry.shn }, { code: 'mnw', label: t('glossary_mon', 'Mon'), value: entry.mnw }, { code: 'ksw', label: t('glossary_karen', 'Karen'), value: entry.ksw }].filter(l => !selectedLang || l.code === selectedLang).map(l => (
                  <div key={l.code} className="text-xs">
                    <span className="text-[var(--tx-dim)]">{l.label}: </span>
                    {l.value ? <span className="font-myanmar text-[var(--tx-secondary)]">{l.value}</span> : <span className="text-[var(--tx-faint)] italic">—</span>}
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-12">
          <BookOpen className="mx-auto text-[var(--tx-faint)] mb-4" size={48} />
          <p className="text-[var(--tx-muted)] text-lg font-medium">
            {allEntries.length === 0
              ? t('glossary_empty', 'No glossary terms yet')
              : t('glossary_no_results', 'No terms match your search')}
          </p>
          <p className="text-[var(--tx-dim)] text-sm mt-1">
            {allEntries.length === 0
              ? t('glossary_empty_hint', 'The glossary is empty. Signed-in users can suggest the first term.')
              : t('glossary_no_results_hint', 'Try a different search term or clear filters')}
          </p>
        </div>
      )}

      <Pagination currentPage={currentPage} totalPages={totalPages} onPageChange={setCurrentPage} />
      </>
      )}

      {showSuggestionModal && (
        <SuggestionModal onClose={() => setShowSuggestionModal(false)} />
      )}

      {showEditModal && editingEntry && isLoggedIn && (
        <EditModal
          entry={editingEntry}
          onSave={handleUpdate}
          onDelete={handleDelete}
          onClose={() => { setShowEditModal(false); setEditingEntry(null) }}
        />
      )}

      {showAuthModal && (
        <AuthModal onClose={() => setShowAuthModal(false)} />
      )}
    </div>
  )
}
