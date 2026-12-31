import test from 'node:test'
import assert from 'node:assert/strict'
import {
  APPLE_API,
  APPLE_WEB,
  ITUNES,
  PREVIEW_ORIGIN,
  TOKEN_1,
  albumResource,
  artistResource,
  createHarness,
  headerValue,
  json,
  playlistResource,
  songResource
} from './helpers.mjs'

function itunesTrack(id, options = {}) {
  return {
    wrapperType: 'track',
    kind: 'song',
    artistId: 3001,
    collectionId: Number(options.albumId ?? '2001'),
    trackId: Number(id),
    artistName: options.artistName ?? 'Test Artist',
    collectionName: options.albumName ?? 'Test Album',
    trackName: options.title ?? `iTunes Song ${id}`,
    previewUrl: options.previewUrl ?? `https://audio-ssl.itunes.apple.com/preview/${id}.m4a`,
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/itunes/100x100bb.jpg',
    releaseDate: '2024-01-02T08:00:00Z',
    trackTimeMillis: options.durationMs ?? 180_000,
    country: 'USA',
    primaryGenreName: 'Pop'
  }
}

function itunesAlbum(id = '2001', options = {}) {
  return {
    wrapperType: 'collection',
    collectionType: 'Album',
    artistId: 3001,
    collectionId: Number(id),
    artistName: options.artistName ?? 'Test Artist',
    collectionName: options.name ?? 'iTunes Album',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/itunes/100x100bb.jpg',
    releaseDate: '2024-01-02T08:00:00Z',
    trackCount: options.trackCount ?? 2,
    country: 'USA',
    primaryGenreName: 'Pop'
  }
}

function itunesArtist(id = '3001', options = {}) {
  return {
    wrapperType: 'artist',
    artistType: 'Artist',
    artistName: options.name ?? 'Test Artist',
    artistId: Number(id),
    primaryGenreName: 'Pop'
  }
}

function createItunesRoutes({ songs, albums = [], artists = [] }) {
  return {
    'GET /search': (ctx) => {
      const entity = ctx.url.searchParams.get('entity')
      if (entity === 'song') {
        return json(200, { resultCount: songs.length, results: songs })
      }
      if (entity === 'album') {
        return json(200, { resultCount: albums.length, results: albums })
      }
      if (entity === 'musicArtist') {
        return json(200, { resultCount: artists.length, results: artists })
      }
      return json(200, { resultCount: 0, results: [] })
    }
  }
}

