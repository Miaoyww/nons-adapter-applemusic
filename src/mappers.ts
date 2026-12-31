import { AdapterError } from '@nonsplayer/music-adapter-sdk'
import type {
  CoverImage,
  EntityKind,
  EntityRef,
  MusicCredit,
  MusicEntity,
  MusicTrack
} from '@nonsplayer/music-adapter-sdk'
import { DEFAULT_STOREFRONT, SOURCE } from './constants'

export interface ApiResource {
  id?: string | number
  type?: string
  attributes?: Record<string, any>
  relationships?: Record<string, any>
  views?: Record<string, any>
}

export interface TrackRecord {
  track: MusicTrack
  previewUrl: string | null
  publishedAt: number | null
  rawId: string
  storefront: string
}

export interface TrackMapOptions {
  referenceId?: string
  fallbackAlbumId?: string | null
  fallbackAlbumName?: string | null
  fallbackArtwork?: any
}

const EMPTY_COVER: CoverImage = { original: '', small: '', normal: '', large: '', exlarge: '' }

export function toCount(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

export function toNonNegativeInt(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

export function parseDateMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const timestamp = Date.parse(value.includes('T') ? value : `${value.trim()}T00:00:00Z`)
  return Number.isFinite(timestamp) ? timestamp : null
}

export function plainText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function artworkAt(artwork: any, size: number): string {
  if (!artwork || typeof artwork.url !== 'string') return ''
  const url = artwork.url
  if (!url) return ''
  return url
    .replace(/\{w\}/g, String(size))
    .replace(/\{h\}/g, String(size))
    .replace(/\{c\}/g, 'cc')
    .replace(/\{f\}/g, 'jpg')
}

export function coverFromArtwork(artwork: any): CoverImage {
  if (!artwork || typeof artwork.url !== 'string' || !artwork.url) return { ...EMPTY_COVER }
  const originalSize = Math.max(
    1024,
    toNonNegativeInt(artwork.width),
    toNonNegativeInt(artwork.height)
  )
  return {
    original: artworkAt(artwork, originalSize),
    small: artworkAt(artwork, 128),
    normal: artworkAt(artwork, 256),
    large: artworkAt(artwork, 512),
    exlarge: artworkAt(artwork, 1024)
  }
}

function itunesArtworkAt(url: string, size: number): string {
  if (!url) return ''
  if (/\d+x\d+bb/.test(url)) return url.replace(/\d+x\d+bb/g, `${size}x${size}bb`)
  return url
}

export function coverFromItunesArtwork(url: unknown): CoverImage {
  if (typeof url !== 'string' || !url) return { ...EMPTY_COVER }
  return {
    original: itunesArtworkAt(url, 1200),
    small: itunesArtworkAt(url, 128),
    normal: itunesArtworkAt(url, 256),
    large: itunesArtworkAt(url, 512),
    exlarge: itunesArtworkAt(url, 1024)
  }
}

export function emptyCover(): CoverImage {
  return { ...EMPTY_COVER }
}

export function entityRef(kind: EntityKind, id: string): EntityRef {
  return { source: SOURCE, kind, id }
}

function numericId(value: unknown): string | null {
  const text = String(value ?? '')
  return /^\d+$/.test(text) ? text : null
}

export function parseAlbumIdFromUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = /\/album\/(?:[^/?#]+\/)?(\d+)(?:[?#]|$)/i.exec(value)
  return match ? match[1] : null
}

function relationshipData(resource: ApiResource, name: string): any[] {
  const data = resource.relationships?.[name]?.data
  return Array.isArray(data) ? data : []
}

export function creditsFromResource(
  resource: ApiResource,
  fallbackName: unknown
): MusicCredit[] {
  const credits: MusicCredit[] = []
  for (const artist of relationshipData(resource, 'artists')) {
    if (!artist || typeof artist !== 'object') continue
    const id = numericId(artist.id)
    const name = typeof artist.attributes?.name === 'string' ? artist.attributes.name.trim() : ''
    if (!id || !name) continue
    credits.push({ name, reference: entityRef('artist', id) })
  }
  if (credits.length) return credits
  const name = typeof fallbackName === 'string' ? fallbackName.trim() : ''
  return name ? [{ name, reference: null }] : []
}

function firstPreviewUrl(attributes: Record<string, any>): string | null {
  const previews = Array.isArray(attributes.previews) ? attributes.previews : []
  for (const preview of previews) {
    const url = typeof preview === 'string' ? preview : preview?.url
    if (typeof url !== 'string' || !url) continue
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password) {
        return parsed.href
      }
    } catch (_) {
      /* ignore malformed preview URLs */
    }
  }
  return null
}

