import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  APPLE_API,
  APPLE_WEB,
  COVER_URL,
  EXPIRED_TOKEN,
  ITUNES,
  PREVIEW_ORIGIN,
  TOKEN_1,
  TOKEN_2,
  albumResource,
  artistResource,
  createHarness,
  createRouter,
  headerValue,
  json,
  makeToken,
  manifest,
  mp4Bytes,
  playlistResource,
  previewResponse,
  repoRoot,
  response,
  songResource
} from './helpers.mjs'

const envelopeError = (result) => result?.data?.code

test('descriptor matches manifest and sandbox blocks Node globals', async () => {
  const h = createHarness()
  const descriptor = await h.call('music.descriptor')
  assert.deepEqual(descriptor, manifest.descriptor)
  assert.equal(descriptor.source, 'applemusic')
  assert.equal(descriptor.displayName, 'Apple Music')
  assert.equal(descriptor.contractVersion, 3)
  assert.deepEqual(descriptor.capabilities, ['search', 'browse', 'recommendations'])
  assert.equal(descriptor.loginMethods, undefined)
  assert.ok(!descriptor.capabilities.includes('lyrics'))
  assert.ok(!descriptor.capabilities.includes('account'))
  for (const kind of ['track', 'album', 'artist', 'playlist']) {
    assert.match(descriptor.shareLinkTemplates[kind], /^https:\/\/music\.apple\.com\/us\/.+?\/\{id\}$/)
  }
  assert.equal(manifest.permissions.state, true)
  assert.equal(manifest.permissions.credentials, false)
  const field = manifest.settings.fields[0]
  assert.equal(field.key, 'storefront')
  assert.equal(field.default, 'us')
  assert.equal(field.editor.kind, 'select')
  assert.ok(field.editor.options.some((option) => option.value === 'us'))
  assert.ok(field.editor.options.some((option) => option.value === 'cn'))
  assert.ok(field.editor.options.some((option) => option.value === 'jp'))
  assert.equal(manifest.repository, 'https://github.com/Miaoyww/nons-adapter-applemusic')

  const leaks = vm.runInContext(
    'JSON.stringify([typeof Buffer, typeof process, typeof require, typeof fs, typeof module, typeof globalThis.nonsHost])',
    h.sandbox.context
  )
  assert.deepEqual(JSON.parse(leaks), [
    'undefined',
    'undefined',
    'undefined',
    'undefined',
    'object',
    'object'
  ])
  assert.equal(h.sandbox.leakedTimerCount(), 0)
  await h.sandbox.api.shutdown()
})

test('release ZIP has root manifest.json, adapter.js and License under size limits', async () => {
  const zipPath = resolve(repoRoot, `applemusic-${manifest.version}.zip`)
  const buffer = await readFile(zipPath)
  assert.ok(buffer.byteLength > 0)
  assert.ok(buffer.byteLength < 64 * 1024 * 1024)
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(eocd >= 0, 'ZIP end-of-central-directory record must exist')
  const totalEntries = buffer.readUInt16LE(eocd + 10)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  const names = []
  let offset = centralOffset
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory entry signature')
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'))
    offset += 46 + nameLength + extraLength + commentLength
  }
  assert.deepEqual(names.sort(), ['License', 'adapter.js', 'manifest.json'])
  for (const name of names) assert.ok(!name.includes('/') && !name.includes('\\'))
})

