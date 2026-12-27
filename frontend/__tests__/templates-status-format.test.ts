/**
 * Templates Status column percentage formatting.
 *
 * Display only: underlying metrics and status strings are unchanged.
 */

import { formatStatusPercent } from '../src/lib/stats-display'

describe('formatStatusPercent', () => {
  it('formats high-precision Launchpad percentages to exactly one decimal', () => {
    expect(formatStatusPercent('16.363636363636363%', 16.36)).toBe('16.4%')
    expect(formatStatusPercent('83.33333333333333%', 83.33)).toBe('83.3%')
  })

  it('rounds computed completionPct values to one decimal', () => {
    expect(formatStatusPercent(undefined, 16.36)).toBe('16.4%')
    expect(formatStatusPercent(undefined, 98)).toBe('98.0%')
    expect(formatStatusPercent(undefined, 100)).toBe('100.0%')
    expect(formatStatusPercent(undefined, 0)).toBe('0.0%')
  })

  it('formats Launchpad status strings with fewer decimals to one decimal', () => {
    expect(formatStatusPercent('70.0%', 70)).toBe('70.0%')
    expect(formatStatusPercent('98%', 98)).toBe('98.0%')
    expect(formatStatusPercent('0%', 0)).toBe('0.0%')
  })

  it('keeps non-numeric status strings unchanged', () => {
    expect(formatStatusPercent('—', 0)).toBe('—')
    expect(formatStatusPercent('n/a', 0)).toBe('n/a')
  })
})
