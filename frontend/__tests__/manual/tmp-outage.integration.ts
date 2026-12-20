/**
 * MANUAL INTEGRATION TEST — excluded from the default jest suite.
 *
 * Uses the real Postgres snapshot store against a real Launchpad outage
 * simulated by failing only the template fetch. Requires a reachable
 * database and a populated snapshot (see frontend/.env), so it is
 * classified as a manual integration test instead of a unit test.
 *
 * Run explicitly with:
 *   npm run test:manual
 *
 * Failures here are genuine environment/integration regressions — never
 * suppress them; fix the store or the outage fallback instead.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'

const envFile = path.join(__dirname, '..', '..', '.env')
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/)
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2]
  }
}

jest.setTimeout(120_000)

const mockFetchLanguageTemplates = jest.fn()

jest.mock('../../src/lib/launchpad-templates', () => ({
  fetchLanguageTemplates: (...args: unknown[]) => mockFetchLanguageTemplates(...args),
}))

const EXPECTED: Record<string, number> = { my: 76730, shn: 1633, mnw: 6792, ksw: 0 }

async function call(lang: string, mode = 'aggregate') {
  jest.resetModules()
  const route = await import('../../src/app/api/translation-progress/route')
  const request = { url: `http://localhost/api/translation-progress?lang=${lang}&mode=${mode}` }
  const response = await route.GET(request as never)
  return { status: response.status, body: await response.json() }
}

describe('simulated Launchpad outage against the real snapshot store', () => {
  it('serves every language from Postgres when Launchpad is down', async () => {
    mockFetchLanguageTemplates.mockRejectedValue(
      new Error('Launchpad request timed out after 45000ms')
    )

    for (const [lang, translated] of Object.entries(EXPECTED)) {
      const { status, body } = await call(lang)
      expect({ lang, status }).toEqual({ lang, status: 200 })
      expect(body.cached).toBe(true)
      expect(body.stale).toBe(true)
      expect(body.error).toContain('Failed to fetch complete translation statistics')
      expect(body.stats.totalMessages).toBe(400782)
      expect(body.stats.translated).toBe(translated)
    }
  })

  it('still returns the complete template list for mode=full', async () => {
    mockFetchLanguageTemplates.mockRejectedValue(new Error('HTTP 503 from Launchpad'))
    const { status, body } = await call('shn', 'full')
    expect(status).toBe(200)
    expect(body.stale).toBe(true)
    expect(body.templates).toHaveLength(552)
  })
})
