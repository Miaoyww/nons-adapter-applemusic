import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import type {
  BusinessRequest,
  BusinessResponse,
  EntityDetail,
  EntityKind,
  EntityRef,
  MusicEntity,
  MusicTrack,
  Page,
  PageRequest,
  TrackInformation,
  TrackPage
} from '@nonsplayer/music-adapter-sdk'
import { CATEGORIES, categoryTerm, SOURCE } from './constants'
import { ampGetJson, isFallbackEligible } from './api'
import { hashText, nextCursorFor, readPage } from './cursor'
import type { CursorScope } from './cursor'
import {
  itunesLookupAlbum,
  itunesLookupArtist,
  itunesLookupTrack,
  itunesSearchPage
} from './itunes'
import {
  albumEntityFromCatalog,
  artistEntityFromCatalog,
  descriptionFromCatalog,
  entityRef,
  parseAlbumIdFromUrl,
  playlistEntityFromCatalog,
  toCount,
  trackEntityFromTrack,
  trackRecordFromCatalog
} from './mappers'
import type { TrackRecord } from './mappers'

const ALL_KINDS: EntityKind[] = ['track', 'album', 'artist', 'playlist']

function invalid(message: string): AdapterError {
  return new AdapterError('invalidData', message)
}

function assertEntityRef(ref: EntityRef | null | undefined, kinds: EntityKind[] = ALL_KINDS): asserts ref is EntityRef {
  if (!ref || typeof ref !== 'object') throw invalid('missing entity reference')
  if (ref.source !== SOURCE) throw invalid('entity source is not applemusic')
  if (!kinds.includes(ref.kind)) throw invalid('unsupported entity kind')
  if (typeof ref.id !== 'string' || !ref.id || ref.id.length > 1024) throw invalid('invalid entity id')
  if (/[\u0000-\u001f\u007f]/.test(ref.id)) throw invalid('invalid entity id')
}

interface ScopedId {
  storefront: string
  rawId: string
  scoped: boolean
}

function splitScopedId(id: string, fallbackStorefront: string): ScopedId {
  const match = /^([a-z]{2}):(.+)$/.exec(id)
  if (match) return { storefront: match[1], rawId: match[2], scoped: true }
  return { storefront: fallbackStorefront, rawId: id, scoped: false }
}

function assertRawId(rawId: string, kind: EntityKind): void {
  const valid = kind === 'playlist' ? /^pl\.[A-Za-z0-9._-]+$/.test(rawId) : /^\d+$/.test(rawId)
  if (!valid) throw invalid(`invalid Apple Music ${kind} id`)
}

function storefrontCandidates(scoped: ScopedId, configured: string): string[] {
  if (scoped.scoped) return [scoped.storefront]
  return configured === 'us' ? [configured] : [configured, 'us']
}

async function primaryThenFallback<T>(
  primary: () => Promise<T>,
  fallback: (() => Promise<T>) | null
): Promise<T> {
  try {
    return await primary()
  } catch (error) {
    if (!fallback || !isFallbackEligible(error)) throw error
    return await fallback()
  }
}

function tracksResponse(page: TrackPage): BusinessResponse {
  return { type: 'tracks', data: page }
}

function entitiesResponse(page: Page<MusicEntity>): BusinessResponse {
  return { type: 'entities', data: page }
}

async function getTrackForStorefront(
  storefront: string,
  rawId: string,
  referenceId: string
): Promise<TrackRecord> {
  return primaryThenFallback(
    async () => {
      const data = await ampGetJson(`/v1/catalog/${storefront}/songs/${rawId}?include=artists`, storefront)
      const resource = data?.data?.[0]
      if (!resource) throw new AdapterError('notFound', 'Apple Music track was not found')
      return trackRecordFromCatalog(resource, storefront, { referenceId })
    },
    async () => itunesLookupTrack(rawId, storefront, referenceId)
  )
}

export async function getTrackRecord(
  configuredStorefront: string,
  requestedId: string,
  referenceId = requestedId
): Promise<TrackRecord> {
  const scoped = splitScopedId(requestedId, configuredStorefront)
  assertRawId(scoped.rawId, 'track')
  let lastError: unknown = new AdapterError('notFound', 'Apple Music track was not found')
  for (const storefront of storefrontCandidates(scoped, configuredStorefront)) {
    try {
      return await getTrackForStorefront(storefront, scoped.rawId, referenceId)
    } catch (error) {
      if (error instanceof AdapterError && error.code === 'notFound') {
        lastError = error
        continue
      }
      throw error
    }
  }
  throw lastError
}