export function trackRecordFromCatalog(
  resource: ApiResource,
  storefront: string,
  options: TrackMapOptions = {}
): TrackRecord {
  const rawId = numericId(resource.id)
  if (!rawId) throw new AdapterError('invalidData', 'Apple Music track id must be numeric')
  const attributes = resource.attributes ?? {}
  const album = relationshipData(resource, 'albums').find(
    (item) => item && (item.type === 'albums' || item.type === 'library-albums')
  )
  const albumId =
    numericId(album?.id) ??
    parseAlbumIdFromUrl(attributes.url) ??
    numericId(options.fallbackAlbumId)
  const fallbackArtist =
    attributes.artistName ??
    attributes.albumArtistName ??
    album?.attributes?.artistName ??
    ''
  const artists = creditsFromResource(resource, fallbackArtist)
  const artist =
    typeof attributes.artistName === 'string' && attributes.artistName.trim()
      ? attributes.artistName.trim()
      : artists.map((credit) => credit.name).join(' / ')
  const albumName =
    (typeof album?.attributes?.name === 'string' && album.attributes.name) ||
    (typeof attributes.albumName === 'string' && attributes.albumName) ||
    (typeof options.fallbackAlbumName === 'string' && options.fallbackAlbumName) ||
    ''
  const previewUrl = firstPreviewUrl(attributes)
  const artwork = album?.attributes?.artwork ?? attributes.artwork ?? options.fallbackArtwork
  const referenceId = options.referenceId ?? rawId
  const track: MusicTrack = {
    reference: entityRef('track', referenceId),
    title: typeof attributes.name === 'string' && attributes.name.trim() ? attributes.name : '未知歌曲',
    aliases: [],
    artist,
    artists,
    album: albumName,
    albumReference: albumId ? entityRef('album', albumId) : null,
    durationMs: toNonNegativeInt(attributes.durationInMillis),
    cover: coverFromArtwork(artwork),
    associations: [],
    lyricIdentifiers: [{ kind: 'song-id', id: rawId }],
    unavailableReason: previewUrl ? null : 'sourceUnavailable'
  }
  return {
    track,
    previewUrl,
    publishedAt: parseDateMs(attributes.releaseDate ?? album?.attributes?.releaseDate),
    rawId,
    storefront
  }
}

export function trackRecordFromItunes(
  item: Record<string, any>,
  storefront: string,
  referenceIdOverride?: string
): TrackRecord {
  const rawId = numericId(item.trackId)
  if (!rawId) throw new AdapterError('invalidData', 'iTunes track id must be numeric')
  const artistName = typeof item.artistName === 'string' ? item.artistName.trim() : ''
  const artistId = numericId(item.artistId)
  const artists: MusicCredit[] = artistName
    ? [
        {
          name: artistName,
          reference: artistId ? entityRef('artist', artistId) : null
        }
      ]
    : []
  const albumId = numericId(item.collectionId)
  let previewUrl: string | null = null
  if (typeof item.previewUrl === 'string' && item.previewUrl) {
    try {
      const parsed = new URL(item.previewUrl)
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        previewUrl = parsed.href
      }
    } catch (_) {
      previewUrl = null
    }
  }
  const track: MusicTrack = {
    reference: entityRef('track', referenceIdOverride ?? rawId),
    title: typeof item.trackName === 'string' && item.trackName.trim() ? item.trackName : '未知歌曲',
    aliases: [],
    artist: artistName || artists.map((credit) => credit.name).join(' / '),
    artists,
    album: typeof item.collectionName === 'string' ? item.collectionName : '',
    albumReference: albumId ? entityRef('album', albumId) : null,
    durationMs: toNonNegativeInt(item.trackTimeMillis),
    cover: coverFromItunesArtwork(item.artworkUrl100 ?? item.artworkUrl60),
    associations: [],
    lyricIdentifiers: [{ kind: 'song-id', id: rawId }],
    unavailableReason: previewUrl ? null : 'sourceUnavailable'
  }
  return {
    track,
    previewUrl,
    publishedAt: parseDateMs(item.releaseDate),
    rawId,
    storefront
  }
}

function artistsOfEntity(
  resource: ApiResource,
  fallbackName: unknown
): MusicCredit[] {
  return creditsFromResource(resource, fallbackName)
}

export function albumEntityFromCatalog(resource: ApiResource, _storefront: string): MusicEntity {
  const attributes = resource.attributes ?? {}
  const id = numericId(resource.id)
  if (!id) throw new AdapterError('invalidData', 'Apple Music album id must be numeric')
  const artistName = typeof attributes.artistName === 'string' ? attributes.artistName : ''
  const artists = artistsOfEntity(resource, artistName)
  return {
    reference: entityRef('album', id),
    name:
      typeof attributes.name === 'string' && attributes.name.trim() ? attributes.name : '未知专辑',
    cover: coverFromArtwork(attributes.artwork),
    subtitle: artistName || artists.map((credit) => credit.name).join(' / '),
    trackCount: toCount(attributes.trackCount),
    creator: null,
    liked: false,
    playCount: null,
    publishedAt: parseDateMs(attributes.releaseDate),
    artists
  }
}