test('developer token is extracted from page script, cached in state and reused', async () => {
  const state = new Map()
  const h = createHarness({ state })
  const result = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(result.type, 'tracks')
  assert.equal(result.data.items.length, 2)

  const urls = h.requests.map((request) => new URL(request.url))
  assert.equal(urls[0].origin, APPLE_WEB)
  assert.equal(urls[0].pathname, '/us/browse')
  assert.equal(urls[1].origin, APPLE_WEB)
  assert.equal(urls[1].pathname, '/assets/index~test.js')
  assert.equal(urls[2].origin, APPLE_API)
  assert.equal(urls[2].pathname, '/v1/catalog/us/search')

  const amp = h.requests[2]
  assert.equal(headerValue(amp, 'authorization'), `Bearer ${TOKEN_1}`)
  assert.equal(headerValue(amp, 'origin'), APPLE_WEB)
  assert.equal(headerValue(amp, 'referer'), `${APPLE_WEB}/`)
  assert.ok(headerValue(amp, 'user-agent').includes('Mozilla/5.0'))
  assert.equal(headerValue(amp, 'media-user-token'), undefined)
  assert.equal(headerValue(amp, 'cookie'), undefined)

  const cached = JSON.parse(state.get('developer-token'))
  assert.equal(cached.token, TOKEN_1)
  assert.ok(cached.expiresAtMs > Date.now() + 24 * 60 * 60 * 1000)
  assert.equal(h.host.stateCalls.filter(([action, key]) => action === 'set' && key === 'developer-token').length, 1)
  await h.sandbox.api.shutdown()

  const h2 = createHarness({ state })
  await h2.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(h2.requests.length, 1)
  assert.equal(new URL(h2.requests[0].url).origin, APPLE_API)
  assert.equal(headerValue(h2.requests[0], 'authorization'), `Bearer ${TOKEN_1}`)
  assert.equal(JSON.parse(state.get('developer-token')).token, TOKEN_1)
  await h2.sandbox.api.shutdown()
})

test('401 refreshes the developer token, retries once and updates state', async () => {
  const state = new Map([
    ['developer-token', JSON.stringify({ token: TOKEN_1, expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000 })]
  ])
  let currentToken = TOKEN_1
  const router = createRouter({ token: () => currentToken, state: undefined })
  const harness = createHarness({ state, router })
  const authHeaders = []
  router.state.routes['GET /v1/catalog/us/search'] = (ctx) => {
    authHeaders.push(ctx.headers.authorization)
    if (ctx.headers.authorization === `Bearer ${TOKEN_1}`) {
      currentToken = TOKEN_2
      return json(401, { errors: [{ title: 'Unauthorized', status: '401' }] })
    }
    return json(200, { results: { songs: { data: [songResource('1001')] } } })
  }
  const result = await harness.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(result.type, 'tracks')
  assert.equal(result.data.items.length, 1)
  assert.deepEqual(authHeaders, [`Bearer ${TOKEN_1}`, `Bearer ${TOKEN_2}`])
  assert.equal(JSON.parse(state.get('developer-token')).token, TOKEN_2)
  const paths = harness.requests.map((request) => new URL(request.url).pathname)
  assert.deepEqual(paths, [
    '/v1/catalog/us/search',
    '/us/browse',
    '/assets/index~test.js',
    '/v1/catalog/us/search'
  ])
  await harness.sandbox.api.shutdown()
})

