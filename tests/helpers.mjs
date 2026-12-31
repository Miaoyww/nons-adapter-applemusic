import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MockNonsHostError,
  createAdapterTestHost,
  loadAdapterInSandbox
} from '@nonsplayer/music-adapter-sdk/testing'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const adapterSource = await readFile(resolve(repoRoot, 'dist/adapter.js'), 'utf8')
export const manifest = JSON.parse(await readFile(resolve(repoRoot, 'manifest.json'), 'utf8'))

export const APPLE_WEB = 'https://music.apple.com'
export const APPLE_API = 'https://amp-api.music.apple.com'
export const PREVIEW_ORIGIN = 'https://audio-ssl.itunes.apple.com'
export const ITUNES = 'https://itunes.apple.com'
export const COVER_URL = 'https://is1-ssl.mzstatic.com/image/thumb/Music/test/{w}x{h}bb.jpg'

export function base64url(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
}

export function makeToken(label = 'token', expiresAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000) {
  const header = base64url({ alg: 'none', typ: 'JWT' })
  const payload = base64url({
    iss: 'AMPWebPlay',
    sub: label,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(expiresAtMs / 1000)
  })
  return `${header}.${payload}.signature`
}

export const TOKEN_1 = makeToken('first')
export const TOKEN_2 = makeToken('second', Date.now() + 60 * 24 * 60 * 60 * 1000)
export const EXPIRED_TOKEN = makeToken('expired', Date.now() - 60_000)

