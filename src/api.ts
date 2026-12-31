import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import {
  APPLE_API_ORIGIN,
  APPLE_WEB_ORIGIN,
  DEFAULT_STOREFRONT,
  TOKEN_STATE_KEY,
  USER_AGENT
} from './constants'
import { httpRequest, parseRetryAfterMs } from './http'
import type { HttpResponse } from './http'

const TOKEN_MIN_REMAINING_MS = 5 * 60 * 1000
const TOKEN_MAX_LENGTH = 4096
const TOKEN_PATTERN = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g
const TOKEN_PAGE_MAX_BYTES = 8 * 1024 * 1024
const TOKEN_SCRIPT_MAX_BYTES = 8 * 1024 * 1024
const API_MAX_BYTES = 8 * 1024 * 1024
const API_TIMEOUT_MS = 20_000
const TOKEN_TIMEOUT_MS = 15_000
const MAX_SCRIPTS = 12

interface CachedToken {
  token: string
  expiresAtMs: number
}

interface JwtClaims {
  exp?: unknown
  [key: string]: unknown
}

let memoryToken: CachedToken | null = null
let refreshPromise: Promise<string> | null = null

function decodeBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('invalid base64url')
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function parseJwtClaims(token: string): JwtClaims | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > TOKEN_MAX_LENGTH) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  if (!parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null
  try {
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1])))
    return payload && typeof payload === 'object' ? (payload as JwtClaims) : null
  } catch (_) {
    return null
  }
}