export async function readTrackCatalog(
  configuredStorefront: string,
  ref: EntityRef
): Promise<MusicTrack> {
  assertEntityRef(ref, ['track'])
  const record = await getTrackRecord(configuredStorefront, ref.id, ref.id)
  return record.track
}

type SearchKind = 'track' | 'album' | 'artist' | 'playlist'

const KIND_TO_TYPE: Record<SearchKind, string> = {
  track: 'songs',
  album: 'albums',
  artist: 'artists',
  playlist: 'playlists'
}

function mapSearchItems(
  kind: SearchKind,
  resources: any[],
  storefront: string
): Array<MusicTrack | MusicEntity> {
  const items: Array<MusicTrack | MusicEntity> = []
  for (const resource of resources) {
    try {
      if (kind === 'track') {
        items.push(trackRecordFromCatalog(resource, storefront).track)
      } else if (kind === 'album') {
        items.push(albumEntityFromCatalog(resource, storefront))
      } else if (kind === 'artist') {
        items.push(artistEntityFromCatalog(resource, storefront))
      } else {
        items.push(playlistEntityFromCatalog(resource, storefront))
      }
    } catch (_) {
      /* skip malformed resources instead of failing an entire page */
    }
  }
  return items
}

async function primarySearch(
  kind: SearchKind,
  term: string,
  storefront: string,
  offset: number,
  limit: number
): Promise<{ items: Array<MusicTrack | MusicEntity>; hasMore: boolean }> {
  const type = KIND_TO_TYPE[kind]
  const batch = Math.min(limit, 50)
  const params = new URLSearchParams({
    term,
    types: type,
    limit: String(batch),
    offset: String(offset)
  })
  if (kind === 'track') params.set('include[songs]', 'artists')
  else if (kind === 'album') params.set('include[albums]', 'artists')
  const data = await ampGetJson(
    `/v1/catalog/${storefront}/search?${params.toString()}`,
    storefront
  )
  const section = data?.results?.[type]
  const resources = Array.isArray(section?.data) ? section.data : []
  const items = mapSearchItems(kind, resources, storefront)
  return {
    items,
    hasMore: Boolean(section?.next) || resources.length === batch
  }
}

export async function searchCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'search' }>
): Promise<BusinessResponse> {
  if (!ALL_KINDS.includes(request.kind)) throw invalid('unsupported search kind')
  const kind = request.kind as SearchKind
  const term = String(request.keyword ?? '').trim()
  const scope: CursorScope = {
    op: 'search',
    bind: { kind, sf: configuredStorefront, q: hashText(term) }
  }
  const { offset, limit } = readPage(request.page, scope)
  const empty = (): BusinessResponse =>
    kind === 'track'
      ? tracksResponse({ items: [], nextCursor: null, total: null, description: null })
      : entitiesResponse({ items: [], nextCursor: null })
  if (!term) return empty()

  const result = await primaryThenFallback(
    () => primarySearch(kind, term, configuredStorefront, offset, Math.min(limit, 50)),
    kind === 'playlist'
      ? null
      : async () => {
          const fallback = await itunesSearchPage(
            kind as 'track' | 'album' | 'artist',
            term,
            configuredStorefront,
            offset,
            limit
          )
          return { items: fallback.items, hasMore: fallback.hasMore }
        }
  )
  const nextCursor = nextCursorFor(scope, offset, limit, result.items.length, result.hasMore)
  if (kind === 'track') {
    return tracksResponse({
      items: result.items as MusicTrack[],
      nextCursor,
      total: null,
      description: null
    })
  }
  return entitiesResponse({ items: result.items as MusicEntity[], nextCursor })
}

export async function suggestionsCatalog(
  configuredStorefront: string,
  keyword: string
): Promise<BusinessResponse> {
  const term = String(keyword ?? '').trim()
  if (!term) return { type: 'suggestions', data: [] }
  try {
    const params = new URLSearchParams({
      term,
      kinds: 'terms',
      limit: '10'
    })
    const data = await ampGetJson(
      `/v1/catalog/${configuredStorefront}/search/suggestions?${params.toString()}`,
      configuredStorefront
    )
    const suggestions = Array.isArray(data?.results?.suggestions) ? data.results.suggestions : []
    const seen = new Set<string>()
    const result: string[] = []
    for (const item of suggestions) {
      const value =
        typeof item?.displayTerm === 'string'
          ? item.displayTerm
          : typeof item?.searchTerm === 'string'
            ? item.searchTerm
            : ''
      const trimmed = value.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      result.push(trimmed)
      if (result.length >= 10) break
    }
    return { type: 'suggestions', data: result }
  } catch (_) {
    return { type: 'suggestions', data: [] }
  }
}

