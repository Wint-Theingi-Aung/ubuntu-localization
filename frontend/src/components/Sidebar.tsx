'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  LayoutDashboard,
  FileCode,
  Languages,
  BookOpen,
  BookMarked,
  Users,
  History,
  X,
  Github,
  ExternalLink,
  Globe,
  Shield,
} from 'lucide-react'
import TuxLogo from './TuxLogo'
import ThemeToggle from './ThemeToggle'
import { useI18n } from '@/lib/i18n'
import { UI_LANGUAGES } from '@/lib/constants'
import { useAuth } from '@/lib/auth-context'

const HIT_STORAGE_KEY = 'ubuntu-localization-hits'

function HitCounter() {
  const [totalHits, setTotalHits] = useState<number | null>(null)
  const [mounted, setMounted] = useState(false)
  const { t } = useI18n()

  useEffect(() => {
    setMounted(true)
    try {
      const raw = localStorage.getItem(HIT_STORAGE_KEY)
      let total = 1

      if (raw) {
        const data = JSON.parse(raw)
        total = (data.total || 0) + 1
      }

      localStorage.setItem(HIT_STORAGE_KEY, JSON.stringify({ total }))
      setTotalHits(total)
    } catch {
      // localStorage unavailable
    }
  }, [])

  if (!mounted || totalHits === null) return null

  return (
    <span className="text-[10px] text-[var(--tx-faint)]" title={t('sidebar_hit_counter', 'Hit Counter')}>
      👁 {totalHits.toLocaleString('en-US')}
    </span>
  )
}

interface SidebarProps {
  isOpen: boolean
  onClose: () => void
}

const navItems = [
  { href: '/', labelKey: 'sidebar_dashboard', icon: LayoutDashboard, fallback: 'Dashboard' },
  { href: '/templates', labelKey: 'sidebar_templates', icon: FileCode, fallback: 'Templates' },
  { href: '/translate', labelKey: 'sidebar_translation', icon: Languages, fallback: 'Translation' },
  { href: '/glossary', labelKey: 'sidebar_glossary', icon: BookOpen, fallback: 'Glossary' },
  { href: '/guide', labelKey: 'sidebar_guide', icon: BookMarked, fallback: 'Guide' },
  { href: '/contributors', labelKey: 'sidebar_contributors', icon: Users, fallback: 'Contributors' },
  { href: '/history', labelKey: 'sidebar_history', icon: History, fallback: 'History' },
]

const uiLanguages = UI_LANGUAGES

