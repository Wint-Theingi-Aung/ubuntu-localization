'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { Menu, LogIn, LogOut, Globe, ExternalLink, Shield } from 'lucide-react'
import AuthModal from './AuthModal'
import ThemeToggle from './ThemeToggle'
import TuxLogo from './TuxLogo'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/auth-context'
import { UI_LANGUAGES, lpUbuntuUrl } from '@/lib/constants'

interface HeaderProps {
  onMenuToggle?: () => void
}

const navItems = [
  { href: '/', labelKey: 'sidebar_dashboard', fallback: 'Dashboard' },
  { href: '/templates', labelKey: 'sidebar_templates', fallback: 'Templates' },
  { href: '/translate', labelKey: 'sidebar_translation', fallback: 'Translation' },
  { href: '/glossary', labelKey: 'sidebar_glossary', fallback: 'Glossary' },
  { href: '/guide', labelKey: 'sidebar_guide', fallback: 'Guide' },
  { href: '/contributors', labelKey: 'sidebar_contributors', fallback: 'Contributors' },
  { href: '/history', labelKey: 'sidebar_history', fallback: 'History' },
]

export default function Header({ onMenuToggle }: HeaderProps) {
  const [showAuthModal, setShowAuthModal] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const { t, lang, setLang } = useI18n()
  const { user, loading: authLoading, logout } = useAuth()
  const router = useRouter()
  const pathname = usePathname()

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
      <header className="fixed top-0 left-0 right-0 z-40 border-b border-[var(--border-theme)] bg-[var(--surface-sidebar)]/95 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-4 lg:px-6">
          <div className="h-16 flex items-center justify-between gap-4">
            {/* Brand */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={onMenuToggle}
                className="lg:hidden p-2 -ml-2 rounded-lg text-[var(--tx-secondary)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-card-hover)] transition-colors"
                aria-label={t('header_open_menu', 'Open menu')}
              >
                <Menu size={20} />
              </button>
              <Link href="/" className="flex items-center gap-2.5 min-w-0 group">
                <TuxLogo size={34} />
                <div className="min-w-0">
                  <p className="font-bold text-[var(--tx-primary)] text-sm sm:text-base leading-tight group-hover:text-ubuntu-orange transition-colors">Ubuntu</p>
                  <p className="hidden sm:block text-xs text-[var(--tx-dim)] font-medium tracking-wider uppercase truncate">
                    {t('app_title', 'Localization Tool')}
                  </p>
                </div>
              </Link>
            </div>

            {/* Desktop nav */}
            <nav className="hidden lg:flex items-center gap-1" aria-label={t('header_navigation', 'Main navigation')}>
              {navItems.map((item) => {
                const isActive = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href))
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isActive
                        ? 'text-ubuntu-orange-text bg-ubuntu-orange/10'
                        : 'text-[var(--tx-secondary)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-overlay)]'
                    }`}
                  >
                    {t(item.labelKey, item.fallback)}
                  </Link>
                )
              })}
              {!authLoading && user?.isAdmin && (
                <Link
                  href="/admin/glossary"
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2 ${
                    pathname.startsWith('/admin/glossary')
                      ? 'text-ubuntu-orange-text bg-ubuntu-orange/10'
                      : 'text-[var(--tx-secondary)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-overlay)]'
                  }`}
                >
                  <Shield size={14} />
                  <span>{t('sidebar_glossary_moderation', 'Glossary Moderation')}</span>
                  {pendingCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[1.1rem] h-4 px-1 rounded-full bg-amber-500 text-white text-xs font-bold leading-none">
                      {pendingCount}
                    </span>
                  )}
                </Link>
              )}
            </nav>

            {/* Right utilities */}
            <div className="flex items-center gap-2 sm:gap-3 ml-auto lg:ml-0">
              <a
                href={lpUbuntuUrl()}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden xl:inline-flex items-center gap-1.5 text-sm text-[var(--tx-secondary)] hover:text-ubuntu-orange transition-colors"
              >
                Launchpad <ExternalLink size={13} />
              </a>

              <div className="hidden sm:flex items-center gap-2 pl-2 sm:pl-3 border-l border-[var(--border-theme)]">
                <label className="sr-only" htmlFor="ui-language-select">{t('sidebar_interface_language', 'Interface Language')}</label>
                <div className="relative">
                  <Globe size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--tx-dim)]" />
                  <select
                    id="ui-language-select"
                    value={lang}
                    onChange={(e) => setLang(e.target.value as typeof lang)}
                    className="h-9 pl-8 pr-2 rounded-lg border border-[var(--border-theme)] bg-[var(--surface-input)] text-[var(--tx-primary)] text-xs sm:text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60 focus-visible:border-ubuntu-orange cursor-pointer max-w-[170px]"
                    aria-label={t('sidebar_interface_language', 'Interface Language')}
                  >
                    {UI_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.native})
                      </option>
                    ))}
                  </select>
                </div>
                <ThemeToggle />
              </div>

              {!authLoading && (
                user ? (
                  <div className="flex items-center gap-2">
                    <div className="hidden md:flex items-center gap-2 pl-2">
                      <div className="w-7 h-7 rounded-full bg-ubuntu-orange/20 flex items-center justify-center text-ubuntu-orange text-xs font-bold">
                        {user.username[0].toUpperCase()}
                      </div>
                      <div className="hidden xl:block">
                        <p className="text-sm text-[var(--tx-primary)] font-medium leading-tight">{user.displayName || user.username}</p>
                        <p className="text-xs text-[var(--tx-dim)] leading-tight">@{user.username}</p>
                      </div>
                    </div>
                    <button
                      onClick={() => { logout(); router.push('/') }}
                      className="p-2 rounded-lg text-[var(--tx-secondary)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-card-hover)] transition-colors"
                      title={t('auth_logout', 'Logout')}
                      aria-label={t('auth_logout', 'Logout')}
                    >
                      <LogOut size={18} />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setShowAuthModal(true)}
                    className="btn-primary flex items-center gap-2 text-sm px-3 sm:px-4"
                  >
                    <LogIn size={16} />
                    <span className="hidden sm:inline">{t('auth_login_title', 'Sign In')}</span>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      </header>

      {showAuthModal && <AuthModal onClose={() => setShowAuthModal(false)} />}
    </>
  )
}
