import { fetchLanguageTemplates } from '../src/lib/launchpad-templates'
import { parseTemplatePage, statsFromTemplates } from '../src/lib/launchpad-stats'
import { LANGUAGES, UBUNTU_RELEASE, lpLanguageUrl, lpTranslateUrl, lpUbuntuUrl } from '../src/lib/constants'

const row = (lang: string, pkg = 'example', missing = 3) => `
<tr id="${pkg}"><td class="template-name"><a href="/ubuntu/tenacious/+source/${pkg}/+pots/example/${lang}/+translate">example</a></td>
<td><span class="sortkey">70.0</span><img alt=" 70.0% translated " /></td>
<td><span class="sortkey">${missing}</span>${missing}</td><td><span class="sortkey">2</span>2</td><td><span class="sortkey">1</span>1</td><td>10</td>
<td><span class="sortkey">2026-04-11 13:52:06 UTC</span><time datetime="2026-04-11T13:52:06+00:00">2026-04-11</time></td>
<td><a href="https://launchpad.net/~translator">Translator &amp; reviewer</a></td></tr>`
const page = (rows: string, total: number, next?: string) => `<p>1 &rarr; 1 of ${total} results</p>${rows}${next ? `<a class="next" rel="next" href="${next}">Next</a>` : ''}`

it('uses Tenacious and the official Ubuntu landing page', () => {
  expect(UBUNTU_RELEASE).toBe('tenacious')
  expect(lpUbuntuUrl()).toBe('https://translations.launchpad.net/ubuntu/')
  for (const { code } of LANGUAGES) {
    expect(lpLanguageUrl(code)).toBe(`https://translations.launchpad.net/ubuntu/tenacious/+lang/${code}`)
    expect(lpTranslateUrl('example', code, 'pkg')).toBe(`https://translations.launchpad.net/ubuntu/tenacious/+source/pkg/+pots/example/${code}/+translate`)
  }
})

it.each(['my', 'mnw', 'ksw', 'shn'])('follows the actual next link and sums exact %s counts', async lang => {
  const next = `${lpLanguageUrl(lang)}/+index?batch=75&memo=1&start=1`
  const fetchText = jest.fn()
    .mockResolvedValueOnce(page(row(lang), 2, next.replace(/&/g, '&amp;')))
    .mockResolvedValueOnce(page(row(lang, 'another', 7), 2))
  const templates = await fetchLanguageTemplates(lang, fetchText)
  expect(fetchText.mock.calls).toEqual([
    [`${lpLanguageUrl(lang)}/+index?batch=300&start=0`], [next],
  ])
  expect(templates).toHaveLength(2)
  expect(statsFromTemplates(templates)).toMatchObject({ templateCount: 2, totalMessages: 20, translated: 10, untranslated: 10, needReview: 4, changed: 2, completionPct: 50 })
})

it('preserves displayed status, date, and editor independently of exact count percentages', () => {
  expect(parseTemplatePage(row('my', 'example', 1), 'my')[0]).toMatchObject({
    completionPct: 90, status: '70.0%', lastEdited: '2026-04-11',
    lastEditedAt: '2026-04-11T13:52:06+00:00', lastEditedBy: 'Translator & reviewer',
    lastEditedByUrl: 'https://launchpad.net/~translator',
  })
})

it('keeps independent language totals and never substitutes Burmese data', async () => {
  const results = await Promise.all(['my', 'mnw', 'ksw', 'shn'].map(async (lang, i) => {
    const templates = await fetchLanguageTemplates(lang, async () => page(row(lang, lang, i + 1), 1))
    return statsFromTemplates(templates).untranslated
  }))
  expect(results).toEqual([1, 2, 3, 4])
})

it('rejects a truncated listing even if its short page looks like the last page', async () => {
  await expect(fetchLanguageTemplates('my', async () => page(row('my'), 2))).rejects.toThrow('1 of 2')
})
it('rejects rows that failed to parse instead of silently omitting them', async () => {
  await expect(fetchLanguageTemplates('my', async () => page(row('shn'), 1))).rejects.toThrow('Unparsed')
})
it('rejects duplicate rows rather than counting a repeated page', async () => {
  const next = `${lpLanguageUrl('my')}/+index?start=1`
  const fetchText = jest.fn().mockResolvedValueOnce(page(row('my'), 2, next)).mockResolvedValueOnce(page(row('my'), 2))
  await expect(fetchLanguageTemplates('my', fetchText)).rejects.toThrow('Duplicate')
})
it('rejects pagination loops', async () => {
  const url = `${lpLanguageUrl('my')}/+index?batch=300&start=0`
  await expect(fetchLanguageTemplates('my', async () => page(row('my'), 2, url))).rejects.toThrow('loop')
})
it('rejects pagination into another language', async () => {
  await expect(fetchLanguageTemplates('my', async () => page(row('my'), 2, `${lpLanguageUrl('shn')}/+index?start=1`))).rejects.toThrow('requested language')
})
it('rejects a changing result count during pagination', async () => {
  const next = `${lpLanguageUrl('my')}/+index?start=1`
  const fetchText = jest.fn().mockResolvedValueOnce(page(row('my'), 2, next)).mockResolvedValueOnce(page(row('my', 'another'), 3))
  await expect(fetchLanguageTemplates('my', fetchText)).rejects.toThrow('changed during')
})
it('rejects a page with no authoritative result count', async () => {
  await expect(fetchLanguageTemplates('my', async () => row('my'))).rejects.toThrow('count missing')
})

it('exposes the first page (with contributor metadata) exactly once', async () => {
  const seen: string[] = []
  const next = `${lpLanguageUrl('my')}/+index?batch=1&start=1`
  const fetchText = jest.fn()
    .mockResolvedValueOnce(page(row('my'), 2, next.replace(/&/g, '&amp;')).replace('<p>', '<p>"contributor_count": 63, '))
    .mockResolvedValueOnce(page(row('my', 'another'), 2))
  await fetchLanguageTemplates('my', fetchText, html => { seen.push(html) })
  expect(seen).toHaveLength(1)
  expect(seen[0]).toContain('"contributor_count": 63')
})
