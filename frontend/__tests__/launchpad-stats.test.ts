/**
 * Launchpad parsing/aggregation tests.
 *
 * Fixtures mirror the public Launchpad HTML/JSON shapes; expected totals are
 * the values verified against
 * https://translations.launchpad.net/ubuntu/stonking/+lang/my/ (552
 * templates, 401,656 source messages, 324,340 untranslated, 161 need review)
 * and https://launchpad.net/~ubuntu-l10n-my (116 active members).
 */

import {
  countTemplateRows,
  deriveTotalMessages,
  mergeStats,
  normalizeContributors,
  parseLanguageOverview,
  parseResultsTotal,
  parseTemplatePage,
  statsFromOverview,
  statsFromTemplates,
  sumKarma,
} from '../src/lib/launchpad-stats'

const overviewRow = (lang: string, pct: string, counts: number[]) => `
<tr class="preferred-language">
  <td><a href="/ubuntu/stonking/+lang/${lang}">Language</a></td>
  <td>
    <span class="sortkey">080.75</span>
    <img alt=" ${100 - parseFloat(pct)}% translated " title="Translated: ${100 - parseFloat(pct)} %" />
    <img alt=" ${pct}% untranslated" title=" Untranslated: ${pct} %" />
  </td>
  ${counts.map(n => `<td><span class="sortkey">${String(n).padStart(3, '0')}</span>${n}</td>`).join('')}
</tr>`

describe('parseLanguageOverview', () => {
  it('reads untranslated, need-review, changed and contributor counts', () => {
    const html = overviewRow('my', '80.75069213456291', [324340, 161, 192, 63])
    expect(parseLanguageOverview(html, 'my')).toEqual({
      untranslatedPct: 80.75069213456291,
      untranslated: 324340,
      needReview: 161,
      changed: 192,
      contributors: 63,
    })
  })

  it('does not match a different language whose code starts with the same letters', () => {
    const html =
      overviewRow('myv', '50', [10, 0, 0, 1]) +
      overviewRow('my', '80.75069213456291', [324340, 161, 192, 63])
    expect(parseLanguageOverview(html, 'my')?.untranslated).toBe(324340)
  })

  it('returns null when the language is absent', () => {
    expect(parseLanguageOverview(overviewRow('my', '80.75', [1, 0, 0, 0]), 'ksw')).toBeNull()
  })
})

describe('deriveTotalMessages', () => {
  it('recovers the exact total for the current series and language', () => {
    expect(deriveTotalMessages(324340, 80.75069213456291)).toBe(401656)
  })

  it('recovers the total when nothing is translated', () => {
    expect(deriveTotalMessages(401656, 100)).toBe(401656)
  })

  it('returns null when no total can be recovered (0% untranslated)', () => {
    expect(deriveTotalMessages(0, 0)).toBeNull()
    expect(deriveTotalMessages(123, 0)).toBeNull()
  })

  it('returns null when the percentage and count disagree', () => {
    expect(deriveTotalMessages(100, 49.999)).toBeNull()
  })

  it('rejects invalid percentages', () => {
    expect(deriveTotalMessages(100, -1)).toBeNull()
    expect(deriveTotalMessages(100, 101)).toBeNull()
    expect(deriveTotalMessages(100, Number.NaN)).toBeNull()
  })
})

describe('parseResultsTotal', () => {
  it('reads the result count from an index page', () => {
    expect(parseResultsTotal('<p>1 &rarr; 75 of 552 results</p>')).toBe(552)
  })

  it('handles thousands separators', () => {
    expect(parseResultsTotal('1 → 300 of 1,234 results')).toBe(1234)
  })

  it('returns null when no range is shown', () => {
    expect(parseResultsTotal('<p>No results</p>')).toBeNull()
  })
})

