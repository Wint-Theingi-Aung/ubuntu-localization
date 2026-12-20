import { buildDownloadFilename, buildFreshSession, getOriginalBaseFilename, sanitizePoFilename } from '../src/lib/session'

describe('filename hardening', () => {
  it('preserves original base and appends one UTC timestamp + lang', () => {
    const name = buildDownloadFilename('colord.po', new Date('2026-12-20T22:00:00Z'), 'my')
    expect(name).toBe('colord-my-20261220-220000.po')
  })

  it('does not accumulate timestamps when re-exporting an already-exported file', () => {
    const first = buildDownloadFilename('colord.po', new Date('2026-12-20T22:00:00Z'), 'my')
    const second = buildDownloadFilename(first, new Date('2026-12-21T22:00:00Z'), 'my')
    expect(first).toBe('colord-my-20261220-220000.po')
    expect(second).toBe('colord-my-20261221-220000.po')
    expect(second.match(/\.po$/g)?.length).toBe(1)
    expect(second.match(/\d{8}-\d{6}/g)?.length).toBe(1)
  })

  it('handles spaces, unicode, and unsafe characters safely', () => {
    const name = buildDownloadFilename('မြန်မာ colord (draft).po', new Date('2026-12-20T22:00:00Z'), 'my')
    expect(name).toMatch(/^မြန်မာ colord \(draft\)-my-20261220-220000\.po$/)
    expect(sanitizePoFilename('../evil\\name.po')).toBe('.._evil_name.po')
  })

  it('preserves original base filename without timestamp/extension', () => {
    expect(getOriginalBaseFilename('colord-20261220-220000.po')).toBe('colord')
    expect(getOriginalBaseFilename('colord-my-20261220-220000.po')).toBe('colord-my')
    expect(getOriginalBaseFilename('my file.po')).toBe('my file')
  })
})

describe('zero remaining workload', () => {
  it('returns empty workload for a fully translated PO file', () => {
    const uploaded = [
      { index: 0, msgid: 'Hello', msgstr: 'မင်္ဂလာပါ', flags: [], occurrences: [], tcomment: '' },
      { index: 1, msgid: 'Bye', msgstr: 'နုတ်ဆက်', flags: [], occurrences: [], tcomment: '' },
    ]
    const session = buildFreshSession(uploaded as any, 'colord.po', new Date('2026-12-20T22:00:00Z'))
    expect(session.entries).toHaveLength(0)
    expect(session.initialConfirmedCount).toBe(0)
    expect(session.currentBatch).toBe(0)
    expect(session.sessionId).toBeTruthy()
  })
})