async function getAlbumDetail(
  storefront: string,
  rawId: string,
  referenceId: string
): Promise<EntityDetail> {
  return primaryThenFallback(
    async () => {
      const data = await ampGetJson(
        `/v1/catalog/${storefront}/albums/${rawId}?include=artists`,
        storefront
      )
      const resource = data?.data?.[0]
      if (!resource) throw new AdapterError('notFound', 'Apple Music album was not found')
      const item = albumEntityFromCatalog(resource, storefront)
      item.reference = entityRef('album', referenceId)
      return {
        item,
        description: descriptionFromCatalog(resource),
        albumCount: null
      }
    },
    async () => {
      const result = await itunesLookupAlbum(rawId, storefront)
      result.entity.reference = entityRef('album', referenceId)
      return { item: result.entity, description: null, albumCount: null }
    }
  )
}

async function getPlaylistDetail(
  storefront: string,
  rawId: string,
  referenceId: string
): Promise<EntityDetail> {
  const data = await ampGetJson(
    `/v1/catalog/${storefront}/playlists/${rawId}?include=artists`,
    storefront
  )
  const resource = data?.data?.[0]
  if (!resource) throw new AdapterError('notFound', 'Apple Music playlist was not found')
  const item = playlistEntityFromCatalog(resource, storefront)
  item.reference = entityRef('playlist', referenceId)
  return {
    item,
    description: descriptionFromCatalog(resource),
    albumCount: null
  }
}

async function getArtistDetail(
  storefront: string,
  rawId: string,
  referenceId: string
): Promise<EntityDetail> {
  return primaryThenFallback(
    async () => {
      const data = await ampGetJson(
        `/v1/catalog/${storefront}/artists/${rawId}?views=full-albums,top-songs`,
        storefront
      )
      const resource = data?.data?.[0]
      if (!resource) throw new AdapterError('notFound', 'Apple Music artist was not found')
      const item = artistEntityFromCatalog(resource, storefront)
      item.reference = entityRef('artist', referenceId)
      const albums = resource.views?.['full-albums']?.data
      return {
        item,
        description: descriptionFromCatalog(resource),
        albumCount: Array.isArray(albums) ? albums.length : null
      }
    },
    async () => {
      const result = await itunesLookupArtist(rawId, storefront)
      result.entity.reference = entityRef('artist', referenceId)
      return { item: result.entity, description: null, albumCount: result.albums.length }
    }
  )
}

function resolveEntity(
  configuredStorefront: string,
  ref: EntityRef
): { storefront: string; rawId: string } {
  const scoped = splitScopedId(ref.id, configuredStorefront)
  assertRawId(scoped.rawId, ref.kind)
  return { storefront: scoped.storefront, rawId: scoped.rawId }
}

export async function detailCatalog(
  configuredStorefront: string,
  ref: EntityRef
): Promise<BusinessResponse> {
  assertEntityRef(ref)
  if (ref.kind === 'track') {
    const record = await getTrackRecord(configuredStorefront, ref.id, ref.id)
    return {
      type: 'detail',
      data: {
        item: trackEntityFromTrack(record.track, record.publishedAt),
        description: null,
        albumCount: null
      }
    }
  }
  const { storefront, rawId } = resolveEntity(configuredStorefront, ref)
  let detail: EntityDetail
  if (ref.kind === 'album') detail = await getAlbumDetail(storefront, rawId, ref.id)
  else if (ref.kind === 'playlist') detail = await getPlaylistDetail(storefront, rawId, ref.id)
  else detail = await getArtistDetail(storefront, rawId, ref.id)
  return { type: 'detail', data: detail }
}

async function albumTracksPage(
  storefront: string,
  rawId: string,
  page: PageRequest | null | undefined,
  scope: CursorScope
): Promise<TrackPage> {
  const { offset, limit } = readPage(page, scope)
  return primaryThenFallback(
    async () => {
      const data = await ampGetJson(
        `/v1/catalog/${storefront}/albums/${rawId}/tracks?include=artists&limit=${limit}&offset=${offset}`,
        storefront
      )
      const resources = Array.isArray(data?.data) ? data.data : []
      const items: MusicTrack[] = []
      for (const resource of resources) {
        try {
          items.push(trackRecordFromCatalog(resource, storefront, { fallbackAlbumId: rawId }).track)
        } catch (_) {
          /* skip malformed track */
        }
      }
      const hasMore = Boolean(data?.next) || resources.length === limit
      return {
        items,
        nextCursor: nextCursorFor(scope, offset, limit, items.length, hasMore),
        total: null,
        description: null
      }
    },
    async () => {
      const album = await itunesLookupAlbum(rawId, storefront)
      const all = album.tracks.map((record) => record.track)
      const items = all.slice(offset, offset + limit)
      return {
        items,
        nextCursor: nextCursorFor(
          scope,
          offset,
          limit,
          items.length,
          items.length > 0 && offset + items.length < all.length
        ),
        total: null,
        description: null
      }
    }
  )
}