function writeU32(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function box(type, payload) {
  const out = new Uint8Array(8 + payload.length)
  writeU32(out, 0, out.length)
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
  out.set(payload, 8)
  return out
}

export function mp4Bytes(durationMs = 90_024) {
  const ftyp = box('ftyp', new TextEncoder().encode('M4A \0\0\0\0'))
  const mvhdPayload = new Uint8Array(24)
  // version/flags = 0, creation/modification = 0
  writeU32(mvhdPayload, 12, 1000)
  writeU32(mvhdPayload, 16, Math.round(durationMs))
  const mvhd = box('mvhd', mvhdPayload)
  const moov = box('moov', mvhd)
  const out = new Uint8Array(ftyp.length + moov.length)
  out.set(ftyp, 0)
  out.set(moov, ftyp.length)
  return out
}

export function response(status, body, headers = {}, url = '') {
  let bytes
  let contentType = 'application/json'
  if (body instanceof Uint8Array) bytes = body
  else if (typeof body === 'string') {
    bytes = new TextEncoder().encode(body)
    contentType = 'text/plain; charset=utf-8'
  } else if (body == null) bytes = new Uint8Array(0)
  else bytes = new TextEncoder().encode(JSON.stringify(body))
  const merged = { 'content-type': contentType, ...headers }
  return { status, url, headers: Object.entries(merged), body: bytes }
}

export function json(status, body, headers = {}, url = '') {
  return response(status, body, headers, url)
}

export function html(status, text, url = '') {
  return response(status, text, { 'content-type': 'text/html; charset=utf-8' }, url)
}

export function headerValue(request, name) {
  const needle = name.toLowerCase()
  if (Array.isArray(request.headers)) {
    const pair = request.headers.find(([key]) => String(key).toLowerCase() === needle)
    return pair ? String(pair[1]) : undefined
  }
  if (request.headers && typeof request.headers === 'object') {
    for (const [key, value] of Object.entries(request.headers)) {
      if (key.toLowerCase() === needle) return String(value)
    }
  }
  return undefined
}

export function songResource(id = '1001', options = {}) {
  const previewUrl =
    options.previewUrl === undefined
      ? `${PREVIEW_ORIGIN}/preview/${id}.m4a`
      : options.previewUrl
  const albumId = options.albumId ?? '2001'
  const attributes = {
    name: options.title ?? 'Test Song',
    artistName: options.artistName ?? 'Test Artist',
    albumArtistName: options.albumArtistName ?? options.artistName ?? 'Test Artist',
    albumName: options.albumName ?? 'Test Album',
    durationInMillis: options.durationMs ?? 201_000,
    artwork: options.artwork === undefined ? { url: COVER_URL, width: 3000, height: 3000 } : options.artwork,
    previews: previewUrl ? [{ url: previewUrl }] : [],
    url: `https://music.apple.com/us/album/test-album/${albumId}?i=${id}`,
    releaseDate: options.releaseDate ?? '2024-01-02',
    isrc: `US-TST-24-${id}`,
    ...(options.attributes ?? {})
  }
  const artists =
    options.artists === undefined
      ? [{ id: '3001', type: 'artists', attributes: { name: options.artistName ?? 'Test Artist' } }]
      : options.artists
  return {
    id,
    type: 'songs',
    attributes,
    relationships: {
      artists: { data: artists },
      ...(options.relationships ?? {})
    }
  }
}

export function albumResource(id = '2001', options = {}) {
  const attributes = {
    name: options.name ?? 'Test Album',
    artistName: options.artistName ?? 'Test Artist',
    artwork: options.artwork === undefined ? { url: COVER_URL, width: 3000, height: 3000 } : options.artwork,
    trackCount: options.trackCount ?? 2,
    releaseDate: options.releaseDate ?? '2024-01-02',
    editorialNotes: {
      standard: options.description ?? '<b>Album</b> notes &amp; more',
      short: 'Album notes'
    },
    url: `https://music.apple.com/us/album/test-album/${id}`,
    ...(options.attributes ?? {})
  }
  const artists =
    options.artists === undefined
      ? [{ id: '3001', type: 'artists', attributes: { name: options.artistName ?? 'Test Artist' } }]
      : options.artists
  return {
    id,
    type: 'albums',
    attributes,
    relationships: {
      artists: { data: artists },
      ...(options.relationships ?? {})
    }
  }
}

export function playlistResource(id = 'pl.test123', options = {}) {
  const attributes = {
    name: options.name ?? 'Test Playlist',
    curatorName: options.curatorName ?? 'Test Curator',
    artwork: options.artwork === undefined ? { url: COVER_URL, width: 1080, height: 1080 } : options.artwork,
    trackCount: options.trackCount ?? 2,
    lastModifiedDate: options.lastModifiedDate ?? '2025-05-06T07:08:09Z',
    description: {
      short: options.shortDescription ?? 'A short playlist description',
      standard: options.description ?? '<i>Playlist</i> description'
    },
    editorialNotes: { short: 'Editorial note' },
    ...(options.attributes ?? {})
  }
  return {
    id,
    type: 'playlists',
    attributes,
    relationships: {
      tracks: {
        data: options.tracks ?? [songResource('1001'), songResource('1002')]
      },
      ...(options.relationships ?? {})
    }
  }
}

export function artistResource(id = '3001', options = {}) {
  const attributes = {
    name: options.name ?? 'Test Artist',
    artwork: options.artwork === undefined ? { url: COVER_URL, width: 2160, height: 2160 } : options.artwork,
    genreNames: options.genreNames ?? ['Pop', 'Music'],
    editorialNotes: { short: options.description ?? 'Artist bio' },
    ...(options.attributes ?? {})
  }
  return {
    id,
    type: 'artists',
    attributes,
    views: options.views ?? {}
  }
}

export function previewResponse(ctx, durationMs = 90_024) {
  const bytes = durationMs === null ? new TextEncoder().encode('not-an-mp4-container') : mp4Bytes(durationMs)
  const range = headerValue(ctx.request, 'range')
  if (ctx.method === 'HEAD') {
    return {
      status: 200,
      url: ctx.url.href,
      headers: [
        ['content-type', 'audio/x-m4p'],
        ['content-length', String(bytes.length)],
        ['accept-ranges', 'bytes']
      ],
      body: new Uint8Array(0)
    }
  }
  const rangeMatch = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
  if (rangeMatch) {
    const start = Number(rangeMatch[1])
    const end = Math.min(Number(rangeMatch[2]), bytes.length - 1)
    const slice = start <= end ? bytes.slice(start, end + 1) : new Uint8Array(0)
    return {
      status: start <= end ? 206 : 416,
      url: ctx.url.href,
      headers: [
        ['content-type', 'audio/x-m4p'],
        ['content-range', `bytes ${start}-${end}/${bytes.length}`],
        ['content-length', String(slice.length)],
        ['accept-ranges', 'bytes']
      ],
      body: slice
    }
  }
  return {
    status: 200,
    url: ctx.url.href,
    headers: [
      ['content-type', 'audio/x-m4p'],
      ['content-length', String(bytes.length)]
    ],
    body: bytes
  }
}

/**
 * Small deterministic Apple/iTunes router. Tests can override any pathname with a
 * handler returning a response (or undefined to fall through).
 */
export function createRouter(options = {}) {
  const state = {
    token: options.token ?? TOKEN_1,
    tokenMode: options.tokenMode ?? 'script',
    routes: options.routes ?? {},
    search: options.search ?? {},
    songs: options.songs ?? {},
    albums: options.albums ?? {},
    playlists: options.playlists ?? {},
    artists: options.artists ?? {},
    charts: options.charts ?? {},
    suggestions: options.suggestions ?? null,
    previewDurationMs: options.previewDurationMs === undefined ? 90_024 : options.previewDurationMs,
    previewRoutes: options.previewRoutes ?? {},
    itunesRoutes: options.itunesRoutes ?? {}
  }
  const currentToken = () => (typeof state.token === 'function' ? state.token() : state.token)

  function defaultSearch(types, url) {
    const custom = state.search[types]
    if (custom !== undefined) {
      return typeof custom === 'function' ? custom(url) : custom
    }
    if (types === 'songs') {
      return {
        data: [songResource('1001'), songResource('1002')],
        next: '/v1/catalog/us/search?offset=2&types=songs'
      }
    }
    if (types === 'albums') return { data: [albumResource('2001')] }
    if (types === 'artists') return { data: [artistResource('3001')] }
    if (types === 'playlists') return { data: [playlistResource('pl.test123')] }
    return { data: [] }
  }

  async function handle(ctx) {
    const { url, method, headers, request } = ctx
    const path = url.pathname
    const key = `${method} ${path}`
    const override = state.routes[key] ?? state.routes[path]
    if (override) {
      const result = await override(ctx)
      if (result !== undefined) return result
    }

    if (url.origin === APPLE_WEB && /^\/[a-z]{2}\/browse$/.test(path)) {
      if (state.tokenMode === 'none') return html(200, '<html><body>no token here</body></html>', url.href)
      if (state.tokenMode === 'page') {
        return html(200, `<html><script>window.token="${currentToken()}";</script></html>`, url.href)
      }
      return html(
        200,
        '<html><script src="/assets/index~test.js"></script></html>',
        url.href
      )
    }
    if (url.origin === APPLE_WEB && path === '/assets/index~test.js') {
      if (state.tokenMode === 'none') return response(200, '/* no token */', { 'content-type': 'application/javascript' }, url.href)
      return response(
        200,
        `window.__token="${currentToken()}";`,
        { 'content-type': 'application/javascript' },
        url.href
      )
    }

    if (url.origin === PREVIEW_ORIGIN) {
      const previewOverride = state.previewRoutes[key] ?? state.previewRoutes[path]
      if (previewOverride) {
        const result = await previewOverride(ctx)
        if (result !== undefined) return result
      }
      return previewResponse(ctx, state.previewDurationMs)
    }

    if (url.origin === ITUNES) {
      const itunesOverride = state.itunesRoutes[key] ?? state.itunesRoutes[path]
      if (itunesOverride) {
        const result = await itunesOverride(ctx)
        if (result !== undefined) return result
      }
      throw new MockNonsHostError('network', `unexpected iTunes request: ${url.pathname}`)
    }

    if (url.origin === APPLE_API) {
      const searchMatch = /^\/v1\/catalog\/([a-z]{2})\/search$/.exec(path)
      if (searchMatch) {
        const types = url.searchParams.get('types') ?? ''
        return json(200, { results: { [types]: defaultSearch(types, url) } }, {}, url.href)
      }
      if (path.endsWith('/search/suggestions')) {
        return json(
          200,
          state.suggestions ?? {
            results: {
              suggestions: [
                { displayTerm: 'alpha' },
                { searchTerm: 'beta' },
                { displayTerm: 'alpha' }
              ]
            }
          },
          {},
          url.href
        )
      }
      const chartsMatch = /^\/v1\/catalog\/([a-z]{2})\/charts$/.exec(path)
      if (chartsMatch) {
        const types = url.searchParams.get('types') ?? 'songs'
        if (state.charts[types] !== undefined) {
          const custom = state.charts[types]
          const chart = typeof custom === 'function' ? custom(url) : custom
          return json(200, { results: { [types]: [chart] } }, {}, url.href)
        }
        if (types === 'songs') {
          return json(
            200,
            {
              results: {
                songs: [
                  {
                    chart: 'most-played',
                    data: [songResource('1001'), songResource('1002')]
                  }
                ]
              }
            },
            {},
            url.href
          )
        }
        return json(
          200,
          {
            results: {
              playlists: [
                {
                  chart: 'most-played',
                  data: [playlistResource('pl.chart1'), playlistResource('pl.chart2')],
                  next: '/v1/catalog/us/charts?offset=2'
                }
              ]
            }
          },
          {},
          url.href
        )
      }
      const albumTracks = /^\/v1\/catalog\/([a-z]{2})\/albums\/(\d+)\/tracks$/.exec(path)
      if (albumTracks) {
        const custom = state.albums[`${albumTracks[2]}:tracks`]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [songResource('1001'), songResource('1002')] }, {}, url.href)
      }
      const playlistTracks = /^\/v1\/catalog\/([a-z]{2})\/playlists\/([^/]+)\/tracks$/.exec(path)
      if (playlistTracks) {
        const custom = state.playlists[`${playlistTracks[2]}:tracks`]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [songResource('1001'), songResource('1002')] }, {}, url.href)
      }
      const artistAlbums = /^\/v1\/catalog\/([a-z]{2})\/artists\/(\d+)\/albums$/.exec(path)
      if (artistAlbums) {
        const custom = state.artists[`${artistAlbums[2]}:albums`]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [albumResource('2001'), albumResource('2002')] }, {}, url.href)
      }
      const artistSongs = /^\/v1\/catalog\/([a-z]{2})\/artists\/(\d+)\/songs$/.exec(path)
      if (artistSongs) {
        const custom = state.artists[`${artistSongs[2]}:songs`]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [songResource('1001'), songResource('1002')] }, {}, url.href)
      }
      const songMatch = /^\/v1\/catalog\/([a-z]{2})\/songs\/(\d+)$/.exec(path)
      if (songMatch) {
        const custom = state.songs[songMatch[2]]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [songResource(songMatch[2])] }, {}, url.href)
      }
      const albumMatch = /^\/v1\/catalog\/([a-z]{2})\/albums\/(\d+)$/.exec(path)
      if (albumMatch) {
        const custom = state.albums[albumMatch[2]]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [albumResource(albumMatch[2])] }, {}, url.href)
      }
      const playlistMatch = /^\/v1\/catalog\/([a-z]{2})\/playlists\/([^/]+)$/.exec(path)
      if (playlistMatch) {
        const custom = state.playlists[playlistMatch[2]]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(200, { data: [playlistResource(playlistMatch[2])] }, {}, url.href)
      }
      const artistMatch = /^\/v1\/catalog\/([a-z]{2})\/artists\/(\d+)$/.exec(path)
      if (artistMatch) {
        const custom = state.artists[artistMatch[2]]
        if (custom !== undefined) return json(200, typeof custom === 'function' ? custom(url) : custom, {}, url.href)
        return json(
          200,
          {
            data: [
              artistResource(artistMatch[2], {
                views: { 'full-albums': { data: [albumResource('2001'), albumResource('2002')] } }
              })
            ]
          },
          {},
          url.href
        )
      }
    }
    throw new MockNonsHostError('network', `unexpected HTTP request: ${method} ${url.href}`)
  }

  return { state, handle }
}

