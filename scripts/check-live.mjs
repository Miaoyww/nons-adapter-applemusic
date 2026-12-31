#!/usr/bin/env node
/**
 * Anonymous live smoke test. It runs the built dist/adapter.js through the SDK's
 * sandbox harness and connects the harness's HTTP bridge to real fetch calls.
 * No credentials, tokens or preview URLs are printed.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createAdapterTestHost, loadAdapterInSandbox } from '@nonsplayer/music-adapter-sdk/testing'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = await readFile(resolve(root, 'dist/adapter.js'), 'utf8')
const storefront = process.env.APPLE_STOREFRONT || 'us'
const keyword = process.env.APPLE_KEYWORD || 'Taylor Swift'
let requestCount = 0
let tokenPageFetches = 0
let previewFetches = 0

async function liveHttp(request) {
  requestCount += 1
  const url = new URL(request.url)
  if (url.origin === 'https://music.apple.com' && /\/browse$/.test(url.pathname)) tokenPageFetches += 1
  if (url.origin === 'https://audio-ssl.itunes.apple.com') previewFetches += 1
  const headers = Object.fromEntries(request.headers ?? [])
  const response = await fetch(request.url, {
    method: request.method ?? 'GET',
    headers,
    body: request.body,
    redirect: request.followRedirects === false ? 'manual' : 'follow',
    signal: AbortSignal.timeout(Number(request.timeoutMs) || 20_000)
  })
  let bytes = new Uint8Array(await response.arrayBuffer())
  if (request.maxBytes && bytes.byteLength > request.maxBytes) {
    if (request.truncate) bytes = bytes.slice(0, request.maxBytes)
    else throw new Error(`response exceeds ${request.maxBytes} bytes`)
  }
  return {
    status: response.status,
    url: response.url,
    headers: [...response.headers.entries()],
    body: bytes
  }
}

const host = createAdapterTestHost({
  permissions: { state: true, credentials: false },
  http: liveHttp
})
const sandbox = loadAdapterInSandbox(script, { host })
const configuration = { storefront }
const envelope = (request) => ({ request, session: { source: 'applemusic', account: null, generation: 1 }, adapterGeneration: 1, configuration })
const call = async (method, request = null) => {
  const result = await sandbox.api.call(method, request === null ? 'null' : envelope(request))
  if (result?.status !== 'ok') throw new Error(`${method} failed: ${JSON.stringify(result?.data ?? result)}`)
  return result.data
}

try {
  const descriptor = await call('music.descriptor')
  console.log(`descriptor: ${descriptor.displayName} (${descriptor.source}), capabilities=${descriptor.capabilities.join(',')}`)
  const songs = await call('music.business', { operation: 'search', keyword, kind: 'track', page: { cursor: null, limit: 3 } })
  console.log(`search tracks: ${songs.type}, items=${songs.data.items.length}, next=${songs.data.nextCursor !== null}`)
  if (!songs.data.items.length) throw new Error('no songs returned')
  const first = songs.data.items[0]
  console.log(`first track: ${first.title} / ${first.artist}; durationMs=${first.durationMs}; cover=${first.cover.small ? 'present' : 'missing'}; lyricIds=${JSON.stringify(first.lyricIdentifiers)}`)

  const searched = { album: null, artist: null, playlist: null }
  for (const kind of ['album', 'artist', 'playlist']) {
    const result = await call('music.business', { operation: 'search', keyword, kind, page: { cursor: null, limit: 2 } })
    searched[kind] = result.data.items
    console.log(`search ${kind}s: items=${result.data.items.length}, next=${result.data.nextCursor !== null}`)
  }

  const read = await call('music.read-track', first.reference)
  console.log(`read-track: ${read.title}; album="${read.album}"; albumRef=${read.albumReference?.id ?? 'null'}; artists=${read.artists.length}`)

  const detail = await call('music.business', { operation: 'detail', entity: first.albumReference ?? { source: 'applemusic', kind: 'album', id: '6814997249' } })
  console.log(`album detail: ${detail.data.item.name}; trackCount=${detail.data.item.trackCount}; description=${detail.data.description ? 'present' : 'none'}`)
  const albumTracks = await call('music.business', { operation: 'tracks', entity: detail.data.item.reference, page: { cursor: null, limit: 5 } })
  console.log(`album tracks: items=${albumTracks.data.items.length}, next=${albumTracks.data.nextCursor !== null}`)

  if (searched.playlist?.length) {
    const playlistDetail = await call('music.business', { operation: 'detail', entity: searched.playlist[0].reference })
    console.log(`playlist detail: ${playlistDetail.data.item.name}; trackCount=${playlistDetail.data.item.trackCount}`)
    const playlistTracks = await call('music.business', { operation: 'tracks', entity: searched.playlist[0].reference, page: { cursor: null, limit: 5 } })
    console.log(`playlist tracks: items=${playlistTracks.data.items.length}, next=${playlistTracks.data.nextCursor !== null}`)
  }
  if (searched.artist?.length) {
    const artistDetail = await call('music.business', { operation: 'detail', entity: searched.artist[0].reference })
    console.log(`artist detail: ${artistDetail.data.item.name}; albumCount=${artistDetail.data.albumCount ?? 'unknown'}`)
    const artistAlbums = await call('music.business', { operation: 'artistAlbums', artist: searched.artist[0].reference, page: { cursor: null, limit: 3 } })
    console.log(`artist albums: items=${artistAlbums.data.items.length}, next=${artistAlbums.data.nextCursor !== null}`)
    const artistTracks = await call('music.business', { operation: 'artistTracks', artist: searched.artist[0].reference, page: { cursor: null, limit: 3 } })
    console.log(`artist tracks: items=${artistTracks.data.items.length}, next=${artistTracks.data.nextCursor !== null}`)
  }

  const categories = await call('music.business', { operation: 'categories' })
  console.log(`categories: ${categories.data.length} (${categories.data.slice(0, 3).map((c) => c.name).join(', ')})`)
  const recommended = await call('music.business', { operation: 'recommendedPlaylists', section: 'recommended', category: '全部', order: 'hot', page: { cursor: null, limit: 3 } })
  console.log(`recommended playlists: items=${recommended.data.items.length}, next=${recommended.data.nextCursor !== null}`)
  const square = await call('music.business', { operation: 'recommendedPlaylists', section: 'square', category: '流行', order: 'hot', page: { cursor: null, limit: 3 } })
  console.log(`square playlists (流行): items=${square.data.items.length}, next=${square.data.nextCursor !== null}`)
  const charts = await call('music.business', { operation: 'recommendedTracks', kind: 'daily' })
  console.log(`recommended tracks: items=${charts.data.items.length}`)
  const suggestions = await call('music.business', { operation: 'suggestions', keyword })
  console.log(`search suggestions: items=${suggestions.data.length}`)

  const blocked = await sandbox.api.call('music.resolve-playback', envelope({ track: first.reference, preferredQuality: 'lossless', allowDowngrade: false }))
  console.log(`lossless strict: status=${blocked.status}, code=${blocked.data?.code}`)

  const preview = await call('music.resolve-playback', { track: first.reference, preferredQuality: 'higher', allowDowngrade: false })
  console.log(`preview: actualQuality=${preview.metadata.actualQuality}; extent=${preview.metadata.extent.kind} ${preview.metadata.extent.startMs}-${preview.metadata.extent.endMs}ms; headers=${preview.headers.length}; urlPresent=${Boolean(preview.url)}`)
  if (preview.metadata.extent.kind !== 'preview') throw new Error('preview was not marked as preview')

  const before = host.httpCalls.length
  await call('music.business', { operation: 'search', keyword: 'Jay Chou', kind: 'track', page: { cursor: null, limit: 1 } })
  console.log(`token cache: tokenPageFetches=${tokenPageFetches}, secondSearchRequests=${host.httpCalls.length - before}, stateKeys=${host.state.size}`)
  if (tokenPageFetches > 1) throw new Error('token page was fetched more than once during cached reuse')
  console.log(`live smoke OK: requests=${requestCount}, previewFetches=${previewFetches}`)
} catch (error) {
  console.error(`live smoke FAILED: ${error?.message ?? error}`)
  process.exitCode = 1
} finally {
  await sandbox.api.shutdown()
  sandbox.dispose()
}
