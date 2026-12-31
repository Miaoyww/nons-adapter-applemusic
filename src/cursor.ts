import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import type { PageRequest } from '@nonsplayer/music-adapter-sdk'

export type CursorBinding = Record<string, string | number | boolean | null>

interface CursorPayload {
  v: 1
  op: string
  limit: number
  offset: number
  bind: CursorBinding
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('invalid base64url')
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function hashText(text: string): string {
  let hash = 0x811c9dc5
  const bytes = new TextEncoder().encode(text)
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function validateLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AdapterError('invalidData', 'page limit must be an integer from 1 to 100')
  }
  return limit
}

export function encodeCursor(payload: CursorPayload): string {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
}

export function decodeCursor(cursor: string): CursorPayload | null {
  try {
    const text = new TextDecoder().decode(decodeBase64Url(cursor))
    const value = JSON.parse(text)
    if (
      !value ||
      typeof value !== 'object' ||
      value.v !== 1 ||
      typeof value.op !== 'string' ||
      !Number.isInteger(value.limit) ||
      !Number.isInteger(value.offset) ||
      value.offset < 0 ||
      !value.bind ||
      typeof value.bind !== 'object'
    ) {
      return null
    }
    return value as CursorPayload
  } catch (_) {
    return null
  }
}

export interface CursorScope {
  op: string
  bind: CursorBinding
}

export interface PreparedPage {
  offset: number
  limit: number
}

export function readPage(
  page: PageRequest | null | undefined,
  scope: CursorScope,
  defaultLimit = 30
): PreparedPage {
  const limit = validateLimit(page?.limit ?? defaultLimit)
  const cursor = page?.cursor ?? null
  if (cursor === null || cursor === undefined) return { offset: 0, limit }
  if (typeof cursor !== 'string' || !cursor) {
    throw new AdapterError('invalidData', 'invalid page cursor')
  }
  const payload = decodeCursor(cursor)
  if (!payload || payload.op !== scope.op || payload.limit !== limit) {
    throw new AdapterError('invalidData', 'page cursor does not match this query')
  }
  const bindKeys = Object.keys(scope.bind)
  const payloadKeys = Object.keys(payload.bind)
  if (bindKeys.length !== payloadKeys.length) {
    throw new AdapterError('invalidData', 'page cursor does not match this query')
  }
  for (const key of bindKeys) {
    if (payload.bind[key] !== scope.bind[key]) {
      throw new AdapterError('invalidData', 'page cursor does not match this query')
    }
  }
  return { offset: payload.offset, limit }
}

export function nextCursorFor(
  scope: CursorScope,
  offset: number,
  limit: number,
  returned: number,
  hasMore: boolean
): string | null {
  if (!hasMore || returned <= 0) return null
  return encodeCursor({
    v: 1,
    op: scope.op,
    limit,
    offset: offset + returned,
    bind: scope.bind
  })
}
