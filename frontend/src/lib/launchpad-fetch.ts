import http from 'node:http'
import https from 'node:https'

/**
 * Small Node HTTP client for Launchpad.
 *
 * Global `fetch` (undici) intermittently times out on Launchpad's hosts from
 * some networks because the Happy Eyeballs race picks an unreachable address.
 * Pinning IPv4 and using Node's HTTP client makes the read-only Launchpad
 * calls reliable in local development and on Node-based deployments.
 */

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent': 'Ubuntu-Localization-Tool/5.0',
  Accept: '*/*',
  'Accept-Encoding': 'identity',
}

export interface LaunchpadFetchOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  attempts?: number
  /**
   * Absolute epoch-ms deadline covering the whole call, retries included.
   *
   * Launchpad regularly needs 20-30s per page and occasionally hangs until
   * the socket idle timeout fires. Without a deadline a worst-case retry loop
   * can outlive a serverless function's `maxDuration`, which kills the
   * invocation before the caller gets a chance to answer from its persisted
   * last-known-good snapshot. Once the deadline passes we stop retrying and
   * surface the last real error instead.
   */
  deadlineAt?: number
}

interface RawResponse {
  status: number
  body: string
  location?: string
}

function requestOnce(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const client = target.protocol === 'http:' ? http : https

    const req = client.get(target, { family: 4, headers }, res => {
      const status = res.statusCode || 0
      const location = res.headers.location
      let body = ''

      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status, body, location }))
      res.on('error', reject)
    })

    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Launchpad request timed out after ${timeoutMs}ms: ${url}`))
    })
  })
}

export async function fetchLaunchpadText(
  url: string,
  options: LaunchpadFetchOptions = {}
): Promise<string> {
  const headers = { ...DEFAULT_HEADERS, ...(options.headers || {}) }
  const timeoutMs = options.timeoutMs ?? 30000
  const attempts = options.attempts ?? 3
  const deadlineAt = options.deadlineAt
  let lastError: unknown

  /** Time left before the caller's deadline; infinite when none was given. */
  const remainingMs = (): number =>
    deadlineAt === undefined ? Number.POSITIVE_INFINITY : deadlineAt - Date.now()

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (remainingMs() <= 0) break

    try {
      let current = url

      for (let redirect = 0; redirect < 5; redirect++) {
        // `remainingMs()` is what keeps the whole retry loop inside the
        // caller's deadline; never widen it with a minimum-timeout floor.
        const budget = Math.max(1, Math.min(timeoutMs, remainingMs()))
        const response = await requestOnce(current, headers, budget)

        if (response.status >= 300 && response.status < 400 && response.location) {
          current = new URL(response.location, current).toString()
          continue
        }

        if (response.status < 200 || response.status >= 300) {
          throw new Error(`HTTP ${response.status} for ${current}`)
        }

        return response.body
      }

      throw new Error(`Too many redirects for ${url}`)
    } catch (error) {
      lastError = error
      if (attempt < attempts - 1) {
        // Never sleep past the deadline: it would only delay the caller's
        // fallback path without buying another attempt.
        const delay = Math.min(500 * (attempt + 1), Math.max(0, remainingMs() - 1000))
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      }
    }
  }

  if (lastError === undefined) {
    throw new Error(`Launchpad request deadline exceeded before any attempt for ${url}`)
  }
  throw lastError
}

export async function fetchLaunchpadJson<T>(
  url: string,
  options: LaunchpadFetchOptions = {}
): Promise<T> {
  const body = await fetchLaunchpadText(url, {
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  })
  return JSON.parse(body) as T
}
