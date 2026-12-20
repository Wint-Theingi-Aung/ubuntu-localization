/**
 * Statistics display — missing data must never silently become 0, and a
 * failed glossary load must never read as "0 terms".
 */

import { formatStatValue, provenanceLabel } from '../src/lib/stats-display'
import { glossaryCountLabel } from '../src/lib/glossary-view'

describe('formatStatValue', () => {
  it('returns Unavailable for null, undefined and NaN', () => {
    expect(formatStatValue(null)).toBe('Unavailable')
    expect(formatStatValue(undefined)).toBe('Unavailable')
    expect(formatStatValue(Number.NaN)).toBe('Unavailable')
  })

  it('keeps real numbers, including 0', () => {
    expect(formatStatValue(0)).toBe('0')
    expect(formatStatValue(153)).toBe('153')
  })
})

describe('provenanceLabel', () => {
  it('labels each data source', () => {
    expect(provenanceLabel('live')).toBe('Launchpad (live)')
    expect(provenanceLabel('cached')).toBe('Launchpad (last verified)')
    expect(provenanceLabel('database')).toBe('Database')
    expect(provenanceLabel('supported')).toBe('Supported by this tool')
    expect(provenanceLabel('unavailable')).toBe('Unavailable')
  })
})

describe('glossaryCountLabel', () => {
  it('shows Unavailable on error, never "0 terms"', () => {
    expect(glossaryCountLabel({ loading: false, error: 'database down', count: 0 })).toBe('Unavailable')
    expect(glossaryCountLabel({ loading: false, error: 'database down', count: 153 })).toBe('Unavailable')
  })

  it('shows a loading indicator while the request is in flight', () => {
    expect(glossaryCountLabel({ loading: true, error: null, count: 0 })).toBe('Loading…')
  })

  it('shows the real count once loaded', () => {
    expect(glossaryCountLabel({ loading: false, error: null, count: 153 })).toBe('153 terms')
  })
})

export {}
