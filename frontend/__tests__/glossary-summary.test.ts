/**
 * GET /api/glossary — live database count and truthful failure reporting.
 */

const mockInitDB = jest.fn()
const mockSeedGlossaryIfEmpty = jest.fn()
const mockGetDbGlossary = jest.fn()
const mockGetDbGlossaryCount = jest.fn()

jest.mock('../src/lib/db', () => ({
  initDB: (...args: unknown[]) => mockInitDB(...args),
  seedGlossaryIfEmpty: (...args: unknown[]) => mockSeedGlossaryIfEmpty(...args),
  getDbGlossary: (...args: unknown[]) => mockGetDbGlossary(...args),
  getDbGlossaryCount: (...args: unknown[]) => mockGetDbGlossaryCount(...args),
  createGlossarySuggestion: jest.fn(),
  queryOne: jest.fn(),
}))

jest.mock('../src/lib/auth', () => ({
  getAuthUser: jest.fn(),
}))

type Route = typeof import('../src/app/api/glossary/route')
let GET: Route['GET']

function makeRequest(url: string) {
  return { url } as never
}

beforeAll(async () => {
  ;({ GET } = await import('../src/app/api/glossary/route'))
})

beforeEach(() => {
  jest.clearAllMocks()
  mockInitDB.mockResolvedValue(undefined)
  mockSeedGlossaryIfEmpty.mockResolvedValue(undefined)
  mockGetDbGlossary.mockResolvedValue([])
  mockGetDbGlossaryCount.mockResolvedValue(153)
})

describe('GET /api/glossary', () => {
  it('returns the live database count with provenance for ?summary=1', async () => {
    const res = await GET(makeRequest('http://localhost/api/glossary?summary=1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.count).toBe(153)
    expect(body.provenance.source).toBe('Database')
    expect(typeof body.provenance.fetchedAt).toBe('string')
  })

  it('returns 500 when the count cannot be read (never a silent 0)', async () => {
    mockGetDbGlossaryCount.mockRejectedValue(new Error('connection refused'))
    const res = await GET(makeRequest('http://localhost/api/glossary?summary=1'))
    expect(res.status).toBe(500)
    await expect(res.json()).resolves.toEqual({ error: 'Failed to fetch glossary' })
  })

  it('returns 500 when the glossary table cannot be read', async () => {
    mockGetDbGlossary.mockRejectedValue(new Error('connection refused'))
    const res = await GET(makeRequest('http://localhost/api/glossary'))
    expect(res.status).toBe(500)
    await expect(res.json()).resolves.toEqual({ error: 'Failed to fetch glossary' })
  })
})

export {}
