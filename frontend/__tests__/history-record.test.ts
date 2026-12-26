/** @jest-environment node */

import fs from 'fs'
import path from 'path'
import { getHistory, recordHistory } from '../src/lib/history'

describe('recordHistory duplicate prevention', () => {
  const store: Record<string, string> = {}

  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k]
    ;(global as any).window = {}
    ;(global as any).localStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    }
  })

  afterEach(() => {
    delete (global as any).window
    delete (global as any).localStorage
  })

  it('skips an exact retry of the same export operation id', () => {
    recordHistory({
      id: 'export-op-1',
      action: 'export',
      description: 'Exported translated example.po',
      language: 'Burmese',
      details: '70 confirmed translations, completion: 63%',
    })
    recordHistory({
      id: 'export-op-1',
      action: 'export',
      description: 'Exported translated example.po',
      language: 'Burmese',
      details: '70 confirmed translations, completion: 63%',
    })

    const items = getHistory().filter(i => i.action === 'export')
    expect(items).toHaveLength(1)
    expect(items[0].details).toContain('70 confirmed translations')
  })

  it('keeps two legitimate exports of the same file/language within 10 seconds', () => {
    recordHistory({
      id: 'export-op-1',
      action: 'export',
      description: 'Exported translated example.po',
      language: 'Burmese',
      details: '70 confirmed translations, completion: 63%',
    })
    recordHistory({
      id: 'export-op-2',
      action: 'export',
      description: 'Exported translated example.po',
      language: 'Burmese',
      details: '70 confirmed translations, completion: 63%',
    })

    expect(getHistory().filter(i => i.action === 'export')).toHaveLength(2)
  })

  it('keeps distinct export entries', () => {
    recordHistory({
      action: 'export',
      description: 'Exported translated a.po',
      language: 'Burmese',
      details: '10 confirmed translations, completion: 10%',
    })
    recordHistory({
      action: 'export',
      description: 'Exported translated b.po',
      language: 'Burmese',
      details: '20 confirmed translations, completion: 20%',
    })

    expect(getHistory().filter(i => i.action === 'export')).toHaveLength(2)
  })
})

describe('batch translation history suppression', () => {
  it('does not record per-batch AI translation history in translate page', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/app/translate/page.tsx'), 'utf8')
    expect(src).not.toContain("action: 'translate'")
    expect(src).not.toContain('Translated ${appliedCount} strings with AI')
    expect(src).not.toContain("details: 'AI batch translation'")
  })
})

export {}
