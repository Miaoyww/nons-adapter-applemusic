import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import type { MusicEntity, MusicTrack } from '@nonsplayer/music-adapter-sdk'
import { ITUNES_ORIGIN, USER_AGENT } from './constants'
import { httpRequest, parseRetryAfterMs } from './http'
import {
  albumEntityFromItunes,
  artistEntityFromItunes,
  trackRecordFromItunes
} from './mappers'
import type { TrackRecord } from './mappers'

const ITUNES_TIMEOUT_MS = 15_000
const ITUNES_MAX_BYTES = 4 * 1024 * 1024

async function itunesGetJson(path: string): Promise<any> {
  let response
  try {
    response = await httpRequest(`${ITUNES_ORIGIN}${path}`, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json'
      },
      timeoutMs: ITUNES_TIMEOUT_MS,
      maxBytes: ITUNES_MAX_BYTES,
      truncate: false,
      followRedirects: true
    })
  } catch (error) {
    throw error instanceof AdapterError
      ? error
      : new AdapterError('network', 'iTunes catalog request failed')
  }
  if (response.status === 404) throw new AdapterError('notFound', 'iTunes item was not found')
  if (response.status === 429) {
    throw new AdapterError(
      'rateLimited',
      'iTunes rate limit reached',
      parseRetryAfterMs(response.headers['retry-after'])
    )
  }
  if (response.status === 400) throw new AdapterError('invalidData', 'iTunes rejected the request')
  if (response.status === 403) throw new AdapterError('regionRestricted', 'iTunes region restriction')
  if (response.status < 200 || response.status >= 300) {
    throw new AdapterError('sourceUnavailable', `iTunes request failed (HTTP ${response.status})`)
  }
  try {
    return response.json()
  } catch (_) {
    throw new AdapterError('sourceUnavailable', 'iTunes returned an invalid response')
  }
}

function assertRawId(rawId: string, kind: string): void {
  const valid = kind === 'playlist' ? /^pl\.[A-Za-z0-9._-]+$/.test(rawId) : /^\d+$/.test(rawId)
  if (!valid) throw new AdapterError('invalidData', `invalid Apple Music ${kind} id`)
}

const ITUNES_ENTITIES: Record<string, string> = {
  track: 'song',
  album: 'album',
  artist: 'musicArtist'
}

export interface ItunesSearchPage {
  items: Array<MusicTrack | MusicEntity>
  hasMore: boolean
}

export async function itunesSearchPage(
  kind: 'track' | 'album' | 'artist',
  term: string,
  storefront: string,
  offset: number,
  limit: number
): Promise<ItunesSearchPage> {
  const entity = ITUNES_ENTITIES[kind]
  const params = new URLSearchParams({
    term,
    media: 'music',
    entity,
    limit: '200',
    country: storefront
  })
  const payload = await itunesGetJson(`/search?${params.toString()}`)
  const results = Array.isArray(payload?.results) ? payload.results : []
  let mapped: Array<MusicTrack | MusicEntity>
  if (kind === 'track') {
    mapped = results
      .filter((item: any) => item && item.wrapperType === 'track' && item.kind === 'song')
      .map((item: any) => trackRecordFromItunes(item, storefront).track)
  } else if (kind === 'album') {
    mapped = results
      .filter((item: any) => item && item.wrapperType === 'collection')
      .map((item: any) => albumEntityFromItunes(item))
  } else {
    mapped = results
      .filter((item: any) => item && item.wrapperType === 'artist')
      .map((item: any) => artistEntityFromItunes(item))
  }
  const items = mapped.slice(offset, offset + limit)
  return { items, hasMore: items.length > 0 && offset + items.length < mapped.length }
}

export async function itunesLookupTrack(
  rawId: string,
  storefront: string,
  referenceIdOverride?: string
): Promise<TrackRecord> {
  assertRawId(rawId, 'track')
  const params = new URLSearchParams({
    id: rawId,
    entity: 'song',
    country: storefront
  })
  const payload = await itunesGetJson(`/lookup?${params.toString()}`)
  const results = Array.isArray(payload?.results) ? payload.results : []
  const item = results.find(
    (entry: any) => entry && entry.wrapperType === 'track' && String(entry.trackId) === rawId
  )
  if (!item) throw new AdapterError('notFound', 'iTunes track was not found')
  return trackRecordFromItunes(item, storefront, referenceIdOverride)
}

export interface ItunesAlbumResult {
  entity: MusicEntity
  description: string | null
  tracks: TrackRecord[]
}

export async function itunesLookupAlbum(rawId: string, storefront: string): Promise<ItunesAlbumResult> {
  assertRawId(rawId, 'album')
  const params = new URLSearchParams({
    id: rawId,
    entity: 'song',
    country: storefront
  })
  const payload = await itunesGetJson(`/lookup?${params.toString()}`)
  const results = Array.isArray(payload?.results) ? payload.results : []
  const collection = results.find(
    (entry: any) => entry && entry.wrapperType === 'collection' && String(entry.collectionId) === rawId
  )
  if (!collection) throw new AdapterError('notFound', 'iTunes album was not found')
  const entity = albumEntityFromItunes(collection)
  const tracks = results
    .filter((entry: any) => entry && entry.wrapperType === 'track')
    .map((entry: any) => trackRecordFromItunes(entry, storefront))
  return { entity, description: null, tracks }
}

export interface ItunesArtistResult {
  entity: MusicEntity
  albums: MusicEntity[]
}

export async function itunesLookupArtist(rawId: string, storefront: string): Promise<ItunesArtistResult> {
  assertRawId(rawId, 'artist')
  const params = new URLSearchParams({
    id: rawId,
    entity: 'album',
    country: storefront
  })
  const payload = await itunesGetJson(`/lookup?${params.toString()}`)
  const results = Array.isArray(payload?.results) ? payload.results : []
  const artist = results.find(
    (entry: any) => entry && entry.wrapperType === 'artist' && String(entry.artistId) === rawId
  )
  if (!artist) throw new AdapterError('notFound', 'iTunes artist was not found')
  return {
    entity: artistEntityFromItunes(artist),
    albums: results
      .filter((entry: any) => entry && entry.wrapperType === 'collection')
      .map((entry: any) => albumEntityFromItunes(entry))
  }
}