test('a rejected token only retries once and playlist errors are not masked by fallback', async () => {
  const state = new Map([
    ['developer-token', JSON.stringify({ token: TOKEN_1, expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000 })]
  ])
  let currentToken = TOKEN_1
  const router = createRouter({ token: () => currentToken })
  const h = createHarness({ state, router })
  router.state.routes['GET /v1/catalog/us/search'] = (ctx) => {
    if (ctx.headers.authorization === `Bearer ${TOKEN_1}`) currentToken = TOKEN_2
    return json(401, { errors: [{ title: 'Unauthorized', status: '401' }] })
  }
  const result = await h.callRaw('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'playlist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(result.status, 'error')
  assert.equal(envelopeError(result), 'sourceUnavailable')
  assert.equal(result.data.retryAfterMs, null)
  const ampCalls = h.requests.filter((request) => new URL(request.url).origin === APPLE_API)
  assert.equal(ampCalls.length, 2)
  assert.equal(JSON.parse(state.get('developer-token')).token, TOKEN_2)
  await h.sandbox.api.shutdown()
})

test('expired state token is refreshed before the catalog request', async () => {
  const state = new Map([
    ['developer-token', JSON.stringify({ token: EXPIRED_TOKEN, expiresAtMs: Date.now() - 60_000 })]
  ])
  const h = createHarness({ state })
  await h.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  const paths = h.requests.map((request) => new URL(request.url).pathname)
  assert.equal(paths[0], '/us/browse')
  assert.equal(paths[1], '/assets/index~test.js')
  assert.equal(paths[2], '/v1/catalog/us/search')
  assert.equal(headerValue(h.requests[2], 'authorization'), `Bearer ${TOKEN_1}`)
  assert.equal(JSON.parse(state.get('developer-token')).token, TOKEN_1)
  await h.sandbox.api.shutdown()
})

test('developer token can be extracted inline from the browse page', async () => {
  const h = createHarness({ tokenMode: 'page' })
  await h.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  const paths = h.requests.map((request) => new URL(request.url).pathname)
  assert.deepEqual(paths, ['/us/browse', '/v1/catalog/us/search'])
  assert.equal(headerValue(h.requests[1], 'authorization'), `Bearer ${TOKEN_1}`)
  await h.sandbox.api.shutdown()
})

test('catalog search maps track, album, artist and playlist results', async () => {
  const h = createHarness()
  const tracks = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(tracks.type, 'tracks')
  assert.equal(tracks.data.total, null)
  assert.equal(tracks.data.description, null)
  assert.equal(tracks.data.items.length, 2)
  assert.ok(tracks.data.nextCursor)
  const track = tracks.data.items[0]
  assert.deepEqual(track.reference, { source: 'applemusic', kind: 'track', id: '1001' })
  assert.equal(track.title, 'Test Song')
  assert.equal(track.artist, 'Test Artist')
  assert.deepEqual(track.aliases, [])
  assert.equal(track.album, 'Test Album')
  assert.deepEqual(track.albumReference, { source: 'applemusic', kind: 'album', id: '2001' })
  assert.equal(track.durationMs, 201_000)
  assert.deepEqual(track.associations, [])
  assert.deepEqual(track.lyricIdentifiers, [{ kind: 'song-id', id: '1001' }])
  assert.equal(track.unavailableReason, null)
  assert.deepEqual(track.artists, [
    {
      name: 'Test Artist',
      reference: { source: 'applemusic', kind: 'artist', id: '3001' }
    }
  ])
  assert.equal(track.cover.original, COVER_URL.replace('{w}', '3000').replace('{h}', '3000'))
  assert.equal(track.cover.small, COVER_URL.replace('{w}', '128').replace('{h}', '128'))
  assert.equal(track.cover.normal, COVER_URL.replace('{w}', '256').replace('{h}', '256'))
  assert.equal(track.cover.large, COVER_URL.replace('{w}', '512').replace('{h}', '512'))
  assert.equal(track.cover.exlarge, COVER_URL.replace('{w}', '1024').replace('{h}', '1024'))
  for (const value of Object.values(track.cover)) {
    assert.ok(value.startsWith('https://'))
    assert.ok(!value.includes('{w}') && !value.includes('{h}'))
  }

  const searchRequest = new URL(h.requests[h.requests.length - 1].url)
  assert.equal(searchRequest.pathname, '/v1/catalog/us/search')
  assert.equal(searchRequest.searchParams.get('term'), 'Test Query')
  assert.equal(searchRequest.searchParams.get('types'), 'songs')
  assert.equal(searchRequest.searchParams.get('limit'), '2')
  assert.equal(searchRequest.searchParams.get('offset'), '0')
  assert.equal(searchRequest.searchParams.get('include[songs]'), 'artists')

  const albums = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'album',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(albums.type, 'entities')
  assert.equal(albums.data.items.length, 1)
  assert.equal(albums.data.nextCursor, null)
  const album = albums.data.items[0]
  assert.deepEqual(album.reference, { source: 'applemusic', kind: 'album', id: '2001' })
  assert.equal(album.name, 'Test Album')
  assert.equal(album.subtitle, 'Test Artist')
  assert.equal(album.trackCount, 2)
  assert.equal(album.creator, null)
  assert.equal(album.liked, false)
  assert.equal(album.playCount, null)
  assert.equal(album.publishedAt, Date.parse('2024-01-02T00:00:00Z'))
  assert.equal(album.artists[0].reference.id, '3001')

  const artists = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'artist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(artists.type, 'entities')
  assert.equal(artists.data.items[0].name, 'Test Artist')
  assert.equal(artists.data.items[0].subtitle, 'Pop · Music')
  assert.equal(artists.data.items[0].cover.small, COVER_URL.replace('{w}', '128').replace('{h}', '128'))

  const playlists = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'playlist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(playlists.type, 'entities')
  assert.equal(playlists.data.items[0].reference.id, 'pl.test123')
  assert.equal(playlists.data.items[0].name, 'Test Playlist')
  assert.equal(playlists.data.items[0].subtitle, 'Test Curator')
  assert.equal(playlists.data.items[0].trackCount, 2)
  assert.equal(playlists.data.items[0].artists.length, 0)
  await h.sandbox.api.shutdown()
})

test('search pagination cursors are bound to query, kind, storefront and limit', async () => {
  const h = createHarness()
  const first = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.ok(first.data.nextCursor)
  const before = h.requests.length
  const second = await h.call('music.business', {
    operation: 'search',
    keyword: 'Test Query',
    kind: 'track',
    page: { cursor: first.data.nextCursor, limit: 2 }
  })
  assert.ok(second.data.items.length > 0)
  const request = new URL(h.requests[before].url)
  assert.equal(request.searchParams.get('offset'), '2')
  assert.equal(request.searchParams.get('limit'), '2')

  const mismatches = [
    { operation: 'search', keyword: 'Other Query', kind: 'track', page: { cursor: first.data.nextCursor, limit: 2 } },
    { operation: 'search', keyword: 'Test Query', kind: 'album', page: { cursor: first.data.nextCursor, limit: 2 } },
    { operation: 'search', keyword: 'Test Query', kind: 'track', page: { cursor: first.data.nextCursor, limit: 1 } }
  ]
  for (const requestBody of mismatches) {
    const result = await h.callRaw('music.business', requestBody)
    assert.equal(result.status, 'error')
    assert.equal(envelopeError(result), 'invalidData')
  }
  const requestsBeforeEmpty = h.requests.length
  const empty = await h.call('music.business', {
    operation: 'search',
    keyword: '   ',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  assert.deepEqual(empty.data.items, [])
  assert.equal(empty.data.nextCursor, null)
  assert.equal(h.requests.length, requestsBeforeEmpty)
  await h.sandbox.api.shutdown()
})

test('storefront configuration selects token page and catalog path; invalid setting falls back to us', async () => {
  const jp = createHarness({ configuration: { storefront: 'jp' } })
  await jp.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  const jpPaths = jp.requests.map((request) => new URL(request.url).pathname)
  assert.equal(jpPaths[0], '/jp/browse')
  assert.equal(jpPaths[2], '/v1/catalog/jp/search')
  await jp.sandbox.api.shutdown()

  const fallback = createHarness({ configuration: { storefront: '../evil' } })
  await fallback.call('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'track',
    page: { cursor: null, limit: 2 }
  })
  const fallbackPaths = fallback.requests.map((request) => new URL(request.url).pathname)
  assert.equal(fallbackPaths[0], '/us/browse')
  assert.equal(fallbackPaths[2], '/v1/catalog/us/search')
  await fallback.sandbox.api.shutdown()
})

test('read-track maps song metadata, accepts scoped IDs and rejects invalid IDs', async () => {
  const h = createHarness()
  const track = await h.call('music.read-track', { source: 'applemusic', kind: 'track', id: '1001' })
  assert.deepEqual(track.reference, { source: 'applemusic', kind: 'track', id: '1001' })
  assert.equal(track.title, 'Test Song')
  assert.equal(track.artist, 'Test Artist')
  assert.equal(track.album, 'Test Album')
  assert.deepEqual(track.albumReference, { source: 'applemusic', kind: 'album', id: '2001' })
  assert.equal(track.lyricIdentifiers[0].kind, 'song-id')
  assert.equal(track.lyricIdentifiers[0].id, '1001')
  const firstAmp = h.requests.find((request) => new URL(request.url).origin === APPLE_API)
  assert.equal(headerValue(firstAmp, 'authorization'), `Bearer ${TOKEN_1}`)
  assert.match(firstAmp.url, /\/songs\/1001\?include=artists$/)

  const scoped = await h.call('music.read-track', {
    source: 'applemusic',
    kind: 'track',
    id: 'us:1001'
  })
  assert.equal(scoped.reference.id, 'us:1001')
  assert.equal(scoped.lyricIdentifiers[0].id, '1001')
  const scopedAmp = h.requests.filter((request) => new URL(request.url).origin === APPLE_API).at(-1)
  assert.match(scopedAmp.url, /\/songs\/1001\?include=artists$/)

  const invalid = await h.callRaw('music.read-track', {
    source: 'applemusic',
    kind: 'track',
    id: '../1001'
  })
  assert.equal(invalid.status, 'error')
  assert.equal(envelopeError(invalid), 'invalidData')
  const wrongKind = await h.callRaw('music.read-track', {
    source: 'applemusic',
    kind: 'album',
    id: '2001'
  })
  assert.equal(envelopeError(wrongKind), 'invalidData')

  const missing = createHarness({
    routes: {
      'GET /v1/catalog/us/songs/9999': () => json(404, { errors: [{ status: '404' }] })
    }
  })
  const notFound = await missing.callRaw('music.read-track', {
    source: 'applemusic',
    kind: 'track',
    id: '9999'
  })
  assert.equal(notFound.status, 'error')
  assert.equal(envelopeError(notFound), 'notFound')
  assert.equal(missing.requests.filter((request) => new URL(request.url).origin === ITUNES).length, 0)
  await h.sandbox.api.shutdown()
  await missing.sandbox.api.shutdown()
})

test('album, playlist and artist details plus paginated track/album endpoints', async () => {
  const routes = {
    'GET /v1/catalog/us/albums/2001/tracks': (ctx) => {
      const offset = Number(ctx.url.searchParams.get('offset'))
      return json(200, {
        data: offset === 0 ? [songResource('1001'), songResource('1002')] : [songResource('1003')],
        next: offset === 0 ? '/v1/catalog/us/albums/2001/tracks?offset=2' : undefined
      })
    },
    'GET /v1/catalog/us/playlists/pl.test123/tracks': (ctx) =>
      json(200, {
        data: [songResource('1001'), songResource('1002')],
        next: '/v1/catalog/us/playlists/pl.test123/tracks?offset=2'
      }),
    'GET /v1/catalog/us/artists/3001/albums': (ctx) =>
      json(200, {
        data: [albumResource('2001')],
        next: '/v1/catalog/us/artists/3001/albums?offset=1'
      }),
    'GET /v1/catalog/us/artists/3001/songs': (ctx) =>
      json(200, {
        data: [songResource('1001')],
        next: '/v1/catalog/us/artists/3001/songs?offset=1'
      })
  }
  const h = createHarness({ routes })
  const albumDetail = await h.call('music.business', {
    operation: 'detail',
    entity: { source: 'applemusic', kind: 'album', id: '2001' }
  })
  assert.equal(albumDetail.type, 'detail')
  assert.equal(albumDetail.data.item.name, 'Test Album')
  assert.equal(albumDetail.data.item.reference.id, '2001')
  assert.equal(albumDetail.data.item.trackCount, 2)
  assert.equal(albumDetail.data.description, 'Album notes & more')
  assert.equal(albumDetail.data.albumCount, null)
  const albumDetailReq = new URL(h.requests.at(-1).url)
  assert.equal(albumDetailReq.searchParams.get('limit'), null)
  assert.equal(albumDetailReq.searchParams.get('include'), 'artists')

  const playlistDetail = await h.call('music.business', {
    operation: 'detail',
    entity: { source: 'applemusic', kind: 'playlist', id: 'pl.test123' }
  })
  assert.equal(playlistDetail.data.item.name, 'Test Playlist')
  assert.equal(playlistDetail.data.item.trackCount, 2)
  assert.equal(playlistDetail.data.description, 'Playlist description')
  const playlistDetailReq = new URL(h.requests.at(-1).url)
  assert.equal(playlistDetailReq.searchParams.get('limit'), null)
  assert.equal(playlistDetailReq.searchParams.get('include'), 'artists')

  const artistDetail = await h.call('music.business', {
    operation: 'detail',
    entity: { source: 'applemusic', kind: 'artist', id: '3001' }
  })
  assert.equal(artistDetail.data.item.name, 'Test Artist')
  assert.equal(artistDetail.data.item.artists[0].reference.id, '3001')
  assert.equal(artistDetail.data.description, 'Artist bio')
  assert.equal(artistDetail.data.albumCount, 2)
  const artistDetailReq = new URL(h.requests.at(-1).url)
  assert.equal(artistDetailReq.searchParams.get('views'), 'full-albums,top-songs')
  assert.equal(artistDetailReq.searchParams.get('limit'), null)

  const albumPage1 = await h.call('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'album', id: '2001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(albumPage1.type, 'tracks')
  assert.equal(albumPage1.data.items.length, 2)
  assert.ok(albumPage1.data.nextCursor)
  assert.equal(albumPage1.data.items[0].albumReference.id, '2001')
  const albumTracksReq = new URL(h.requests.at(-1).url)
  assert.equal(albumTracksReq.searchParams.get('limit'), '2')
  assert.equal(albumTracksReq.searchParams.get('offset'), '0')
  assert.equal(albumTracksReq.searchParams.get('include'), 'artists')

  const albumPage2 = await h.call('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'album', id: '2001' },
    page: { cursor: albumPage1.data.nextCursor, limit: 2 }
  })
  assert.equal(albumPage2.data.items.length, 1)
  assert.equal(albumPage2.data.nextCursor, null)
  assert.equal(new URL(h.requests.at(-1).url).searchParams.get('offset'), '2')

  const wrongAlbumCursor = await h.callRaw('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'album', id: '2002' },
    page: { cursor: albumPage1.data.nextCursor, limit: 2 }
  })
  assert.equal(envelopeError(wrongAlbumCursor), 'invalidData')

  const playlistTracks = await h.call('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'playlist', id: 'pl.test123' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(playlistTracks.data.items.length, 2)
  assert.ok(playlistTracks.data.nextCursor)
  const playlistReq = new URL(h.requests.at(-1).url)
  assert.equal(playlistReq.pathname, '/v1/catalog/us/playlists/pl.test123/tracks')
  assert.equal(playlistReq.searchParams.get('include'), 'artists')

  const artistAlbums = await h.call('music.business', {
    operation: 'artistAlbums',
    artist: { source: 'applemusic', kind: 'artist', id: '3001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(artistAlbums.type, 'entities')
  assert.equal(artistAlbums.data.items.length, 1)
  assert.ok(artistAlbums.data.nextCursor)
  assert.equal(new URL(h.requests.at(-1).url).searchParams.get('limit'), '2')

  const artistTracks = await h.call('music.business', {
    operation: 'artistTracks',
    artist: { source: 'applemusic', kind: 'artist', id: '3001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(artistTracks.type, 'tracks')
  assert.equal(artistTracks.data.items.length, 1)
  assert.ok(artistTracks.data.nextCursor)
  const artistSongsReq = new URL(h.requests.at(-1).url)
  assert.equal(artistSongsReq.pathname, '/v1/catalog/us/artists/3001/songs')
  assert.equal(artistSongsReq.searchParams.get('include'), 'artists')

  const info = await h.call('music.business', {
    operation: 'trackInformation',
    track: { source: 'applemusic', kind: 'track', id: '1001' }
  })
  assert.equal(info.type, 'information')
  assert.equal(info.data.artists[0].reference.id, '3001')
  assert.equal(info.data.albumReference.id, '2001')
  assert.ok(info.data.publishedAt > 0)
  await h.sandbox.api.shutdown()
})

test('browse recommendations, categories, suggestions and radar use public charts', async () => {
  const h = createHarness()
  const requestsBeforeCategories = h.requests.length
  const categories = await h.call('music.business', { operation: 'categories' })
  assert.equal(categories.type, 'categories')
  assert.equal(categories.data.length, 14)
  assert.deepEqual(categories.data[0], { name: '流行', group: '曲风' })
  assert.equal(h.requests.length, requestsBeforeCategories)

  const recommended = await h.call('music.business', {
    operation: 'recommendedPlaylists',
    section: 'recommended',
    category: '全部',
    order: 'hot',
    page: { cursor: null, limit: 3 }
  })
  assert.equal(recommended.type, 'entities')
  assert.equal(recommended.data.items.length, 2)
  assert.ok(recommended.data.nextCursor)
  assert.equal(recommended.data.items[0].reference.id, 'pl.chart1')
  const chartsReq = new URL(h.requests.at(-1).url)
  assert.equal(chartsReq.pathname, '/v1/catalog/us/charts')
  assert.equal(chartsReq.searchParams.get('types'), 'playlists')
  assert.equal(chartsReq.searchParams.get('limit'), '3')

  const wrongCategory = await h.callRaw('music.business', {
    operation: 'recommendedPlaylists',
    section: 'square',
    category: '摇滚',
    order: 'hot',
    page: { cursor: recommended.data.nextCursor, limit: 3 }
  })
  assert.equal(envelopeError(wrongCategory), 'invalidData')

  const square = await h.call('music.business', {
    operation: 'recommendedPlaylists',
    section: 'square',
    category: '流行',
    order: 'hot',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(square.type, 'entities')
  assert.equal(square.data.items[0].reference.id, 'pl.test123')
  const squareReq = new URL(h.requests.at(-1).url)
  assert.equal(squareReq.pathname, '/v1/catalog/us/search')
  assert.equal(squareReq.searchParams.get('term'), 'Pop')
  assert.equal(squareReq.searchParams.get('types'), 'playlists')

  const topTracks = await h.call('music.business', { operation: 'recommendedTracks', kind: 'daily' })
  assert.equal(topTracks.type, 'tracks')
  assert.equal(topTracks.data.items.length, 2)
  assert.equal(new URL(h.requests.at(-1).url).searchParams.get('types'), 'songs')
  assert.equal(new URL(h.requests.at(-1).url).searchParams.get('limit'), '100')

  const radar = await h.call('music.business', { operation: 'radar' })
  assert.equal(radar.type, 'entity')
  assert.equal(radar.data.reference.id, 'pl.chart1')

  const suggestions = await h.call('music.business', { operation: 'suggestions', keyword: 'test' })
  assert.equal(suggestions.type, 'suggestions')
  assert.deepEqual(suggestions.data, ['alpha', 'beta'])
  const suggestionReq = new URL(h.requests.at(-1).url)
  assert.equal(suggestionReq.pathname, '/v1/catalog/us/search/suggestions')
  assert.equal(suggestionReq.searchParams.get('term'), 'test')
  assert.equal(suggestionReq.searchParams.get('kinds'), 'terms')
  assert.equal(suggestionReq.searchParams.get('limit'), '10')
  const beforeEmpty = h.requests.length
  const emptySuggestions = await h.call('music.business', { operation: 'suggestions', keyword: '  ' })
  assert.deepEqual(emptySuggestions.data, [])
  assert.equal(h.requests.length, beforeEmpty)
  await h.sandbox.api.shutdown()
})

test('resolve-playback reports an honest preview extent and enforces quality downgrade rules', async () => {
  const h = createHarness()
  const started = h.requests.length
  const resource = await h.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.equal(resource.metadata.actualQuality, 'higher')
  assert.deepEqual(resource.metadata.extent, { kind: 'preview', startMs: 0, endMs: 89_024 })
  assert.equal(resource.metadata.expiresAtMs, null)
  assert.equal(resource.url, `${PREVIEW_ORIGIN}/preview/1001.m4a`)
  assert.deepEqual(resource.headers, [])
  assert.equal(resource.backupUrls, undefined)
  const requests = h.requests.slice(started)
  const songIndex = requests.findIndex((request) => new URL(request.url).origin === APPLE_API)
  const headIndex = requests.findIndex((request) => request.method === 'HEAD')
  const getIndex = requests.findIndex((request) => request.method === 'GET' && new URL(request.url).origin === PREVIEW_ORIGIN)
  assert.ok(songIndex >= 0 && headIndex > songIndex && getIndex > headIndex)
  assert.equal(headerValue(requests[getIndex], 'range'), 'bytes=0-262143')
  assert.equal(headerValue(requests[headIndex], 'authorization'), undefined)
  assert.equal(headerValue(requests[getIndex], 'authorization'), undefined)
  assert.ok(89_024 <= 90_024)

  const beforeStrict = h.requests.length
  for (const quality of ['exhigh', 'lossless', 'hires', 'unknown-quality']) {
    const strict = await h.callRaw('music.resolve-playback', {
      track: { source: 'applemusic', kind: 'track', id: '1001' },
      preferredQuality: quality,
      allowDowngrade: false
    })
    assert.equal(strict.status, 'error')
    assert.equal(envelopeError(strict), 'unsupported')
  }
  assert.equal(h.requests.length, beforeStrict)

  const downgraded = await h.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'lossless',
    allowDowngrade: true
  })
  assert.equal(downgraded.metadata.actualQuality, 'higher')
  assert.equal(downgraded.metadata.extent.kind, 'preview')

  const standard = await h.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'standard',
    allowDowngrade: false
  })
  assert.equal(standard.metadata.extent.kind, 'preview')
  await h.sandbox.api.shutdown()
})

test('preview duration falls back conservatively and preview failures map to sourceUnavailable', async () => {
  const unknown = createHarness({ previewDurationMs: null })
  const fallback = await unknown.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.deepEqual(fallback.metadata.extent, { kind: 'preview', startMs: 0, endMs: 30_000 })
  assert.equal(fallback.metadata.actualQuality, 'higher')
  await unknown.sandbox.api.shutdown()

  const short = createHarness({ previewDurationMs: 30_000 })
  const shortPreview = await short.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.deepEqual(shortPreview.metadata.extent, { kind: 'preview', startMs: 0, endMs: 29_000 })
  await short.sandbox.api.shutdown()

  const head405 = createHarness({
    previewRoutes: {
      'HEAD /preview/1001.m4a': () => response(405, '', { allow: 'GET' }),
      'GET /preview/1001.m4a': (ctx) => previewResponse(ctx, 30_000)
    }
  })
  const viaGet = await head405.call('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.deepEqual(viaGet.metadata.extent, { kind: 'preview', startMs: 0, endMs: 29_000 })
  await head405.sandbox.api.shutdown()

  const missingHead = createHarness({
    previewRoutes: {
      'HEAD /preview/1001.m4a': () => response(404, '')
    }
  })
  const gone = await missingHead.callRaw('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1001' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.equal(envelopeError(gone), 'sourceUnavailable')
  assert.equal(missingHead.requests.filter((request) => request.method === 'GET' && new URL(request.url).origin === PREVIEW_ORIGIN).length, 0)
  await missingHead.sandbox.api.shutdown()

  const noPreview = createHarness({
    songs: { '1002': { data: [songResource('1002', { previewUrl: null })] } }
  })
  const unavailable = await noPreview.callRaw('music.resolve-playback', {
    track: { source: 'applemusic', kind: 'track', id: '1002' },
    preferredQuality: 'higher',
    allowDowngrade: false
  })
  assert.equal(envelopeError(unavailable), 'sourceUnavailable')
  assert.equal(noPreview.requests.filter((request) => new URL(request.url).origin === PREVIEW_ORIGIN).length, 0)
  await noPreview.sandbox.api.shutdown()
})

test('error mapping covers rate limits, invalid requests, unsupported operations and malformed responses', async () => {
  const h = createHarness({
    routes: {
      'GET /v1/catalog/us/search': (ctx) => {
        const types = ctx.url.searchParams.get('types')
        if (types === 'playlists') {
          if (ctx.url.searchParams.get('term') === 'Malformed') {
            return response(200, 'not json', { 'content-type': 'text/plain' })
          }
          return json(429, { errors: [{ status: '429' }] }, { 'retry-after': '2' })
        }
        if (types === 'albums') return json(400, { errors: [{ status: '400' }] })
        return response(200, 'not json', { 'content-type': 'text/plain' })
      }
    }
  })
  const rateLimited = await h.callRaw('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'playlist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(rateLimited.status, 'error')
  assert.equal(envelopeError(rateLimited), 'rateLimited')
  assert.equal(rateLimited.data.retryAfterMs, 2000)

  const badRequest = await h.callRaw('music.business', {
    operation: 'search',
    keyword: 'Test',
    kind: 'album',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(envelopeError(badRequest), 'invalidData')

  const malformed = await h.callRaw('music.business', {
    operation: 'search',
    keyword: 'Malformed',
    kind: 'playlist',
    page: { cursor: null, limit: 2 }
  })
  assert.equal(envelopeError(malformed), 'sourceUnavailable')

  const unsupported = await h.callRaw('music.business', { operation: 'favorites' })
  assert.equal(unsupported.status, 'error')
  assert.equal(envelopeError(unsupported), 'unsupported')
  assert.equal((await h.callRaw('music.account', { operation: 'profile' })).data.code, 'unsupported')
  assert.equal((await h.callRaw('music.get-lyrics', { track: null, subject: { title: 'x' } })).data.code, 'unsupported')

  for (const limit of [0, 101, 1.5, '2']) {
    const result = await h.callRaw('music.business', {
      operation: 'search',
      keyword: 'Test',
      kind: 'playlist',
      page: { cursor: null, limit }
    })
    assert.equal(result.status, 'error')
    assert.equal(envelopeError(result), 'invalidData')
  }
  const wrongSource = await h.callRaw('music.business', {
    operation: 'detail',
    entity: { source: 'other', kind: 'album', id: '2001' }
  })
  assert.equal(envelopeError(wrongSource), 'invalidData')
  const wrongTracksKind = await h.callRaw('music.business', {
    operation: 'tracks',
    entity: { source: 'applemusic', kind: 'track', id: '1001' },
    page: { cursor: null, limit: 2 }
  })
  assert.equal(envelopeError(wrongTracksKind), 'invalidData')
  await h.sandbox.api.shutdown()
})