export function createHarness(options = {}) {
  const state = options.state ?? new Map()
  const router = options.router ?? createRouter(options)
  const requests = []
  const host = createAdapterTestHost({
    permissions: { state: true, credentials: false },
    state,
    http: async (request) => {
      requests.push(request)
      const url = new URL(request.url)
      const headers = {}
      if (Array.isArray(request.headers)) {
        for (const [name, value] of request.headers) headers[String(name).toLowerCase()] = String(value)
      } else {
        for (const [name, value] of Object.entries(request.headers ?? {})) {
          headers[name.toLowerCase()] = String(value)
        }
      }
      return router.handle({
        request,
        url,
        method: String(request.method ?? 'GET').toUpperCase(),
        headers,
        token: typeof router.state.token === 'function' ? router.state.token() : router.state.token,
        state
      })
    }
  })
  const sandbox = loadAdapterInSandbox(adapterSource, { host })
  const defaultConfiguration = options.configuration ?? { storefront: 'us' }
  const envelope = (request, configuration = defaultConfiguration) => ({
    request,
    session: { source: 'applemusic', account: null, generation: 1 },
    adapterGeneration: 1,
    configuration
  })
  async function callRaw(method, request, configuration = defaultConfiguration) {
    const args = request === undefined ? 'null' : envelope(request, configuration)
    const result = await sandbox.api.call(method, args)
    // Host transport is JSON; normalize cross-realm VM objects before strict assertions.
    return result == null ? result : JSON.parse(JSON.stringify(result))
  }
  async function call(method, request, configuration = defaultConfiguration) {
    const result = await callRaw(method, request, configuration)
    if (result?.status !== 'ok') {
      const error = new Error(`${method} failed: ${JSON.stringify(result?.data ?? result)}`)
      error.envelope = result
      throw error
    }
    return result.data
  }
  return { sandbox, host, state, router, requests, call, callRaw, configuration: defaultConfiguration }
}
