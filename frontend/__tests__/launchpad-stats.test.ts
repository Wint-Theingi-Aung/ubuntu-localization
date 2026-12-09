/**
 * Launchpad parsing/aggregation tests.
 *
 * Fixtures mirror the public Launchpad HTML/JSON shapes; expected totals are
 * the values verified against
 * https://translations.launchpad.net/ubuntu/tenacious/+lang/my/ (552
 * templates, 400,782 source messages, 324,052 untranslated, 161 need review,
 * 192 changed) and https://launchpad.net/~ubuntu-l10n-my (116 active members).
 */

import {
  countTemplateRows,
  deriveTotalMessages,
  mergeStats,
  normalizeContributors,
  parseContributorCount,
  parseLanguageOverview,
  parseResultsTotal,
  parseTemplatePage,
  statsFromOverview,
  statsFromTemplates,
  sumKarma,
} from '../src/lib/launchpad-stats'

const overviewRow = (lang: string, pct: string, counts: number[]) => `
<tr class="preferred-language">
  <td><a href="/ubuntu/tenacious/+lang/${lang}">Language</a></td>
  <td>
    <span class="sortkey">080.75</span>
    <img alt=" ${100 - parseFloat(pct)}% translated " title="Translated: ${100 - parseFloat(pct)} %" />
    <img alt=" ${pct}% untranslated" title=" Untranslated: ${pct} %" />
  </td>
  ${counts.map(n => `<td><span class="sortkey">${String(n).padStart(3, '0')}</span>${n}</td>`).join('')}
</tr>`

describe('parseContributorCount', () => {
  it('reads Launchpad embedded contributor_count', () => {
    expect(parseContributorCount('<script id="json-cache-script">{"contributor_count": 63}</script>')).toBe(63)
    expect(parseContributorCount('"contributor_count":0')).toBe(0)
    expect(parseContributorCount('"contributor_count": 39, "x": 1')).toBe(39)
  })

  it('returns null when absent, never a fake zero', () => {
    expect(parseContributorCount('<html>no cache</html>')).toBeNull()
  })
})

describe('parseLanguageOverview', () => {
  it('reads untranslated, need-review, changed and contributor counts', () => {
    const html = overviewRow('my', '80.85335209819613', [324019, 161, 192, 63])
    expect(parseLanguageOverview(html, 'my')).toEqual({
      untranslatedPct: 80.85335209819613,
      untranslated: 324019,
      needReview: 161,
      changed: 192,
      contributors: 63,
    })
  })

  it('does not match a different language whose code starts with the same letters', () => {
    const html =
      overviewRow('myv', '50', [10, 0, 0, 1]) +
      overviewRow('my', '80.85335209819613', [324019, 161, 192, 63])
    expect(parseLanguageOverview(html, 'my')?.untranslated).toBe(324019)
  })

  it('returns null when the language is absent', () => {
    expect(parseLanguageOverview(overviewRow('my', '80.75', [1, 0, 0, 0]), 'ksw')).toBeNull()
  })
})

describe('deriveTotalMessages', () => {
  it('recovers the exact total for the current series and language', () => {
    expect(deriveTotalMessages(324019, 80.85335209819613)).toBe(400749)
  })

  it('recovers the total when nothing is translated', () => {
    expect(deriveTotalMessages(400749, 100)).toBe(400749)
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
<tr id="ubuntu/tenacious/+source/${pkg}/+pots/${name}/${lang}">
  <td class="template-name">
    <a href="https://translations.launchpad.net/ubuntu/tenacious/+source/${pkg}/+pots/${name}/${lang}/+translate">${name}</a>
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
        status: '88.89%',
        lastEdited: null,
        lastEditedAt: null,
        lastEditedBy: null,
        lastEditedByUrl: null,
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

  it('parses a row captured verbatim from Launchpad', () => {
    const html = `
        <tr id="gnome-remote-desktop">
          <td class="template-name">
            <a href="/ubuntu/tenacious/+source/gnome-remote-desktop/+pots/gnome-remote-desktop/my/+translate">gnome-remote-desktop</a>
          </td>
          <td>
            
            <span class="sortkey">98.0</span>
            <span style="white-space: nowrap">

<span class="sortkey">002.00</span>

<img height="10" src="/@@/green-bar" style="height: 1em;" alt=" 98.0% translated " title="Translated: 98.0 %" width="98.0" /><img height="10" src="/@@/red-bar" style="height: 1em;" alt=" 2.0% untranslated" title=" Untranslated: 2.0 %
  " width="2.0" />

</span>
          </td>
          <td>
            <span class="sortkey">1</span>
            <a href="/ubuntu/tenacious/+source/gnome-remote-desktop/+pots/gnome-remote-desktop/my/+translate?show=untranslated">1</a>
            
          </td>
          <td>
            <span class="sortkey">0</span>
            
            
                &mdash;
            
          </td>
          <td>
            <span class="sortkey">0</span>
            
            
                &mdash;
            
          </td>
          <td>50</td>
          <td id="gnome-remote-desktop-time">
            <span class="sortkey">2026-04-11 13:52:06 UTC</span>
            <time title="2026-04-11 13:52:06 UTC" datetime="2026-04-11T13:52:06.667816+00:00">2026-04-11</time>
            
          </td>
          <td id="gnome-remote-desktop-person">
            
              <a href="https://launchpad.net/~wint-theingi-aung">Wint Theingi Aung</a>
            
            
          </td>
        </tr>`
    expect(parseTemplatePage(html, 'my')).toEqual([
      {
        name: 'gnome-remote-desktop',
        sourcePackage: 'gnome-remote-desktop',
        total: 50,
        translated: 49,
        untranslated: 1,
        needReview: 0,
        changed: 0,
        completionPct: 98,
        status: '98.0%',
        lastEdited: '2026-04-11',
        lastEditedAt: '2026-04-11T13:52:06.667816+00:00',
        lastEditedBy: 'Wint Theingi Aung',
        lastEditedByUrl: 'https://launchpad.net/~wint-theingi-aung',
      },
    ])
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
        name: 'b', sourcePackage: 'pkg-b', total: 220790, translated: 18361,
        untranslated: 202429, needReview: 14, changed: 61, completionPct: 0,
      },
    ]
    expect(statsFromTemplates(templates)).toEqual({
      templateCount: 2,
      totalMessages: 400749,
      translated: 76730,
      untranslated: 324019,
      needReview: 161,
      changed: 192,
      contributors: 0,
      completionPct: 19.15,
    })
  })
})

describe('statsFromOverview + mergeStats', () => {
  it('keeps exact message counts and adds the overview contributor count', () => {
    const row = {
      untranslatedPct: 80.85335209819613,
      untranslated: 324019,
      needReview: 161,
      changed: 192,
      contributors: 63,
    }
    const total = deriveTotalMessages(row.untranslated, row.untranslatedPct)!
    const overview = statsFromOverview(row, total)
    expect(overview.totalMessages).toBe(400749)
    expect(overview.translated).toBe(76730)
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
