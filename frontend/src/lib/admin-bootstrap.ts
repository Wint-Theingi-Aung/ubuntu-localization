/**
 * One-time admin bootstrap.
 *
 * Registration never grants admin rights. An operator can promote an existing
 * account by setting ADMIN_USERNAME in the server environment; initDB() applies
 * the promotion on startup. The value is only a username lookup — this helper
 * never creates accounts and ignores blank values.
 */
export function getAdminBootstrapUsername(env: NodeJS.ProcessEnv = process.env): string | null {
  const username = typeof env.ADMIN_USERNAME === 'string' ? env.ADMIN_USERNAME.trim() : ''
  return username.length > 0 ? username : null
}