function tokenExpiryMs(token: string): number {
  const claims = parseJwtClaims(token)
  const exp = Number(claims?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

function validToken(token: unknown, now: number, rejected = ''): token is string {
  if (typeof token !== 'string' || !token || token === rejected) return false
  const exp = tokenExpiryMs(token)
  return exp > now + TOKEN_MIN_REMAINING_MS
}

function findToken(text: string, now: number, rejected: string): string | null {
  if (!text) return null
  const candidates = text.match(TOKEN_PATTERN) ?? []
  let best: { token: string; exp: number } | null = null
  for (const candidate of candidates) {
    if (!validToken(candidate, now, rejected)) continue
    const exp = tokenExpiryMs(candidate)
    if (!best || exp > best.exp) best = { token: candidate, exp }
  }
  return best ? best.token : null
}

function normalizeStorefront(storefront: string): string {
  const value = String(storefront || '').toLowerCase()
  return /^[a-z]{2}$/.test(value) ? value : DEFAULT_STOREFRONT
}

function extractScriptPaths(html: string): string[] {
  const paths: string[] = []
  const add = (value: string) => {
    if (!value) return
    let raw = value.trim()
    if (raw.startsWith('//')) raw = `https:${raw}`
    let absolute: URL
    try {
      absolute = new URL(raw, `${APPLE_WEB_ORIGIN}/`)
    } catch (_) {
      return
    }
    if (absolute.origin !== APPLE_WEB_ORIGIN || !/\.js(?:$|[?#])/.test(absolute.pathname)) return
    const path = `${absolute.pathname}${absolute.search}`
    if (!paths.includes(path)) paths.push(path)
  }
  const indexScripts = html.match(/\/assets\/index[~-][^"'\s<>]+?\.js/g) ?? []
  for (const path of indexScripts) add(path)
  const scriptTag = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = scriptTag.exec(html)) !== null) {
    add(match[1])
    if (paths.length >= MAX_SCRIPTS) break
  }
  return paths.slice(0, MAX_SCRIPTS)
}

function parseStateToken(raw: string | null, now: number): CachedToken | null {
  if (!raw) return null
  let token = ''
  let expiresAtMs = 0
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && typeof parsed.token === 'string') {
      token = parsed.token
      expiresAtMs = Number(parsed.expiresAtMs) || tokenExpiryMs(token)
    }
  } catch (_) {
    token = raw.trim()
    expiresAtMs = tokenExpiryMs(token)
  }
  if (!validToken(token, now)) return null
  return { token, expiresAtMs: expiresAtMs || tokenExpiryMs(token) }
}

async function readCachedToken(now: number, rejected: string): Promise<CachedToken | null> {
  if (memoryToken && validToken(memoryToken.token, now, rejected)) return memoryToken
  try {
    const raw = await globalThis.nonsHost.stateGet(TOKEN_STATE_KEY)
    const cached = parseStateToken(raw, now)
    if (cached && cached.token !== rejected) {
      memoryToken = cached
      return cached
    }
  } catch (_) {
    /* state is an optimization; a failed read must not block catalog access */
  }
  return null
}

async function writeCachedToken(token: string): Promise<void> {
  const cached = { token, expiresAtMs: tokenExpiryMs(token) }
  memoryToken = cached
  try {
    await globalThis.nonsHost.stateSet(TOKEN_STATE_KEY, JSON.stringify(cached))
  } catch (_) {
    /* keep the in-memory token even when state storage is unavailable */
  }
}

async function fetchText(url: string, maxBytes: number): Promise<HttpResponse> {
  const response = await httpRequest(url, {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/javascript,text/javascript,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    timeoutMs: TOKEN_TIMEOUT_MS,
    maxBytes,
    truncate: true
  })
  if (response.status < 200 || response.status >= 300) {
    throw new AdapterError('sourceUnavailable', `Apple Music web request failed (HTTP ${response.status})`)
  }
  return response
}

async function fetchDeveloperToken(storefront: string, rejected: string): Promise<string> {
  const sf = normalizeStorefront(storefront)
  const now = Date.now()
  const pageUrl = `${APPLE_WEB_ORIGIN}/${sf}/browse`
  const page = await fetchText(pageUrl, TOKEN_PAGE_MAX_BYTES)
  const html = page.text()
  let token = findToken(html, now, rejected)
  if (!token) {
    for (const path of extractScriptPaths(html)) {
      try {
        const script = await fetchText(`${APPLE_WEB_ORIGIN}${path}`, TOKEN_SCRIPT_MAX_BYTES)
        token = findToken(script.text(), now, rejected)
      } catch (error) {
        if (error instanceof AdapterError && error.code === 'cancelled') throw error
        token = null
      }
      if (token) break
    }
  }
  if (!token) {
    throw new AdapterError('sourceUnavailable', 'could not read Apple Music developer token')
  }
  return token
}

export async function getDeveloperToken(
  storefront: string,
  options: { force?: boolean; rejected?: string } = {}
): Promise<string> {
  const rejected = options.rejected ?? ''
  const now = Date.now()
  if (!options.force) {
    const cached = await readCachedToken(now, rejected)
    if (cached) return cached.token
  }
  if (refreshPromise) {
    try {
      const pending = await refreshPromise
      if (pending && pending !== rejected) return pending
    } catch (_) {
      /* start a fresh attempt below */
    }
  }
  const task = fetchDeveloperToken(storefront, rejected).then(async (token) => {
    await writeCachedToken(token)
    return token
  })
  refreshPromise = task
  try {
    return await task
  } finally {
    if (refreshPromise === task) refreshPromise = null
  }
}

function ampHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Origin: APPLE_WEB_ORIGIN,
    Referer: `${APPLE_WEB_ORIGIN}/`,
    'User-Agent': USER_AGENT,
    Accept: 'application/json'
  }
}

async function callAmp(path: string, token: string): Promise<HttpResponse> {
  return httpRequest(`${APPLE_API_ORIGIN}${path}`, {
    method: 'GET',
    headers: ampHeaders(token),
    timeoutMs: API_TIMEOUT_MS,
    maxBytes: API_MAX_BYTES,
    truncate: false,
    followRedirects: false
  })
}

function errorForStatus(response: HttpResponse): AdapterError {
  if (response.status === 404) return new AdapterError('notFound', 'Apple Music item was not found')
  if (response.status === 429) {
    return new AdapterError(
      'rateLimited',
      'Apple Music rate limit reached',
      parseRetryAfterMs(response.headers['retry-after'])
    )
  }
  if (response.status === 400) return new AdapterError('invalidData', 'Apple Music rejected the request')
  if (response.status === 403) {
    return new AdapterError('regionRestricted', 'Apple Music region or permission restriction')
  }
  if (response.status === 401) {
    return new AdapterError('sourceUnavailable', 'Apple Music authorization failed')
  }
  return new AdapterError('sourceUnavailable', `Apple Music request failed (HTTP ${response.status})`)
}

function parseApiResponse(response: HttpResponse): any {
  if (response.status < 200 || response.status >= 300) throw errorForStatus(response)
  try {
    return response.json()
  } catch (_) {
    throw new AdapterError('sourceUnavailable', 'Apple Music returned an invalid response')
  }
}

const ALLOWED_AMP_PATH =
  /^\/v1\/catalog\/[a-z]{2}\/(?:search|charts|songs|albums|artists|playlists|genres)(?:\/|\?|$)/

export async function ampGetJson(path: string, storefront: string): Promise<any> {
  if (!ALLOWED_AMP_PATH.test(path)) throw new AdapterError('invalidData', 'invalid Apple Music API path')
  const sf = normalizeStorefront(storefront)
  let token = await getDeveloperToken(sf)
  let response = await callAmp(path, token)
  if (response.status === 401 || response.status === 403) {
    const fresh = await getDeveloperToken(sf, { force: true, rejected: token })
    token = fresh
    response = await callAmp(path, token)
  }
  return parseApiResponse(response)
}

const FALLBACK_CODES = new Set([
  'sourceUnavailable',
  'network',
  'rateLimited',
  'deadlineExceeded',
  'internal',
  'unsupported',
  'regionRestricted'
])

export function isFallbackEligible(error: unknown): boolean {
  return error instanceof AdapterError && FALLBACK_CODES.has(error.code)
}