describe('parseTemplatePage', () => {
  const templateRow = (name: string, pkg: string, lang: string, values: number[]) => `
<tr id="ubuntu/stonking/+source/${pkg}/+pots/${name}/${lang}">
  <td class="template-name">
    <a href="https://translations.launchpad.net/ubuntu/stonking/+source/${pkg}/+pots/${name}/${lang}/+translate">${name}</a>
  </td>
  <td>98.0 2.00</td>
  ${values.map(v => `<td><span class="sortkey">${v}</span>${v}</td>`).join('')}
</tr>`

  it('parses a template row into exact counts', () => {
    const html = templateRow('aa-enabled', 'apparmor', 'my', [1, 0, 0, 9])
    expect(parseTemplatePage(html, 'my')).toEqual([
      {
        name: 'aa-enabled',
        sourcePackage: 'apparmor',
        total: 9,
        translated: 8,
        untranslated: 1,
        needReview: 0,
        changed: 0,
        completionPct: 88.89,
      },
    ])
  })

  it('ignores rows for another language', () => {
    const html = templateRow('aa-enabled', 'apparmor', 'shn', [1, 0, 0, 9])
    expect(parseTemplatePage(html, 'my')).toEqual([])
  })

  it('counts raw rows for pagination', () => {
    const html =
      templateRow('aa-enabled', 'apparmor', 'my', [1, 0, 0, 9]) +
      templateRow('accounts-service', 'accountsservice', 'my', [2, 1, 0, 12])
    expect(countTemplateRows(html)).toBe(2)
    expect(parseTemplatePage(html, 'my')).toHaveLength(2)
  })
})

describe('statsFromTemplates', () => {
  it('sums the verified series totals', () => {
    const templates = [
      {
        name: 'a', sourcePackage: 'pkg-a', total: 179959, translated: 58369,
        untranslated: 121590, needReview: 147, changed: 131, completionPct: 0,
      },
      {
        name: 'b', sourcePackage: 'pkg-b', total: 221697, translated: 18947,
        untranslated: 202750, needReview: 14, changed: 61, completionPct: 0,
      },
    ]
    expect(statsFromTemplates(templates)).toEqual({
      templateCount: 2,
      totalMessages: 401656,
      translated: 77316,
      untranslated: 324340,
      needReview: 161,
      changed: 192,
      contributors: 0,
      completionPct: 19.25,
    })
  })
})

describe('statsFromOverview + mergeStats', () => {
  it('keeps exact message counts and adds the overview contributor count', () => {
    const row = {
      untranslatedPct: 80.75069213456291,
      untranslated: 324340,
      needReview: 161,
      changed: 192,
      contributors: 63,
    }
    const total = deriveTotalMessages(row.untranslated, row.untranslatedPct)!
    const overview = statsFromOverview(row, total)
    expect(overview.totalMessages).toBe(401656)
    expect(overview.translated).toBe(77316)
    expect(overview.contributors).toBe(63)

    const exact = { ...overview, templateCount: 552, contributors: 0 }
    expect(mergeStats(exact, row).contributors).toBe(63)
    expect(mergeStats(exact, null).contributors).toBe(0)
  })
})

describe('normalizeContributors', () => {
  it('matches Launchpad names and karma, skipping teams and duplicates', () => {
    const contributors = normalizeContributors(
      [
        { name: 'wint-theingi-aung', display_name: 'Wint Theingi Aung', karma: 105146 },
        { name: 'rockrock2222222', display_name: 'Rockworld', karma: '7149' },
        { name: 'wint-theingi-aung', display_name: 'Wint Theingi Aung', karma: 105146 },
        { name: 'ubuntu-mm', display_name: 'Ubuntu Myanmar LoCo Team', is_team: true, karma: 0 },
        { name: '', display_name: 'Nameless', karma: 5 },
      ],
      'Burmese Localization Team'
    )

    expect(contributors.map(c => [c.username, c.karma])).toEqual([
      ['wint-theingi-aung', 105146],
      ['rockrock2222222', 7149],
    ])
    expect(contributors[0].web_link).toBe('https://launchpad.net/~wint-theingi-aung')
    expect(contributors[0].teams).toEqual(['Burmese Localization Team'])
    expect(sumKarma(contributors)).toBe(112295)
  })

  it('orders equal karma by display name', () => {
    const contributors = normalizeContributors(
      [
        { name: 'zeta', display_name: 'Zeta', karma: 0 },
        { name: 'alpha', display_name: 'Alpha', karma: 0 },
      ],
      'Team'
    )
    expect(contributors.map(c => c.username)).toEqual(['alpha', 'zeta'])
  })
})
