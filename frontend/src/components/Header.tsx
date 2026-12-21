'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Menu, LogIn, LogOut, Globe } from 'lucide-react'
import AuthModal from './AuthModal'
import ThemeToggle from './ThemeToggle'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/lib/auth-context'
import { UI_LANGUAGES } from '@/lib/constants'

interface HeaderProps {
  onMenuToggle?: () => void
}

export default function Header({ onMenuToggle }: HeaderProps) {
  const [showAuthModal, setShowAuthModal] = useState(false)
  const { t, lang, setLang } = useI18n()
  const { user, loading: authLoading, logout } = useAuth()
  const router = useRouter()

  return (
    <>
      <header className="fixed top-0 left-0 right-0 lg:left-64 h-14 z-50 flex items-center justify-between gap-3 px-4 lg:px-6 border-b border-[var(--border-theme)] bg-[var(--surface-sidebar)]/95 backdrop-blur-sm">
        {/* Mobile menu button */}
        <button
          onClick={onMenuToggle}
          className="lg:hidden p-2 rounded-lg text-[var(--tx-muted)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-card-hover)] transition-colors"
          aria-label={t('header_open_menu', 'Open menu')}
        >
          <Menu size={20} />
        </button>

        {/* Spacer for desktop (sidebar takes left side) */}
        <div className="hidden lg:block" />

        <div className="flex items-center gap-2 sm:gap-3 ml-auto">
          {/* Utility controls: language + theme (desktop/tablet header) */}
          <div className="hidden sm:flex items-center gap-2 pr-2 sm:pr-3 border-r border-[var(--border-theme)]">
            <label className="sr-only" htmlFor="ui-language-select">{t('sidebar_interface_language', 'Interface Language')}</label>
            <div className="relative">
              <Globe size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--tx-dim)]" />
              <select
                id="ui-language-select"
                value={lang}
                onChange={(e) => setLang(e.target.value as typeof lang)}
                className="h-9 pl-8 pr-2 rounded-lg border border-[var(--border-theme)] bg-[var(--surface-input)] text-[var(--tx-primary)] text-xs sm:text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ubuntu-orange/60 focus-visible:border-ubuntu-orange cursor-pointer"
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

          {/* Auth section */}
          <div className="flex items-center gap-2 sm:gap-3">
            {!authLoading && (
              user ? (
                <div className="flex items-center gap-2 sm:gap-3">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-full bg-ubuntu-orange/20 flex items-center justify-center text-ubuntu-orange text-xs font-bold">
                      {user.username[0].toUpperCase()}
                    </div>
                    <div className="hidden md:block">
                      <p className="text-sm text-[var(--tx-primary)] font-medium leading-tight">{user.displayName || user.username}</p>
                      <p className="text-[10px] text-[var(--tx-dim)] leading-tight">@{user.username}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      logout()
                      router.push('/')
                    }}
                    className="p-2 rounded-lg text-[var(--tx-muted)] hover:text-[var(--tx-primary)] hover:bg-[var(--surface-card-hover)] transition-colors"
                    title={t('auth_logout', 'Logout')}
                    aria-label={t('auth_logout', 'Logout')}
                  >
                    <LogOut size={18} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowAuthModal(true)}
                  className="btn-primary flex items-center gap-2 text-sm px-3 sm:px-5"
                >
                  <LogIn size={16} />
                  <span>{t('auth_login_title', 'Sign In')}</span>
                </button>
              )
            )}
          </div>
        </div>
      </header>

      {showAuthModal && <AuthModal onClose={() => setShowAuthModal(false)} />}
    </>
  )
}
