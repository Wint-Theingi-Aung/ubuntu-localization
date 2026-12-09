/**
 * Deadline behaviour of the Launchpad HTTP client.
 *
 * The deadline is what stops a hanging Launchpad from consuming a whole
 * serverless invocation on retries: once it passes the client must stop and
 * hand the last real error back, so the caller can still answer from its
 * persisted snapshot.
 */

const mockGet = jest.fn()

jest.mock('node:https', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args) },
}))
jest.mock('node:http', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args) },
}))

import { fetchLaunchpadText } from '../src/lib/launchpad-fetch'

const URL_UNDER_TEST = 'https://translations.launchpad.net/ubuntu/tenacious/+lang/my/+index?batch=300&start=0'

/** A request that never responds on its own and only dies via its idle timeout. */
function hangingRequest() {
  let timer: ReturnType<typeof setTimeout> | undefined
  const handlers: Record<string, (...args: unknown[]) => void> = {}

  const req = {
    on(event: string, handler: (...args: unknown[]) => void) {
      handlers[event] = handler
      return req
    },
    setTimeout(ms: number, onTimeout: () => void) {
      timer = setTimeout(onTimeout, ms)
      return req
    },
    destroy(error?: Error) {
      if (timer) clearTimeout(timer)
      if (error && handlers.error) handlers.error(error)
      return req
    },
  }
  return req
}

beforeEach(() => {
  jest.clearAllMocks()
  mockGet.mockImplementation(() => hangingRequest())
})

describe('fetchLaunchpadText deadline', () => {
  it('opens no connection once the deadline has already passed', async () => {
    await expect(
      fetchLaunchpadText(URL_UNDER_TEST, { deadlineAt: Date.now() - 1 })
    ).rejects.toThrow(/deadline exceeded/)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('stops retrying at the deadline rather than exhausting its attempts', async () => {
    const deadlineAt = Date.now() + 120
    const started = Date.now()

    await expect(
      fetchLaunchpadText(URL_UNDER_TEST, { attempts: 10, timeoutMs: 60_000, deadlineAt })
    ).rejects.toThrow(/timed out/)

    const elapsed = Date.now() - started
    // Ten attempts at a 60s timeout would be ~600s; the deadline must win.
    expect(elapsed).toBeLessThan(1000)
    expect(mockGet.mock.calls.length).toBeLessThan(10)
  })

  it('surfaces the last real error instead of a generic deadline message', async () => {
    await expect(
      fetchLaunchpadText(URL_UNDER_TEST, { attempts: 1, timeoutMs: 60_000, deadlineAt: Date.now() + 50 })
    ).rejects.toThrow(/timed out after \d+ms/)
  })
})
