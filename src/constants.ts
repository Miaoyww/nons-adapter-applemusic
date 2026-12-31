import type { Capability, SourceDescriptor } from '@nonsplayer/music-adapter-sdk'

export const SOURCE = 'applemusic'
export const APPLE_WEB_ORIGIN = 'https://music.apple.com'
export const APPLE_API_ORIGIN = 'https://amp-api.music.apple.com'
export const ITUNES_ORIGIN = 'https://itunes.apple.com'
export const DEFAULT_STOREFRONT = 'us'
export const TOKEN_STATE_KEY = 'developer-token'
export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const STOREFRONTS = [
  'us',
  'cn',
  'jp',
  'gb',
  'hk',
  'tw',
  'sg',
  'kr',
  'au',
  'ca',
  'fr',
  'de'
] as const

export const QUALITY_RANK: Record<string, number> = {
  standard: 0,
  higher: 1,
  exhigh: 2,
  lossless: 3,
  hires: 4
}

/** Apple Music's public preview is AAC, not a guaranteed lossless stream. */
export const PREVIEW_ACTUAL_QUALITY = 'higher'
export const PREVIEW_ACTUAL_QUALITY_RANK = 1
export const PREVIEW_FALLBACK_END_MS = 30_000
export const PREVIEW_MAX_END_MS = 90_000
export const PREVIEW_RANGE_BYTES = 256 * 1024
export const PREVIEW_SAFETY_MARGIN_MS = 1_000

export interface StorefrontCategory {
  name: string
  group: string
  term: string
}

export const CATEGORIES: StorefrontCategory[] = [
  { name: '流行', group: '曲风', term: 'Pop' },
  { name: '摇滚', group: '曲风', term: 'Rock' },
  { name: '嘻哈/说唱', group: '曲风', term: 'Hip-Hop' },
  { name: '电子', group: '曲风', term: 'Electronic' },
  { name: '舞曲', group: '曲风', term: 'Dance' },
  { name: 'R&B/灵魂', group: '曲风', term: 'R&B' },
  { name: '爵士', group: '曲风', term: 'Jazz' },
  { name: '古典', group: '曲风', term: 'Classical' },
  { name: '另类', group: '曲风', term: 'Alternative' },
  { name: '乡村', group: '曲风', term: 'Country' },
  { name: 'K-Pop', group: '曲风', term: 'K-Pop' },
  { name: 'J-Pop', group: '曲风', term: 'J-Pop' },
  { name: '原声', group: '曲风', term: 'Soundtrack' },
  { name: '拉丁', group: '曲风', term: 'Latin' }
]

export function categoryTerm(category: string): string {
  const match = CATEGORIES.find((item) => item.name === category)
  return match ? match.term : category
}

export function resolveStorefront(configuration: Record<string, unknown> | undefined): string {
  const raw = typeof configuration?.storefront === 'string' ? configuration.storefront.toLowerCase() : ''
  return /^[a-z]{2}$/.test(raw) ? raw : DEFAULT_STOREFRONT
}

const CAPABILITIES: Capability[] = ['search', 'browse', 'recommendations']

export const DESCRIPTOR: SourceDescriptor = {
  source: SOURCE,
  displayName: 'Apple Music',
  description:
    'Apple Music 公开目录适配器：浏览与搜索歌曲、专辑、艺人和歌单，并播放 30–90 秒公开试听预览。完整 ALAC/Hi-Res 播放需要原生解密，不在本适配器能力内。',
  platforms: [SOURCE],
  contractVersion: 3,
  capabilities: CAPABILITIES,
  shareLinkTemplates: {
    track: 'https://music.apple.com/us/song/{id}',
    playlist: 'https://music.apple.com/us/playlist/{id}',
    album: 'https://music.apple.com/us/album/{id}',
    artist: 'https://music.apple.com/us/artist/{id}'
  }
}
