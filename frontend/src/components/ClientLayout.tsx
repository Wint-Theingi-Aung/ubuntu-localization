'use client'

import { type ReactNode, useEffect, useState, useCallback } from 'react'
import Sidebar from '@/components/Sidebar'
import Header from '@/components/Header'
import OpenSourceSection from '@/components/OpenSourceSection'
import { useI18n } from '@/lib/i18n'

export function ClientLayout({ children }: { children: ReactNode }) {
  const { lang } = useI18n()
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const toggleSidebar = useCallback(() => setSidebarOpen(prev => !prev), [])
  const closeSidebar = useCallback(() => setSidebarOpen(false), [])

  // Dynamically update <html lang="..."> for SEO and accessibility
  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])

  return (
    <div className="min-h-screen bg-[var(--surface-page)]">
      <Header onMenuToggle={toggleSidebar} />
      <Sidebar isOpen={sidebarOpen} onClose={closeSidebar} />
      <main className="pt-16">
        {children}
        {/* Global CTA — one instance for every user-facing page. */}
        <OpenSourceSection />
      </main>
    </div>
  )
}
