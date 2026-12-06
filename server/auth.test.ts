import { describe, expect, it } from 'vitest'
import {
  presentedToken,
  sessionCookie,
  sessionCookieName,
  sessionMaxAgeSeconds,
  tokenMatches,
} from './auth.js'

const token = 'a-secure-test-token-with-32-characters'

describe('tokenMatches', () => {
  it('accepts the configured token and rejects anything else', () => {
    expect(tokenMatches(token, token)).toBe(true)
    expect(tokenMatches(`${token}x`, token)).toBe(false)
    expect(tokenMatches(token.slice(0, -1), token)).toBe(false)
    expect(tokenMatches(token.toUpperCase(), token)).toBe(false)
  })

  it('rejects a token of a different length instead of throwing', () => {
    // timingSafeEqual throws on unequal lengths; the digest comparison must not.
    expect(() => tokenMatches('short', token)).not.toThrow()
    expect(tokenMatches('short', token)).toBe(false)
  })

  it('refuses when either side is absent, so an unset token cannot open the API', () => {
    expect(tokenMatches(null, token)).toBe(false)
    expect(tokenMatches('', token)).toBe(false)
    expect(tokenMatches(token, '')).toBe(false)
    expect(tokenMatches('', '')).toBe(false)
  })
})

describe('presentedToken', () => {
  it('reads a bearer header', () => {
    expect(presentedToken({ authorization: `Bearer ${token}` })).toBe(token)
  })

  it('reads the session cookie, which is how the browser authenticates the event stream', () => {
    expect(presentedToken({ cookie: `${sessionCookieName}=${token}` })).toBe(token)
  })

  it('finds the cookie among others, whatever the spacing', () => {
    expect(presentedToken({ cookie: `other=1;${sessionCookieName}=${token}; last=2` })).toBe(token)
    expect(presentedToken({ cookie: `  ${sessionCookieName}  =  ${token}  ` })).toBe(token)
  })

  it('prefers the bearer header when both are present', () => {
    expect(
      presentedToken({ authorization: `Bearer ${token}`, cookie: `${sessionCookieName}=other` }),
    ).toBe(token)
  })

  it('ignores a cookie of another name, including one that merely ends with ours', () => {
    expect(presentedToken({ cookie: `not_${sessionCookieName}=${token}` })).toBeNull()
    expect(presentedToken({ cookie: 'unrelated=value' })).toBeNull()
  })

  it('returns null for malformed or empty carriers rather than a partial value', () => {
    expect(presentedToken({})).toBeNull()
    expect(presentedToken({ authorization: 'Bearer ' })).toBeNull()
    expect(presentedToken({ authorization: token })).toBeNull()
    expect(presentedToken({ authorization: `Basic ${token}` })).toBeNull()
    expect(presentedToken({ cookie: `${sessionCookieName}=` })).toBeNull()
    expect(presentedToken({ cookie: sessionCookieName })).toBeNull()
    expect(presentedToken({ cookie: `${sessionCookieName}=%E0%A4%A` })).toBeNull()
  })

  it('decodes a percent-encoded value, matching what sessionCookie writes', () => {
    expect(presentedToken({ cookie: sessionCookie('a b/c') })).toBe('a b/c')
  })
})

describe('sessionCookie', () => {
  it('is not readable by scripts and does not travel cross-site', () => {
    const cookie = sessionCookie(token)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain(`Max-Age=${sessionMaxAgeSeconds}`)
  })
})
