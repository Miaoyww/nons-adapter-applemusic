import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import type { ErrorCode } from '@nonsplayer/music-adapter-sdk'

export interface HttpResponse {
  status: number
  url: string
  headers: Record<string, string>
  bytes: Uint8Array
  text(): string
  json(): any
}

export interface HttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  timeoutMs?: number
  maxBytes?: number
  truncate?: boolean
  followRedirects?: boolean
}

const HOST_ERROR_CODES: Record<string, ErrorCode> = {
  timeout: 'deadlineExceeded',
  cancelled: 'cancelled',
  network: 'network',
  permissionDenied: 'permissionDenied',
  rateLimited: 'rateLimited',
  staleContext: 'staleContext',
  invalidData: 'invalidData',
  unauthenticated: 'unauthenticated',
  notFound: 'notFound',
  regionRestricted: 'regionRestricted',
  unsupported: 'unsupported',
  sourceUnavailable: 'sourceUnavailable',
  internal: 'internal',
  deadlineExceeded: 'deadlineExceeded'
}

export function mapError(error: unknown): AdapterError {
  if (error instanceof AdapterError) return error
  const raw = error as { code?: unknown; name?: unknown; message?: unknown; retryAfterMs?: unknown } | null
  const rawCode = String(raw?.code ?? '')
  let code: ErrorCode = HOST_ERROR_CODES[rawCode] ?? 'sourceUnavailable'
  if (!HOST_ERROR_CODES[rawCode]) {
    if (raw?.name === 'TimeoutError') code = 'deadlineExceeded'
    else if (raw?.name === 'AbortError') code = 'cancelled'
  }
  const retryAfterMs =
    raw && typeof raw.retryAfterMs === 'number' && Number.isFinite(raw.retryAfterMs)
      ? Math.max(0, Math.round(raw.retryAfterMs))
      : null
  return new AdapterError(code, String(raw?.message ?? code), retryAfterMs)
}

export async function httpRequest(url: string, options: HttpOptions = {}): Promise<HttpResponse> {
  const headers = Object.entries(options.headers ?? {})
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([name, value]) => [name, String(value)] as [string, string])
  const request: Record<string, unknown> = {
    url,
    method: (options.method ?? 'GET').toUpperCase(),
    headers,
    followRedirects: options.followRedirects !== false,
    timeoutMs: Math.max(0, Math.round(options.timeoutMs ?? 15_000))
  }
  if (options.body !== undefined) request.body = options.body
  if (options.maxBytes !== undefined) {
    request.maxBytes = options.maxBytes
    request.truncate = options.truncate === true
  }
  let response: {
    status?: number
    url?: string
    headers?: unknown
    body?: unknown
  }
  try {
    response = await globalThis.nonsHost.httpRequest(request as never)
  } catch (error) {
    throw mapError(error)
  }
  const normalizedHeaders: Record<string, string> = {}
  if (Array.isArray(response.headers)) {
    for (const pair of response.headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        normalizedHeaders[String(pair[0]).toLowerCase()] = String(pair[1])
      }
    }
  } else if (response.headers && typeof response.headers === 'object') {
    for (const [name, value] of Object.entries(response.headers as Record<string, unknown>)) {
      normalizedHeaders[name.toLowerCase()] = String(value)
    }
  }
  const body = response.body
  const bytes =
    body instanceof Uint8Array
      ? body
      : body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : ArrayBuffer.isView(body)
          ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          : new Uint8Array(0)
  return {
    status: Number(response.status) || 0,
    url: String(response.url || url),
    headers: normalizedHeaders,
    bytes,
    text() {
      return new TextDecoder().decode(bytes)
    },
    json() {
      return JSON.parse(new TextDecoder().decode(bytes))
    }
  }
}

export function parseRetryAfterMs(value: string | undefined, now = Date.now()): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) ? Math.min(seconds * 1000, 24 * 60 * 60 * 1000) : null
  }
  const when = Date.parse(trimmed)
  if (!Number.isFinite(when)) return null
  return Math.max(0, when - now)
}