export default function Sidebar({ isOpen, onClose }: SidebarProps) {
  const { lang, setLang, t } = useI18n()
  const pathname = usePathname()
  const { user, loading: authLoading } = useAuth()
  const [pendingCount, setPendingCount] = useState(0)

  const fetchPendingCount = useCallback(async () => {
    if (!user?.isAdmin) { setPendingCount(0); return }
    try {
      const res = await fetch('/api/glossary/suggestions?countOnly=true', { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        setPendingCount(data.count || 0)
      }
    } catch {}
  }, [user?.isAdmin])

  useEffect(() => { fetchPendingCount() }, [fetchPendingCount])

  useEffect(() => {
    if (!user?.isAdmin) return
    const interval = setInterval(fetchPendingCount, 30000)
    return () => clearInterval(interval)
  }, [user?.isAdmin, fetchPendingCount])

  return (
    <>
      {/* Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 lg:hidden"
          onClick={onClose}
        />
      )}

      {/* Mobile navigation drawer */}
      <aside
        className={`fixed top-0 left-0 h-full w-72 max-w-[85vw] sidebar-glass z-50 transform transition-transform duration-300 ease-out overflow-y-auto lg:hidden ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label={t('header_navigation', 'Main navigation')}
      >
        <div className="flex flex-col h-full sidebar-logo-bg">
          {/* Logo + Close */}
          <div className="relative p-5 pr-12 border-b border-[var(--border-theme)]">
            <button
              onClick={onClose}
              className="absolute top-3 right-3 p-2 rounded-lg text-[var(--tx-muted)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-card-hover)] transition-colors"
              aria-label={t('header_close_menu', 'Close menu')}
            >
              <X size={20} />
            </button>
            <Link href="/" className="flex items-center gap-3 group">
              <div className="relative">
                <TuxLogo size={40} />
              </div>
              <div>
                <h1 className="font-bold text-[var(--tx-primary)] text-base group-hover:text-ubuntu-orange transition-colors">
                  Ubuntu
                </h1>
                <p className="text-[10px] text-[var(--tx-dim)] font-medium tracking-wider uppercase">
                  {t('app_title', 'Localization Tool')}
                </p>
              </div>
            </Link>
          </div>

          {/* Navigation */}
          <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
            {navItems.map((item) => {
              const isActive = pathname === item.href ||
                (item.href !== '/' && pathname.startsWith(item.href))

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onClose}
                  className={`sidebar-link relative ${isActive ? 'active' : ''}`}
                >
                  <item.icon size={18} />
                  <span>{t(item.labelKey, item.fallback)}</span>
                </Link>
              )
            })}

            {/* Admin-only: Glossary Moderation */}
            {!authLoading && user?.isAdmin && (
              <Link
                href="/admin/glossary"
                onClick={onClose}
                className={`sidebar-link relative ${pathname.startsWith('/admin/glossary') ? 'active' : ''}`}
              >
                <Shield size={18} />
                <span>{t('sidebar_glossary_moderation', 'Glossary Moderation')}</span>
                {pendingCount > 0 && (
                  <span className="ml-auto inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-amber-500 text-white text-[10px] font-bold leading-none">
                    {pendingCount}
                  </span>
                )}
              </Link>
            )}
          </nav>

          {/* Mobile utility controls (desktop uses header controls) */}
          <div className="lg:hidden p-3 border-t border-[var(--border-theme)] space-y-3">
            <div className="flex items-center justify-between gap-3 px-1">
              <p className="text-[10px] text-[var(--tx-faint)] font-semibold uppercase tracking-wider">
                {t('header_appearance', 'Appearance')}
              </p>
              <ThemeToggle />
            </div>
            <div className="space-y-2 px-1">
              <label htmlFor="sidebar-ui-language-select" className="flex items-center gap-2 text-[10px] text-[var(--tx-faint)] font-semibold uppercase tracking-wider">
                <Globe size={12} className="text-[var(--tx-dim)]" />
                {t('sidebar_interface_language', 'Interface Language')}
              </label>
              <select
                id="sidebar-ui-language-select"
                value={lang}
                onChange={(e) => setLang(e.target.value as typeof lang)}
                className="w-full h-9 px-3 rounded-lg border border-[var(--border-theme)] bg-[var(--surface-input)] text-[var(--tx-primary)] text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60 focus-visible:border-ubuntu-orange"
                aria-label={t('sidebar_interface_language', 'Interface Language')}
              >
                {uiLanguages.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.name} ({language.native})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Footer */}
          <div className="p-3 border-t border-[var(--border-theme)]">
            <a
              href="https://github.com/Wint-Theingi-Aung/ubuntu-localization"
              target="_blank"
              rel="noopener noreferrer"
              className="sidebar-link text-xs"
            >
              <Github size={16} />
              <span>{t('sidebar_view_github', 'View on GitHub')}</span>
              <ExternalLink size={12} className="ml-auto opacity-40" />
            </a>
            <div className="mt-3 px-4 flex items-center justify-between">
              <p className="text-[10px] text-[var(--tx-faint)]">
                v3.1.0
              </p>
              <HitCounter />
              <p className="text-[10px] text-[var(--tx-faint)]">
                Next.js + Tailwind
              </p>
            </div>
          </div>
        </div>
      </aside>
    </>
  )
}