async function playlistTracksPage(
  storefront: string,
  rawId: string,
  page: PageRequest | null | undefined,
  scope: CursorScope
): Promise<TrackPage> {
  const { offset, limit } = readPage(page, scope)
  const data = await ampGetJson(
    `/v1/catalog/${storefront}/playlists/${rawId}/tracks?include=artists&limit=${limit}&offset=${offset}`,
    storefront
  )
  const resources = Array.isArray(data?.data) ? data.data : []
  const items: MusicTrack[] = []
  for (const resource of resources) {
    try {
      items.push(trackRecordFromCatalog(resource, storefront).track)
    } catch (_) {
      /* skip malformed track */
    }
  }
  const hasMore = Boolean(data?.next) || resources.length === limit
  return {
    items,
    nextCursor: nextCursorFor(scope, offset, limit, items.length, hasMore),
    total: null,
    description: null
  }
}

async function artistTracksPage(
  storefront: string,
  rawId: string,
  page: PageRequest | null | undefined,
  scope: CursorScope
): Promise<TrackPage> {
  const { offset, limit } = readPage(page, scope)
  const data = await ampGetJson(
    `/v1/catalog/${storefront}/artists/${rawId}/songs?include=artists&limit=${limit}&offset=${offset}`,
    storefront
  )
  const resources = Array.isArray(data?.data) ? data.data : []
  const items: MusicTrack[] = []
  for (const resource of resources) {
    try {
      items.push(trackRecordFromCatalog(resource, storefront).track)
    } catch (_) {
      /* skip malformed track */
    }
  }
  const hasMore = Boolean(data?.next) || resources.length === limit
  return {
    items,
    nextCursor: nextCursorFor(scope, offset, limit, items.length, hasMore),
    total: null,
    description: null
  }
}

export async function tracksCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'tracks' }>
): Promise<BusinessResponse> {
  assertEntityRef(request.entity, ['album', 'playlist', 'artist'])
  const ref = request.entity
  const { storefront, rawId } = resolveEntity(configuredStorefront, ref)
  if (ref.kind === 'album') {
    const scope: CursorScope = { op: 'tracks', bind: { kind: 'album', id: rawId, sf: storefront } }
    return tracksResponse(await albumTracksPage(storefront, rawId, request.page, scope))
  }
  if (ref.kind === 'playlist') {
    const scope: CursorScope = {
      op: 'tracks',
      bind: { kind: 'playlist', id: rawId, sf: storefront }
    }
    return tracksResponse(await playlistTracksPage(storefront, rawId, request.page, scope))
  }
  const scope: CursorScope = { op: 'tracks', bind: { kind: 'artist', id: rawId, sf: storefront } }
  return tracksResponse(await artistTracksPage(storefront, rawId, request.page, scope))
}

export async function artistAlbumsCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'artistAlbums' }>
): Promise<BusinessResponse> {
  assertEntityRef(request.artist, ['artist'])
  const { storefront, rawId } = resolveEntity(configuredStorefront, request.artist)
  const scope: CursorScope = { op: 'artistAlbums', bind: { id: rawId, sf: storefront } }
  const { offset, limit } = readPage(request.page, scope)
  const items = await primaryThenFallback(
    async () => {
      const data = await ampGetJson(
        `/v1/catalog/${storefront}/artists/${rawId}/albums?limit=${limit}&offset=${offset}`,
        storefront
      )
      const resources = Array.isArray(data?.data) ? data.data : []
      return {
        entities: resources.map((resource: any) => albumEntityFromCatalog(resource, storefront)),
        hasMore: Boolean(data?.next) || resources.length === limit
      }
    },
    async () => {
      const result = await itunesLookupArtist(rawId, storefront)
      const page = result.albums.slice(offset, offset + limit)
      return {
        entities: page,
        hasMore: page.length > 0 && offset + page.length < result.albums.length
      }
    }
  )
  return entitiesResponse({
    items: items.entities,
    nextCursor: nextCursorFor(scope, offset, limit, items.entities.length, items.hasMore)
  })
}

export async function artistTracksCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'artistTracks' }>
): Promise<BusinessResponse> {
  assertEntityRef(request.artist, ['artist'])
  const { storefront, rawId } = resolveEntity(configuredStorefront, request.artist)
  const scope: CursorScope = { op: 'artistTracks', bind: { id: rawId, sf: storefront } }
  return tracksResponse(await artistTracksPage(storefront, rawId, request.page, scope))
}

