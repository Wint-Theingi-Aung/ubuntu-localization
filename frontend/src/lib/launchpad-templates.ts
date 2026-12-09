import { lpLanguageUrl } from './constants'
import { fetchLaunchpadText } from './launchpad-fetch'
import { countTemplateRows, parseNextPageUrl, parseResultsTotal, parseTemplatePage } from './launchpad-stats'
import type { TranslationTemplate } from './types'

/** Fetch a complete language listing or fail; partial pages must never become totals. */
export async function fetchLanguageTemplates(
  lang: string,
  fetchText: (url: string) => Promise<string> = fetchLaunchpadText,
  onFirstPage?: (html: string) => void
): Promise<TranslationTemplate[]> {
  let url: string | null = `${lpLanguageUrl(lang)}/+index?batch=300&start=0`
  let expectedTotal: number | null = null
  const visited = new Set<string>()
  const templates = new Map<string, TranslationTemplate>()

  while (url) {
    if (visited.has(url) || visited.size >= 100) throw new Error(`Launchpad pagination loop for ${lang}`)
    visited.add(url)
    const html = await fetchText(url)
    if (visited.size === 1 && onFirstPage) onFirstPage(html)
    const total = parseResultsTotal(html)
    if (total === null) throw new Error(`Launchpad result count missing for ${lang}`)
    if (expectedTotal !== null && total !== expectedTotal) throw new Error(`Launchpad listing changed during pagination for ${lang}; retry`)
    expectedTotal = total
    const rows = parseTemplatePage(html, lang)
    if (rows.length !== countTemplateRows(html)) throw new Error(`Unparsed Launchpad template rows for ${lang}`)
    for (const row of rows) {
      const key = `${row.sourcePackage}/${row.name}`
      if (templates.has(key)) throw new Error(`Duplicate Launchpad template ${key} for ${lang}`)
      templates.set(key, row)
    }
    const next = parseNextPageUrl(html, url)
    if (next && rows.length === 0) throw new Error(`Empty Launchpad page with a next link for ${lang}`)
    url = next
  }

  if (expectedTotal === null || templates.size !== expectedTotal) {
    throw new Error(`Launchpad returned ${templates.size} of ${expectedTotal} templates for ${lang}`)
  }
  return [...templates.values()]
}