test('iTunes search fallback pages tracks and maps albums and artists when token extraction fails', async () => {
  const songs = [itunesTrack('1001'), itunesTrack('1002'), itunesTrack('1003')]
  const albums = [itunesAlbum('2001')]
  const artists = [itunesArtist('3001')]
  const itunesRoutes = createItunesRoutes({ songs, albums, artists })
  const h = createHarness({ tokenMode: 'none', itunesRoutes })

  const first = await h.call('music.business', {
    operation: 'search',
    keyword: 'Fallback',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(first.type, 'tracks')
  assert.equal(first.data.items.length, 2)
  assert.ok(first.data.nextCursor)
  assert.equal(first.data.items[0].title, 'iTunes Song 1001')
  assert.equal(first.data.items[0].reference.id, '1001')
  assert.deepEqual(first.data.items[0].albumReference, { source: 'applemusic', kind: 'album', id: '2001' })
  assert.deepEqual(first.data.items[0].artists, [
    { name: 'Test Artist', reference: { source: 'applemusic', kind: 'artist', id: '3001' } }
  ])
  assert.equal(first.data.items[0].cover.small, 'https://is1-ssl.mzstatic.com/image/thumb/Music/itunes/128x128bb.jpg')
  assert.equal(first.data.items[0].lyricIdentifiers[0].id, '1001')
  assert.equal(h.state.has('developer-token'), false)
  const firstRequests = h.requests.map((request) => new URL(request.url))
  assert.equal(firstRequests[0].origin, APPLE_WEB)
  assert.equal(firstRequests[0].pathname, '/us/browse')
  const itunesSearch = firstRequests.find((url) => url.origin === ITUNES)
  assert.ok(itunesSearch)
  assert.equal(itunesSearch.pathname, '/search')
  assert.equal(itunesSearch.searchParams.get('term'), 'Fallback')
  assert.equal(itunesSearch.searchParams.get('media'), 'music')
  assert.equal(itunesSearch.searchParams.get('entity'), 'song')
  assert.equal(itunesSearch.searchParams.get('limit'), '200')
  assert.equal(itunesSearch.searchParams.get('country'), 'us')

  const second = await h.call('music.business', {
    operation: 'search',
    keyword: 'Fallback',
    kind: 'track',
    page: { cursor: first.data.nextCursor, limit: 2 }
  })
  assert.equal(second.data.items.length, 1)
  assert.equal(second.data.items[0].title, 'iTunes Song 1003')
  assert.equal(second.data.nextCursor, null)

  const albumsResult = await h.call('music.business', {
    operation: 'search',
    keyword: 'Fallback',
    kind: 'album',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(albumsResult.type, 'entities')
  assert.equal(albumsResult.data.items.length, 1)
  assert.equal(albumsResult.data.items[0].name, 'iTunes Album')
  assert.equal(albumsResult.data.items[0].reference.id, '2001')
  assert.equal(albumsResult.data.items[0].trackCount, 2)

  const artistsResult = await h.call('music.business', {
    operation: 'search',
    keyword: 'Fallback',
    kind: 'artist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(artistsResult.type, 'entities')
  assert.equal(artistsResult.data.items[0].name, 'Test Artist')
  assert.equal(artistsResult.data.items[0].reference.id, '3001')

  const beforePlaylist = h.requests.length
  const playlistResult = await h.callRaw('music.business', {
    operation: 'search',
    keyword: 'Fallback',
    kind: 'playlist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(playlistResult.status, 'error')
  assert.equal(playlistResult.data.code, 'sourceUnavailable')
  assert.equal(
    h.requests.slice(beforePlaylist).filter((request) => new URL(request.url).origin === ITUNES).length,
    0
  )
  await h.sandbox.api.shutdown()
})

test('iTunes lookup fallback serves read-track, resolve-playback, album tracks and artist detail', async () => {
  const itunesRoutes = {
    'GET /lookup': (ctx) => {
      const id = ctx.url.searchParams.get('id')
      const entity = ctx.url.searchParams.get('entity')
      if (entity === 'song' && id === '1001') {
        return json(200, { resultCount: 1, results: [itunesTrack('1001')] })
      }
      if (entity === 'song' && id === '2001') {
        return json(200, {
          resultCount: 3,
          results: [itunesAlbum('2001'), itunesTrack('1001'), itunesTrack('1002')]
        })
      }
      if (entity === 'album' && id === '3001') {
        return json(200, {
          resultCount: 3,
          results: [itunesArtist('3001'), itunesAlbum('2001'), itunesAlbum('2002')]
        })
      }
      return json(200, { resultCount: 0, results: [] })
    }
  }
  const h = createHarness({ tokenMode: 'none', itunesRoutes })

  const track = await h.call('music.read-track', {
    source: 'applemusic',
    kind: 'track',
    id: '1001'
  })
  assert.equal(track.title, 'iTunes Song 1001')
  assert.equal(track.reference.id, '1001')
  assert.equal(track.albumReference.id, '2001')
  assert.equal(track.durationMs, 180_000)
  const lookupRequests = h.requests.filter((request) => new URL(request.url).origin === ITUNES)
  assert.equal(new URL(lookupRequests.at(-1).url).pathname, '/lookup')
  assert.equal(new URL(lookupRequests.at(-1).url).searchParams.get('id'), '1001')
  assert.equal(new URL(lookupRequests.at(-1).url).searchParams.get('entity'), 'song')

  const preview = await h.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.equal(preview.metadata.actualQuality, 'higher')
  assert.deepEqual(preview.metadata.extent, { kind: 'preview', startMs: 0, endMs: 89_024 })
  assert.equal(preview.url, 'https://audio-ssl.itunes.apple.com/preview/1001.m4a')
  const previewCalls = h.requests.filter((request) => new URL(request.url).origin === PREVIEW_ORIGIN)
  assert.equal(previewCalls.length, 2)
  assert.equal(previewCalls[0].method, 'HEAD')
  assert.equal(previewCalls[1].method, 'GET')
  assert.equal(previewCalls[1].url, preview.url)

  const albumDetail = await h.call('music.business', {
    operation: 'detail',
    entity: { source: 'applemusic', kind: 'album', id: '2001' }
  })
  assert.equal(albumDetail.data.item.name, 'iTunes Album')
  assert.equal(albumDetail.data.item.trackCount, 2)
  assert.equal(albumDetail.data.description, null)

  const albumTracks = await h.call('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'album', id: '2001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(albumTracks.data.items.length, 2)
  assert.equal(albumTracks.data.items[0].title, 'iTunes Song 1001')
  assert.equal(albumTracks.data.nextCursor, null)

  const artistDetail = await h.call('music.business', {
    operation: 'detail',
    entity: { source: 'applemusic', kind: 'artist', id: '3001' }
  })
  assert.equal(artistDetail.data.item.name, 'Test Artist')
  assert.equal(artistDetail.data.albumCount, 2)

  const artistAlbums = await h.call('music.business', {
    operation: 'artistAlbums',
    artist: { source: 'applemusic', kind: 'artist', id: '3001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(artistAlbums.data.items.length, 2)
  assert.equal(artistAlbums.data.items[1].reference.id, '2002')
  assert.equal(artistAlbums.data.nextCursor, null)
  await h.sandbox.api.shutdown()
})

test('server errors from amp-api fall back to iTunes search while keeping the token cache', async () => {
  const h = createHarness({
    routes: {
      'GET /v1/catalog/us/search': () => json(500, { errors: [{ status: '500' }] })
    },
    itunesRoutes: createItunesRoutes({ songs: [itunesTrack('1001')], albums: [itunesAlbum('2001')], artists: [itunesArtist('3001')] })
  })
  const result = await h.call('music.business', {
    operation: 'search',
    keyword: 'ServerError',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(result.data.items.length, 1)
  assert.equal(result.data.items[0].title, 'iTunes Song 1001')
  const ampCalls = h.requests.filter((request) => new URL(request.url).origin === APPLE_API)
  assert.equal(ampCalls.length, 1)
  assert.equal(headerValue(ampCalls[0], 'authorization'), `Bearer ${TOKEN_1}`)
  const itunesCalls = h.requests.filter((request) => new URL(request.url).origin === ITUNES)
  assert.equal(itunesCalls.length, 1)
  assert.equal(h.state.has('developer-token'), true)
  await h.sandbox.api.shutdown()
})