export async function trackInformationCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'trackInformation' }>
): Promise<BusinessResponse> {
  assertEntityRef(request.track, ['track'])
  const record = await getTrackRecord(configuredStorefront, request.track.id, request.track.id)
  const info: TrackInformation = {
    artists: record.track.artists,
    albumReference: record.track.albumReference,
    publishedAt: record.publishedAt
  }
  return { type: 'information', data: info }
}

export function categoriesCatalog(): BusinessResponse {
  return {
    type: 'categories',
    data: CATEGORIES.map((category) => ({ name: category.name, group: category.group }))
  }
}

export async function recommendedPlaylistsCatalog(
  configuredStorefront: string,
  request: Extract<BusinessRequest, { operation: 'recommendedPlaylists' }>
): Promise<BusinessResponse> {
  const section = String(request.section || 'recommended')
  const category = String(request.category || '全部')
  const order = String(request.order || 'hot')
  const scope: CursorScope = {
    op: 'recommendedPlaylists',
    bind: { section, category, order, sf: configuredStorefront }
  }
  const { offset, limit } = readPage(request.page, scope)

  const fetchCategorySearch = async (): Promise<{
    items: MusicEntity[]
    hasMore: boolean
  }> => {
    const batch = Math.min(limit, 50)
    const params = new URLSearchParams({
      term: categoryTerm(category),
      types: 'playlists',
      limit: String(batch),
      offset: String(offset)
    })
    const data = await ampGetJson(
      `/v1/catalog/${configuredStorefront}/search?${params.toString()}`,
      configuredStorefront
    )
    const sectionData = data?.results?.playlists
    const resources = Array.isArray(sectionData?.data) ? sectionData.data : []
    const items: MusicEntity[] = []
    for (const resource of resources) {
      try {
        items.push(playlistEntityFromCatalog(resource, configuredStorefront))
      } catch (_) {
        /* skip malformed playlist */
      }
    }
    return { items, hasMore: Boolean(sectionData?.next) || resources.length === batch }
  }

  const fetchCharts = async (): Promise<{ items: MusicEntity[]; hasMore: boolean }> => {
    const params = new URLSearchParams({
      types: 'playlists',
      limit: String(limit),
      offset: String(offset)
    })
    const data = await ampGetJson(
      `/v1/catalog/${configuredStorefront}/charts?${params.toString()}`,
      configuredStorefront
    )
    const chart = data?.results?.playlists?.[0]
    const resources = Array.isArray(chart?.data) ? chart.data : []
    const items: MusicEntity[] = []
    for (const resource of resources) {
      try {
        items.push(playlistEntityFromCatalog(resource, configuredStorefront))
      } catch (_) {
        /* skip malformed playlist */
      }
    }
    return { items, hasMore: Boolean(chart?.next) || resources.length === limit }
  }

  const useCategorySearch = section === 'square' && category !== '全部' && category.trim() !== ''
  const result = useCategorySearch ? await fetchCategorySearch() : await fetchCharts()
  return entitiesResponse({
    items: result.items,
    nextCursor: nextCursorFor(scope, offset, limit, result.items.length, result.hasMore)
  })
}

export async function recommendedTracksCatalog(
  configuredStorefront: string
): Promise<BusinessResponse> {
  const data = await ampGetJson(
    `/v1/catalog/${configuredStorefront}/charts?types=songs&limit=100`,
    configuredStorefront
  )
  const resources = Array.isArray(data?.results?.songs?.[0]?.data)
    ? data.results.songs[0].data
    : []
  const items: MusicTrack[] = []
  for (const resource of resources) {
    try {
      items.push(trackRecordFromCatalog(resource, configuredStorefront).track)
    } catch (_) {
      /* skip malformed track */
    }
  }
  return tracksResponse({ items, nextCursor: null, total: null, description: null })
}

export async function radarCatalog(configuredStorefront: string): Promise<BusinessResponse> {
  const data = await ampGetJson(
    `/v1/catalog/${configuredStorefront}/charts?types=playlists&limit=1`,
    configuredStorefront
  )
  const resource = data?.results?.playlists?.[0]?.data?.[0]
  if (!resource) throw new AdapterError('notFound', 'Apple Music chart playlist was not found')
  return { type: 'entity', data: playlistEntityFromCatalog(resource, configuredStorefront) }
}

export function unsupportedOperation(): never {
  throw new AdapterError('unsupported', 'operation is not supported by this adapter')
}
