// Single-user auth. The secret AUTH_TOKEN is the only credential. Signing in
// with it sets an HttpOnly cookie holding an expiry signed with the token, so
// rotating AUTH_TOKEN signs every device out. Scripts can instead send
// `Authorization: Bearer <AUTH_TOKEN>`.

const SESSION_DAYS = 180
/** Sessions with fewer days left than this are renewed on the next request. */
const RENEW_DAYS = 150
const MIN_TOKEN_LENGTH = 16
const encoder = new TextEncoder()

export interface AuthResult {
  ok: boolean
  /** A fresh Set-Cookie value when the session should be renewed. */
  renew?: string
}

export function tokenProblem(secret: string | undefined): string | null {
  if (!secret)
    return 'The AUTH_TOKEN secret is not set on the server.'
  if (secret.length < MIN_TOKEN_LENGTH)
    return `The AUTH_TOKEN secret must be at least ${MIN_TOKEN_LENGTH} characters.`
  return null
}

export async function tokenMatches(secret: string, candidate: string): Promise<boolean> {
  // Compare digests: equal length, so the comparison leaks neither length nor content.
  const [a, b] = await Promise.all([
    digest(secret),
    digest(candidate),
  ])
  return crypto.subtle.timingSafeEqual(a, b)
}

export async function authenticate(request: Request, secret: string): Promise<AuthResult> {
  const header = request.headers.get('authorization')
  if (header?.startsWith('Bearer '))
    return { ok: await tokenMatches(secret, header.slice(7).trim()) }

  const value = readCookie(request, cookieName(request))
  if (!value)
    return { ok: false }
  const [expiry, signature] = value.split('.')
  const expiresAt = Number(expiry)
  if (!signature || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 < Date.now())
    return { ok: false }
  const expected = await sign(secret, expiry!)
  // timingSafeEqual throws on unequal lengths; the length itself is not secret.
  const ok = signature.length === expected.length
    && crypto.subtle.timingSafeEqual(encoder.encode(signature), encoder.encode(expected))
  if (!ok)
    return { ok: false }
  const daysLeft = (expiresAt * 1000 - Date.now()) / 86_400_000
  return {
    ok: true,
    renew: daysLeft < RENEW_DAYS
      ? await sessionCookie(request, secret)
      : undefined,
  }
}

export async function sessionCookie(request: Request, secret: string): Promise<string> {
  const expiry = String(Math.floor(Date.now() / 1000) + SESSION_DAYS * 86_400)
  const value = `${expiry}.${await sign(secret, expiry)}`
  return serializeCookie(request, value, SESSION_DAYS * 86_400)
}

export function clearedSessionCookie(request: Request): string {
  return serializeCookie(request, '', 0)
}

function serializeCookie(request: Request, value: string, maxAge: number): string {
  const secure = isSecure(request)
    ? '; Secure'
    : ''
  return `${cookieName(request)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`
}

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === 'https:'
}

/** `__Host-` pins the cookie to this origin; browsers only allow it over HTTPS. */
function cookieName(request: Request): string {
  return isSecure(request)
    ? '__Host-sr_session'
    : 'sr_session'
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie')
  if (!header)
    return null
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name)
      return rest.join('=')
  }
  return null
}

async function sign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`session:${message}`))
  return base64url(new Uint8Array(signature))
}

async function digest(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', encoder.encode(value))
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
