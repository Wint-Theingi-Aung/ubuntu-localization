'use client'

import { Github, ExternalLink } from 'lucide-react'
import { useI18n } from '@/lib/i18n'

const GITHUB_REPO_URL = 'https://github.com/Wint-Theingi-Aung/ubuntu-localization'

/**
 * Global "Open Source Project" call-to-action.
 *
 * Rendered once from ClientLayout so every user-facing page shows it near
 * the bottom, above the footer (pages must not render it themselves).
 */
export default function OpenSourceSection() {
  const { t } = useI18n()

  return (
    <section
      aria-label={t('dashboard_open_source', 'Open Source Project')}
      className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-8 mt-8 border-t border-[var(--border-theme)] flex flex-col md:flex-row items-start md:items-center justify-between gap-4"
    >
      <div className="flex items-center gap-4 min-w-0">
        <Github className="text-[var(--tx-muted)] shrink-0" size={22} aria-hidden="true" />
        <div className="min-w-0">
          <h3 className="font-semibold text-[var(--tx-primary)]">{t('dashboard_open_source', 'Open Source Project')}</h3>
          <p className="text-sm text-[var(--tx-muted)]">{t('dashboard_contribute_cta', 'Contribute on GitHub — star, fork, and help translate Ubuntu')}</p>
        </div>
      </div>
      <a
        href={GITHUB_REPO_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-2 text-sm text-ubuntu-orange-text hover:underline font-medium shrink-0"
      >
        {t('dashboard_view_github', 'View on GitHub')}
        <ExternalLink size={14} />
      </a>
    </section>
  )
}
