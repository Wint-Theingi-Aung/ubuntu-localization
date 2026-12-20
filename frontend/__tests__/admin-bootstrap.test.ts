/**
 * Admin bootstrap helper — intentional one-time promotion, never from
 * registration.
 */

import { getAdminBootstrapUsername } from '../src/lib/admin-bootstrap'

describe('getAdminBootstrapUsername', () => {
  it('returns the trimmed username when configured', () => {
    expect(getAdminBootstrapUsername({ ADMIN_USERNAME: '  alice  ' } as unknown as NodeJS.ProcessEnv)).toBe('alice')
  })

  it('ignores blank, missing and non-string values', () => {
    expect(getAdminBootstrapUsername({} as unknown as NodeJS.ProcessEnv)).toBeNull()
    expect(getAdminBootstrapUsername({ ADMIN_USERNAME: '' } as unknown as NodeJS.ProcessEnv)).toBeNull()
    expect(getAdminBootstrapUsername({ ADMIN_USERNAME: '   ' } as unknown as NodeJS.ProcessEnv)).toBeNull()
    expect(getAdminBootstrapUsername({ ADMIN_USERNAME: undefined } as unknown as NodeJS.ProcessEnv)).toBeNull()
  })
})

export {}
