/**
 * /api/history — session-scoped history.
 *
 * Identity comes from the authenticated session cookie only. Query-string
 * userId values are ignored so one account can never read or clear another
 * account's history, and unauthenticated callers get 401.
 */

const mockInitDB = jest.fn()
const mockGetDbHistory = jest.fn()
const mockRecordDbHistory = jest.fn()
const mockClearDbHistory = jest.fn()
const mockGetAuthUser = jest.fn()

jest.mock('../src/lib/db', () => ({
  initDB: (...args: unknown[]) => mockInitDB(...args),
  getDbHistory: (...args: unknown[]) => mockGetDbHistory(...args),
  recordDbHistory: (...args: unknown[]) => mockRecordDbHistory(...args),
  clearDbHistory: (...args: unknown[]) => mockClearDbHistory(...args),
}))

jest.mock('../src/lib/auth', () => ({
  getAuthUser: (...args: unknown[]) => mockGetAuthUser(...args),
}))

type Route = typeof import('../src/app/api/history/route')
let GET: Route['GET']
let POST: Route['POST']
let DELETE: Route['DELETE']

const USER_A = { id: 1, username: 'alice', displayName: 'Alice', isAdmin: false }
const USER_B = { id: 2, username: 'bob', displayName: 'Bob', isAdmin: false }

function makeRequest(url: string, body?: unknown) {
  return {
    url,
    cookies: { get: () => undefined },
    json: async () => body,
  } as never
}

beforeAll(async () => {
  ;({ GET, POST, DELETE } = await import('../src/app/api/history/route'))
})

beforeEach(() => {
  jest.clearAllMocks()
  mockInitDB.mockResolvedValue(undefined)
  mockGetDbHistory.mockResolvedValue([])
  mockRecordDbHistory.mockResolvedValue(undefined)
  mockClearDbHistory.mockResolvedValue(0)
  mockGetAuthUser.mockResolvedValue(null)
})

describe('GET /api/history', () => {
  it('returns 401 for unauthenticated requests', async () => {
    const res = await GET(makeRequest('http://localhost/api/history'))
    expect(res.status).toBe(401)
    expect(mockGetDbHistory).not.toHaveBeenCalled()
  })

  it('returns the signed-in user history', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    mockGetDbHistory.mockResolvedValue([
      {
        id: 10,
        user_id: 1,
        action: 'translate',
        description: 'Translated 5 strings with AI',
        description_key: 'activity_translated_n',
        description_params: { count: 5 },
        language: 'Burmese',
        details: null,
        details_key: null,
        details_params: null,
        created_at: new Date('2026-12-01T10:00:00.000Z'),
      },
    ])

    const res = await GET(makeRequest('http://localhost/api/history'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(mockGetDbHistory).toHaveBeenCalledWith(USER_A.id, 50)
    expect(body.entries).toHaveLength(1)
    expect(body.entries[0]).toMatchObject({
      id: '10',
      action: 'translate',
      descriptionParams: { count: 5 },
      timestamp: new Date('2026-12-01T10:00:00.000Z').getTime(),
    })
  })

  it('ignores a userId query parameter and uses the session user (User A cannot read User B)', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    mockGetDbHistory.mockResolvedValue([])

    const res = await GET(makeRequest(`http://localhost/api/history?userId=${USER_B.id}`))
    expect(res.status).toBe(200)
    expect(mockGetDbHistory).toHaveBeenCalledWith(USER_A.id, 50)
    expect(mockGetDbHistory).not.toHaveBeenCalledWith(USER_B.id, expect.anything())
  })

  it('clamps unreasonable limits', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    await GET(makeRequest('http://localhost/api/history?limit=100000'))
    expect(mockGetDbHistory).toHaveBeenCalledWith(USER_A.id, 200)
  })
})

describe('POST /api/history', () => {
  it('returns 401 for unauthenticated requests and records nothing', async () => {
    const res = await POST(makeRequest('http://localhost/api/history', {
      action: 'upload',
      description: 'Uploaded messages.po for translation',
    }))
    expect(res.status).toBe(401)
    expect(mockRecordDbHistory).not.toHaveBeenCalled()
  })

  it('records the entry with the authenticated userId', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    const res = await POST(makeRequest('http://localhost/api/history', {
      action: 'export',
      description: 'Exported translated messages.po',
      language: 'Burmese',
      userId: USER_B.id, // must be ignored
    }))

    expect(res.status).toBe(201)
    expect(mockRecordDbHistory).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER_A.id,
      action: 'export',
      description: 'Exported translated messages.po',
      language: 'Burmese',
    }))
  })

  it('rejects entries without action/description', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    const res = await POST(makeRequest('http://localhost/api/history', { action: 'upload' }))
    expect(res.status).toBe(400)
    expect(mockRecordDbHistory).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/history', () => {
  it('returns 401 for unauthenticated requests', async () => {
    const res = await DELETE(makeRequest('http://localhost/api/history'))
    expect(res.status).toBe(401)
    expect(mockClearDbHistory).not.toHaveBeenCalled()
  })

  it('clears only the signed-in user history, ignoring userId in the query', async () => {
    mockGetAuthUser.mockResolvedValue(USER_A)
    mockClearDbHistory.mockResolvedValue(3)

    const res = await DELETE(makeRequest(`http://localhost/api/history?userId=${USER_B.id}`))
    expect(res.status).toBe(200)
    expect(mockClearDbHistory).toHaveBeenCalledWith(USER_A.id)
    expect(mockClearDbHistory).not.toHaveBeenCalledWith(USER_B.id)
    await expect(res.json()).resolves.toEqual({ success: true, deleted: 3 })
  })
})

export {}
