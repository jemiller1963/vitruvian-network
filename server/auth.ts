import { createHash, timingSafeEqual } from 'node:crypto'

export const sessionCookieName = 'vitruvian_session'
export const sessionMaxAgeSeconds = 12 * 60 * 60

/**
 * Compared as fixed-length digests rather than raw strings: `timingSafeEqual` throws when
 * its inputs differ in length, and guarding that with a length check would leak the
 * token's length. Hashing first makes every comparison the same shape.
 */
export function tokenMatches(presented: string | null, expected: string): boolean {
  if (!presented || !expected) return false
  return timingSafeEqual(digest(presented), digest(expected))
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

/**
 * Two carriers, one secret. A bearer header serves scripts and `curl`; the cookie serves
 * the browser, whose `EventSource` cannot set headers and so could not otherwise reach
 * `/api/v1/stream`.
 */
export function presentedToken(headers: {
  authorization?: string
  cookie?: string
}): string | null {
  const header = headers.authorization
  if (header?.startsWith('Bearer ')) {
    const bearer = header.slice('Bearer '.length).trim()
    if (bearer) return bearer
  }
  return cookieValue(headers.cookie, sessionCookieName)
}

function cookieValue(cookie: string | undefined, name: string): string | null {
  if (!cookie) return null
  for (const part of cookie.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    if (part.slice(0, separator).trim() !== name) continue
    const value = part.slice(separator + 1).trim()
    if (!value) return null
    try {
      return decodeURIComponent(value)
    } catch {
      return null
    }
  }
  return null
}

/**
 * `Secure` is safe despite the loopback bind: the browser only ever sees this app through
 * the HTTPS route that `tailscale serve` terminates, and 127.0.0.1 is a secure context.
 * `SameSite=Strict` is the cross-site defence for the write endpoints Slice 3 adds.
 */
export function sessionCookie(token: string): string {
  return [
    `${sessionCookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${sessionMaxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Strict',
    'Secure',
  ].join('; ')
}
