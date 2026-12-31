import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import {
  PREVIEW_FALLBACK_END_MS,
  PREVIEW_MAX_END_MS,
  PREVIEW_RANGE_BYTES,
  PREVIEW_SAFETY_MARGIN_MS
} from './constants'
import { httpRequest, parseRetryAfterMs } from './http'
import { USER_AGENT } from './constants'

interface BoxRange {
  start: number
  end: number
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  )
}

function readUint64(bytes: Uint8Array, offset: number): number {
  const high = readUint32(bytes, offset)
  const low = readUint32(bytes, offset + 4)
  if (high > 0x1fffff) return Number.MAX_SAFE_INTEGER
  return high * 0x100000000 + low
}

function boxType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

function findBox(bytes: Uint8Array, start: number, end: number, type: string): BoxRange | null {
  let offset = start
  while (offset + 8 <= end && offset + 8 <= bytes.length) {
    let size = readUint32(bytes, offset)
    let headerSize = 8
    if (size === 1) {
      if (offset + 16 > end || offset + 16 > bytes.length) return null
      size = readUint64(bytes, offset + 8)
      headerSize = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < headerSize) return null
    const boxEnd = offset + size
    if (boxType(bytes, offset + 4) === type) {
      return { start: offset + headerSize, end: Math.min(boxEnd, end, bytes.length) }
    }
    if (boxEnd <= offset) return null
    offset = boxEnd
  }
  return null
}

/**
 * Reads the movie duration from an MP4/M4A prefix or suffix containing `moov`/`mvhd`.
 * Returns null for non-MP4 data or an incomplete box, so callers can use a conservative value.
 */
export function parseMp4DurationMs(bytes: Uint8Array): number | null {
  if (!bytes || bytes.length < 24) return null
  const moov = findBox(bytes, 0, bytes.length, 'moov')
  if (!moov || moov.end - moov.start < 32) return null
  const mvhd = findBox(bytes, moov.start, moov.end, 'mvhd')
  if (!mvhd || mvhd.end - mvhd.start < 20) return null
  const base = mvhd.start
  const version = bytes[base]
  let timescale = 0
  let duration = 0
  if (version === 1) {
    if (mvhd.end - base < 32) return null
    timescale = readUint32(bytes, base + 20)
    duration = readUint64(bytes, base + 24)
  } else if (version === 0) {
    timescale = readUint32(bytes, base + 12)
    duration = readUint32(bytes, base + 16)
  } else {
    return null
  }
  if (!timescale || !duration) return null
  const durationMs = (duration * 1000) / timescale
  return Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null
}

export function conservativePreviewEndMs(durationMs: number | null): number {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) {
    return PREVIEW_FALLBACK_END_MS
  }
  const usable = Math.floor(durationMs) - PREVIEW_SAFETY_MARGIN_MS
  return Math.max(100, Math.min(PREVIEW_MAX_END_MS, usable))
}

function parseContentRangeTotal(value: string | undefined): number | null {
  if (!value) return null
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(value.trim())
  return match ? Number(match[1]) : null
}

async function previewRequest(
  url: string,
  options: { method: 'HEAD' | 'GET'; range?: string }
): Promise<Awaited<ReturnType<typeof httpRequest>>> {
  return httpRequest(url, {
    method: options.method,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: '*/*',
      ...(options.range ? { Range: options.range } : {})
    },
    timeoutMs: 15_000,
    maxBytes: PREVIEW_RANGE_BYTES,
    truncate: options.method === 'GET',
    followRedirects: true
  })
}

function previewHttpError(status: number, retryAfter: string | undefined): AdapterError {
  if (status === 404 || status === 410) {
    return new AdapterError('sourceUnavailable', 'Apple Music preview is no longer available')
  }
  if (status === 429) {
    return new AdapterError('rateLimited', 'Apple Music preview rate limit reached', parseRetryAfterMs(retryAfter))
  }
  if (status === 403 || status === 401) {
    return new AdapterError('sourceUnavailable', 'Apple Music preview access was rejected')
  }
  return new AdapterError('sourceUnavailable', `Apple Music preview request failed (HTTP ${status})`)
}

/**
 * Checks the public preview URL with HEAD (when supported) and parses the M4A `mvhd`
 * duration from a bounded Range GET. If the container cannot be parsed, returns null so
 * the caller can use a conservative fallback extent.
 */
export async function probePreviewDurationMs(url: string): Promise<number | null> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch (_) {
    throw new AdapterError('sourceUnavailable', 'Apple Music returned an invalid preview URL')
  }
  if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
    throw new AdapterError('sourceUnavailable', 'Apple Music returned an invalid preview URL')
  }

  try {
    const head = await previewRequest(parsedUrl.href, { method: 'HEAD' })
    if (head.status === 404 || head.status === 410 || head.status === 429) {
      throw previewHttpError(head.status, head.headers['retry-after'])
    }
    // 405/501 and CDN HEAD rejections are non-fatal: the GET below is authoritative.
  } catch (error) {
    if (error instanceof AdapterError) {
      if (error.code === 'cancelled' || error.code === 'deadlineExceeded') throw error
      if (error.code === 'sourceUnavailable' && /no longer|rejected/.test(error.message)) throw error
    }
    // A failed HEAD is non-fatal when GET can still confirm the preview.
  }

  const range = `bytes=0-${PREVIEW_RANGE_BYTES - 1}`
  let get: Awaited<ReturnType<typeof httpRequest>>
  try {
    get = await previewRequest(parsedUrl.href, { method: 'GET', range })
  } catch (error) {
    if (error instanceof AdapterError && error.code === 'cancelled') throw error
    throw error instanceof AdapterError ? error : new AdapterError('network', 'Apple Music preview request failed')
  }
  if (get.status === 416) {
    // Some CDN nodes reject ranges for tiny previews; try one bounded plain GET.
    try {
      get = await previewRequest(parsedUrl.href, { method: 'GET' })
    } catch (error) {
      throw error instanceof AdapterError ? error : new AdapterError('network', 'Apple Music preview request failed')
    }
  }
  if (get.status < 200 || get.status >= 300) throw previewHttpError(get.status, get.headers['retry-after'])
  let duration = parseMp4DurationMs(get.bytes)
  if (duration !== null) return duration

  const total = parseContentRangeTotal(get.headers['content-range'])
  if (total !== null && total > PREVIEW_RANGE_BYTES) {
    const tailStart = Math.max(0, total - PREVIEW_RANGE_BYTES)
    try {
      const tail = await previewRequest(parsedUrl.href, {
        method: 'GET',
        range: `bytes=${tailStart}-${total - 1}`
      })
      if (tail.status >= 200 && tail.status < 300) {
        duration = parseMp4DurationMs(tail.bytes)
        if (duration !== null) return duration
      }
    } catch (_) {
      /* fall through to conservative fallback */
    }
  }
  return null
}
