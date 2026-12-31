import { AdapterError, defineMusicAdapter } from '@nonsplayer/music-adapter-sdk'
import type {
  AdapterCallContext,
  BusinessRequest,
  BusinessResponse,
  EntityRef,
  MusicTrack,
  ResolveRequest,
  WireResource
} from '@nonsplayer/music-adapter-sdk'
import {
  categoriesCatalog,
  detailCatalog,
  artistAlbumsCatalog,
  artistTracksCatalog,
  getTrackRecord,
  radarCatalog,
  readTrackCatalog,
  recommendedPlaylistsCatalog,
  recommendedTracksCatalog,
  searchCatalog,
  suggestionsCatalog,
  trackInformationCatalog,
  tracksCatalog,
  unsupportedOperation
} from './catalog'
import {
  DESCRIPTOR,
  PREVIEW_ACTUAL_QUALITY,
  PREVIEW_ACTUAL_QUALITY_RANK,
  QUALITY_RANK,
  SOURCE,
  resolveStorefront
} from './constants'
import { conservativePreviewEndMs, probePreviewDurationMs } from './preview'

function requireRequest<T>(request: T | null | undefined): T {
  if (!request || typeof request !== 'object') {
    throw new AdapterError('invalidData', 'missing request')
  }
  return request
}

function configuredStorefront(ctx: AdapterCallContext<unknown>): string {
  return resolveStorefront(ctx.configuration)
}

function validatePlaybackRef(ref: EntityRef | null | undefined): void {
  if (!ref || ref.source !== SOURCE || ref.kind !== 'track') {
    throw new AdapterError('invalidData', 'playback request must reference an applemusic track')
  }
  if (typeof ref.id !== 'string' || !/^(?:[a-z]{2}:)?\d+$/.test(ref.id)) {
    throw new AdapterError('invalidData', 'invalid Apple Music track id')
  }
}

const adapter = defineMusicAdapter({
  descriptor: DESCRIPTOR,

  async readTrack(ctx: AdapterCallContext<EntityRef>): Promise<MusicTrack> {
    const request = requireRequest(ctx.request)
    return readTrackCatalog(configuredStorefront(ctx), request)
  },

  async resolvePlayback(ctx: AdapterCallContext<ResolveRequest>): Promise<WireResource> {
    const request = requireRequest(ctx.request)
    validatePlaybackRef(request.track)
    const preferredQuality = String(request.preferredQuality ?? '')
    const requestedRank = QUALITY_RANK[preferredQuality]
    if (
      (requestedRank === undefined || requestedRank > PREVIEW_ACTUAL_QUALITY_RANK) &&
      !request.allowDowngrade
    ) {
      throw new AdapterError(
        'unsupported',
        'Apple Music public previews are AAC previews; lossless/Hi-Res playback requires native DRM decryption'
      )
    }

    const storefront = configuredStorefront(ctx)
    const record = await getTrackRecord(storefront, request.track.id, request.track.id)
    if (!record.previewUrl) {
      throw new AdapterError('sourceUnavailable', 'this Apple Music track has no public preview')
    }
    const durationMs = await probePreviewDurationMs(record.previewUrl)
    const endMs = conservativePreviewEndMs(durationMs)
    return {
      metadata: {
        actualQuality: PREVIEW_ACTUAL_QUALITY,
        extent: {
          kind: 'preview',
          startMs: 0,
          endMs
        },
        expiresAtMs: null
      },
      url: record.previewUrl,
      headers: []
    }
  },

  async business(ctx: AdapterCallContext<BusinessRequest>): Promise<BusinessResponse> {
    const request = requireRequest(ctx.request)
    const storefront = configuredStorefront(ctx)
    switch (request.operation) {
      case 'search':
        return searchCatalog(storefront, request)
      case 'suggestions':
        return suggestionsCatalog(storefront, request.keyword)
      case 'detail':
        return detailCatalog(storefront, request.entity)
      case 'tracks':
        return tracksCatalog(storefront, request)
      case 'artistAlbums':
        return artistAlbumsCatalog(storefront, request)
      case 'artistTracks':
        return artistTracksCatalog(storefront, request)
      case 'trackInformation':
        return trackInformationCatalog(storefront, request)
      case 'categories':
        return categoriesCatalog()
      case 'recommendedPlaylists':
        return recommendedPlaylistsCatalog(storefront, request)
      case 'recommendedTracks':
        return recommendedTracksCatalog(storefront)
      case 'radar':
        return radarCatalog(storefront)
      default:
        return unsupportedOperation()
    }
  }
})

export default adapter
