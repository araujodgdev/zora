/**
 * Platform admins: the people who run Zora itself (not workspace owners).
 * They see the admin panel (`/admin`) and features whose flag is `admins`.
 *
 * Matched by the account's email (unique in Better Auth's `user` table).
 * Server-only, so the list never reaches the client bundle.
 */
const PLATFORM_ADMIN_EMAILS: ReadonlyArray<string> = ['contatodoug.a@gmail.com']

export function isPlatformAdmin(user: { email: string } | null | undefined): boolean {
  if (!user) return false
  const email = user.email.trim().toLowerCase()
  return PLATFORM_ADMIN_EMAILS.includes(email)
}

export class NotPlatformAdminError extends Error {
  constructor() {
    super('Acesso restrito à administração da plataforma.')
    this.name = 'NotPlatformAdminError'
  }
}