export function albumEntityFromItunes(item: Record<string, any>): MusicEntity {
  const id = numericId(item.collectionId)
  if (!id) throw new AdapterError('invalidData', 'iTunes album id must be numeric')
  const artistName = typeof item.artistName === 'string' ? item.artistName.trim() : ''
  const artistId = numericId(item.artistId)
  const artists: MusicCredit[] = artistName
    ? [{ name: artistName, reference: artistId ? entityRef('artist', artistId) : null }]
    : []
  return {
    reference: entityRef('album', id),
    name:
      typeof item.collectionName === 'string' && item.collectionName.trim()
        ? item.collectionName
        : '未知专辑',
    cover: coverFromItunesArtwork(item.artworkUrl100 ?? item.artworkUrl60),
    subtitle: artistName,
    trackCount: toCount(item.trackCount),
    creator: null,
    liked: false,
    playCount: null,
    publishedAt: parseDateMs(item.releaseDate),
    artists
  }
}

function playlistSubtitle(attributes: Record<string, any>): string {
  const curator = typeof attributes.curatorName === 'string' ? attributes.curatorName.trim() : ''
  if (curator) return curator
  return plainText(attributes.editorialNotes?.short ?? attributes.description?.short ?? '')
}

export function playlistEntityFromCatalog(resource: ApiResource, _storefront: string): MusicEntity {
  const attributes = resource.attributes ?? {}
  const id = String(resource.id ?? '')
  if (!/^pl\.[A-Za-z0-9._-]+$/.test(id)) {
    throw new AdapterError('invalidData', 'Apple Music playlist id is invalid')
  }
  const tracks = relationshipData(resource, 'tracks')
  const trackCount = toCount(attributes.trackCount) || tracks.length
  return {
    reference: entityRef('playlist', id),
    name:
      typeof attributes.name === 'string' && attributes.name.trim() ? attributes.name : '未知歌单',
    cover: coverFromArtwork(attributes.artwork),
    subtitle: playlistSubtitle(attributes),
    trackCount,
    creator: null,
    liked: false,
    playCount: null,
    publishedAt: parseDateMs(attributes.lastModifiedDate),
    artists: []
  }
}

export function artistEntityFromCatalog(resource: ApiResource, _storefront: string): MusicEntity {
  const attributes = resource.attributes ?? {}
  const id = numericId(resource.id)
  if (!id) throw new AdapterError('invalidData', 'Apple Music artist id must be numeric')
  const name =
    typeof attributes.name === 'string' && attributes.name.trim() ? attributes.name : '未知艺人'
  const genres = Array.isArray(attributes.genreNames)
    ? attributes.genreNames.filter(
        (item: unknown): item is string => typeof item === 'string' && Boolean(item.trim())
      )
    : []
  return {
    reference: entityRef('artist', id),
    name,
    cover: coverFromArtwork(attributes.artwork),
    subtitle: genres.join(' · ') || 'Apple Music 艺人',
    trackCount: 0,
    creator: null,
    liked: false,
    playCount: null,
    publishedAt: null,
    artists: [{ name, reference: entityRef('artist', id) }]
  }
}

export function artistEntityFromItunes(item: Record<string, any>): MusicEntity {
  const id = numericId(item.artistId)
  if (!id) throw new AdapterError('invalidData', 'iTunes artist id must be numeric')
  const name =
    typeof item.artistName === 'string' && item.artistName.trim() ? item.artistName : '未知艺人'
  const genre = typeof item.primaryGenreName === 'string' ? item.primaryGenreName.trim() : ''
  return {
    reference: entityRef('artist', id),
    name,
    cover: emptyCover(),
    subtitle: genre || 'Apple Music 艺人',
    trackCount: 0,
    creator: null,
    liked: false,
    playCount: null,
    publishedAt: null,
    artists: [{ name, reference: entityRef('artist', id) }]
  }
}

export function trackEntityFromTrack(track: MusicTrack, publishedAt: number | null = null): MusicEntity {
  return {
    reference: track.reference,
    name: track.title,
    cover: track.cover,
    subtitle: track.artist,
    trackCount: 1,
    creator: null,
    liked: false,
    playCount: null,
    publishedAt,
    artists: track.artists
  }
}

export function descriptionFromCatalog(resource: ApiResource): string | null {
  const attributes = resource.attributes ?? {}
  const text =
    attributes.editorialNotes?.standard ??
    attributes.description?.standard ??
    attributes.editorialNotes?.short ??
    attributes.description?.short ??
    ''
  const cleaned = plainText(text)
  return cleaned || null
}

export function defaultStorefrontOr(value: string): string {
  return value || DEFAULT_STOREFRONT
}
