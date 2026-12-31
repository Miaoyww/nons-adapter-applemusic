# Apple Music 适配器（NonsPlayer）

[![CI](https://github.com/Miaoyww/nons-adapter-applemusic/actions/workflows/ci.yml/badge.svg)](https://github.com/Miaoyww/nons-adapter-applemusic/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Miaoyww/nons-adapter-applemusic)](https://github.com/Miaoyww/nons-adapter-applemusic/releases/latest)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](License)

面向 NonsPlayer 的 **Apple Music 公开目录 + 公开试听预览** 适配器，ID 为 `applemusic`。源码使用 TypeScript 编写，由 `@nonsplayer/music-adapter-sdk` 构建为 QuickJS 单文件 `adapter.js`，不启动原生 helper，不访问文件系统或本地进程，不依赖 Node 运行时内置模块。

> [!IMPORTANT]
> **完整 ALAC / 无损 / Hi-Res 播放不在本适配器能力内。** 宿主 QuickJS 适配器无法进行 Apple Music 的 DRM 解密，也不能启动 amdl、Android daemon 或本地 sidecar。本适配器只返回 Apple 公开的 **30–90 秒 AAC 试听预览**，并如实标记 `extent: { kind: "preview", startMs: 0, endMs }`；绝不把预览标成 `full` 或 `lossless`。

## 功能

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| `search` | 已实现 | 歌曲、专辑、艺人、歌单搜索；分页游标绑定关键词、类型、商店地区与页大小 |
| `browse` | 已实现 | 曲目读取、专辑/歌单/艺人详情、专辑/歌单曲目、艺人专辑/曲目、曲目信息、搜索建议 |
| `recommendations` | 已实现（公开内容） | 曲风分类、公开榜单/编辑歌单、公开热门歌曲。`section=square` 的分类使用 Apple 公开歌单搜索；**不是个性化推荐** |
| `resolve-playback` | 已实现（仅预览） | HEAD + Range GET 探测公开预览可用性并解析 MP4 `mvhd` 时长；返回 `actualQuality: "higher"` + `extent.kind: "preview"` |
| `lyrics` | 未声明 | 匿名公开歌词接口实测不可用（见下文）；曲目附带 `lyricIdentifiers: [{ kind: "song-id", id }]`，可供宿主 AMLL 服务独立匹配 |
| 账号 / 个人曲库 / 收藏 / 写入 | 未声明 | 不保存 `media-user-token` 或任何 Cookie；仅使用公开目录，无登录流程 |
| 完整无损 / Hi-Res 播放 | 不支持 | 需要原生 DRM 解密；严格请求 `exhigh`/`lossless`/`hires` 且禁止降级时返回 `unsupported` |

### 推荐与浏览边界

- `categories`：内置 14 个常用曲风分类（流行、摇滚、嘻哈/说唱、电子、舞曲、R&B/灵魂、爵士、古典、另类、乡村、K-Pop、J-Pop、原声、拉丁）。
- `recommendedPlaylists`：`section=recommended` 或 `category=全部` 使用 Apple Music 公开 `charts`；`section=square` 且选择了具体曲风时，用该曲风的 Apple Music 歌单搜索作为公开分类结果。`order` 参数当前不影响排序。
- `recommendedTracks`：公开 `most-played` 歌曲榜（最多 100 首）；`kind` 不产生个性化差异。
- `radar`：返回公开榜单中的第一张歌单，**不是**私人雷达。由于未声明 `account`，宿主不会把它当作已登录用户的私人雷达使用。

## 安装

1. 从 [Releases](https://github.com/Miaoyww/nons-adapter-applemusic/releases/latest) 下载 `applemusic-1.0.0.zip`（或更新版本的 ZIP）。
2. 在 NonsPlayer 的适配器/插件导入入口选择该 ZIP；ZIP 根目录包含 `manifest.json`、`adapter.js`、`License`，根目录无嵌套子目录。
3. 启用「Apple Music」适配器。无需账号即可搜索、浏览和播放公开预览。

### 设置

适配器提供一个非敏感设置 `storefront`（商店地区），通过 `configuration` 传入并立即生效：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `us`、`cn`、`jp`、`gb`、`hk`、`tw`、`sg`、`kr`、`au`、`ca`、`fr`、`de` | `us` | 用于 amp-api 目录路径、Token 页面路径与 iTunes 回退的 `country` 参数 |

改地区后需要重新搜索；旧结果中的实体 ID 仍按当前地区解析，未命中时会尝试美国区回退。清单中的 `shareLinkTemplates` 是静态的 `/us/` Apple Music 链接；Apple 可能按访问者地区重定向。设置不使用账号、密码或令牌。

## 实现说明

### 目录与标识

- 所有实体引用使用 `source: "applemusic"`；歌曲/专辑/艺人 ID 为 Apple 数字 ID 字符串，歌单 ID 为 `pl.…`；不透明字符串直接使用原始平台 ID（不为分享链接加前缀）。
- `read-track`、`detail`、`tracks` 等同时兼容带地区前缀的引用（例如 `us:1001`、`jp:2001`、`cn:pl.xxx`）。带前缀的实体在返回时保留请求引用的 ID 以满足宿主身份校验；`lyricIdentifiers` 始终写原始数字 `song-id`。
- 封面由 Apple artwork URL 生成五档（`original`、`small` 128、`normal` 256、`large` 512、`exlarge` 1024），不使用凭据；缺失封面返回全空字符串对象。iTunes 回退封面由 `artworkUrl100` 生成同样的档位。
- 曲目 `lyricIdentifiers` 固定为 `[{ kind: "song-id", id: "<原始数字歌曲 ID>" }]`；这是宿主 AMLL 支持的 `applemusic` 平台命名空间，不代表适配器声明了 `lyrics` 能力。
- 分享链接模板：
  - `https://music.apple.com/us/song/{id}`
  - `https://music.apple.com/us/album/{id}`
  - `https://music.apple.com/us/artist/{id}`
  - `https://music.apple.com/us/playlist/{id}`

### Developer Token 获取、缓存与刷新

1. 请求 `https://music.apple.com/{storefront}/browse`（跟随重定向）。实测从当前网络访问 `/us/browse` 会被地理重定向到 `/cn/new`，但页面仍提供 Apple 的公开 Web 播放器脚本，后续目录请求仍使用配置的商店地区。
2. 在页面内联脚本中查找 `eyJ...` 形式的 JWT；若没有，则扫描同源 `/assets/index[~-]*.js` 及页面 `<script src>`（最多 12 个同源脚本）查找有效 Token。
3. 用纯 JS base64url 解码 JWT payload，校验 `exp` 至少在 5 分钟后过期，选取有效期最长的有效候选；不记录、不返回 Token。
4. 将 `{ token, expiresAtMs }` 以 JSON 存入宿主非凭据 state 键 `developer-token`；后续调用优先复用内存/state 中的有效 Token。下一次进程或沙箱实例会从 state 恢复缓存。
5. 目录请求返回 401/403 时，强制重新扫描页面/脚本（排除被拒绝的 Token），更新 state 后仅重试一次；再次失败映射为稳定错误（401 → `sourceUnavailable`，403 → `regionRestricted`），不会无限刷新。

### iTunes Search / Lookup 回退

当 amp-api Token 获取失败、网络错误、429/5xx 或 403 地区限制导致主路径不可用时，对以下操作尝试 Apple 的 iTunes Search/Lookup 公共接口（`https://itunes.apple.com`，不携带 Token）：

- 搜索：歌曲、专辑、艺人（使用 `limit=200` 后本地切片分页；歌单不支持回退）。
- `read-track` 与 `resolve-playback`：按 trackId lookup。
- 专辑详情/曲目：lookup collection + 曲目列表。
- 艺人详情/艺人专辑：lookup 艺人及专辑。

回退数据会标记 `storefront` 并按相同的 `source: applemusic` 规则映射。iTunes Search 不支持歌单、艺人曲目和公开榜单，这些操作仍会返回主路径的稳定错误码。回退是增强鲁棒性的设计，不改变公开目录/预览的边界。

### 预览播放与时长

`resolve-playback` 流程：

1. 校验曲目引用与 ID；若 `preferredQuality` 为 `exhigh`/`lossless`/`hires`（或未知值）且 `allowDowngrade=false`，直接返回 `unsupported`，不降级、不发预览请求。
2. 读取曲目详情并取 `attributes.previews[0].url`；没有公开预览返回 `sourceUnavailable`。
3. 对预览 URL 先发 `HEAD`（404/410 立即失败；405/501/其他非致命状态继续），再发 `Range: bytes=0-262143` 的 `GET`；如服务器忽略 Range 或返回 416，则退化为有界普通 GET。若注释 `moov` 在文件尾部且 `Content-Range` 给出总长度，会再读取尾部 256 KiB 以解析 `mvhd`。
4. 从 MP4 `moov/mvhd`（version 0/1）解析 duration/timescale，得到真实预览时长。`endMs = clamp(floor(durationMs) - 1000, 100, 90000)`；1 秒安全余量避免声明超过音频长度，90 秒上限防止异常容器值。实测公开预览时长为 90024 ms，返回 `endMs: 89024`。
5. **若容器无法解析或时长不可得，保守返回 `endMs: 30000`**。Apple 公开试听历史上至少为 30 秒；README 明确这一回退策略，不宣称精确时长。
6. 返回 `metadata.actualQuality = "higher"`（AAC 预览，对应宿主“较高”档位）、`extent = { kind: "preview", startMs: 0, endMs }`、`expiresAtMs: null`、`headers: []`。预览 CDN 请求不携带 Token/Cookie。宿主会把资源有效期限制在 30 分钟内。

宿主契约核对：`Nons/packages/music-adapter-sdk/src/resource.rs` 中 `PlaybackExtent::Preview { start_ms, end_ms }` 为非负整数；`ResourceMetadata::require_full` 只拒绝任何非 `Full` 的 extent，不把预览当作完整播放；宿主播放层据 `is_preview` 上报试听事件。宿主当前没有对 `endMs` 与曲目总时长做额外上界校验，因此本适配器主动做保守截断与安全余量。

### 质量请求对照

| 首选 `preferredQuality` | `allowDowngrade=false` | `allowDowngrade=true` |
| --- | --- | --- |
| `standard` / `higher` | 返回 AAC 预览，`actualQuality: "higher"` | 返回 AAC 预览，`actualQuality: "higher"` |
| `exhigh` / `lossless` / `hires` / 未知 | `unsupported`（不降级） | 返回 AAC 预览，`actualQuality: "higher"`，`extent.kind: "preview"` |

宿主默认 `allowDowngrade` 为 true（除非用户显式关闭），因此默认设置（`exhigh`）下普通播放会得到试听预览并在界面标记为试听；用户关闭降级时严格质量请求会失败，这是如实行为。

### 歌词边界

2026-12-31 匿名实测（仅公开 developer token，无 `media-user-token`）：

```text
GET /v1/catalog/us/songs/1833328840/lyrics            -> 404 No related resources
GET /v1/catalog/us/songs/1833328840/syllable-lyrics   -> 404 No related resources
GET /v1/catalog/us/songs/6814997425/lyrics            -> 404 No related resources
GET /v1/catalog/us/songs/1833328840?include=lyrics    -> 200，但 relationships 无 lyrics
```

公开目录查询不返回官方歌词；参考实现也只在登录后通过 `media-user-token` 请求歌词资源。为了不引入 Cookie 凭据存储与账号流程，本适配器**不声明 `lyrics` 能力**，`music.get-lyrics` 返回 `unsupported`。曲目仍携带 `lyricIdentifiers: song-id`，宿主歌词流水线可独立使用 AMLL（其 `applemusic` 平台消费 `song-id`）或其他来源。若未来需要官方歌词，应另行实现受控账号连接与凭据存储，而不是把 Cookie 放入设置。

## 测试与验证

### 离线测试

```powershell
npm ci --ignore-scripts
npm test
npm run validate
```

`npm test` 先执行 `nons-adapter build`（包含 TypeScript 检查、Manifest 校验、打包与 ZIP），再用 `node --test tests/*.test.mjs` 在 Node 的 `vm.Context` 中通过 `loadAdapterInSandbox` 运行 **打包后的 `dist/adapter.js`**。沙箱屏蔽 `Buffer`、`process`、`require`、`fs`，并断言全局不可见；所有 HTTP 均为离线 mock。

覆盖内容：

- Manifest/descriptor 一致性与设置结构；打包 ZIP 根目录。
- Developer Token 从页面/脚本/内联页抽取、JWT 有效期校验、state 缓存、跨沙箱复用、过期刷新、401 刷新后仅重试一次、持续认证失败。
- 歌曲/专辑/艺人/歌单搜索与字段映射、封面四档、`song-id` 歌词标识、搜索游标与查询/类型/地区/页大小绑定。
- `read-track`（普通与 `storefront:` 前缀 ID）、404/无效 ID/错误 kind。
- 专辑/歌单/艺人详情、专辑/歌单/艺人曲目、艺人专辑、曲目信息、分页、错误游标。
- 分类、公开榜单推荐、分类歌单搜索、搜索建议、`radar`。
- `resolve-playback` 预览 HEAD/GET、Range 头、MP4 `mvhd` 时长（90024 → 89024）、30 秒保守回退、HEAD 405 继续 GET、HEAD/GET 失败、无预览、严格质量拒绝与允许降级。
- 429 `Retry-After`、400、畸形 JSON、不支持操作、无效分页/实体、空查询。
- iTunes Search/Lookup 回退：搜索分页、曲目读取/预览解析、专辑/艺人、amp-api 500 回退、歌单回退拒绝。

测试结果（2026-12-31）：`19 tests, 19 pass, 0 fail`；`npm run validate` 通过；ZIP 含 `manifest.json`、`adapter.js`、`License`。

### 真实网络 Smoke（匿名）

```powershell
npm run check:live
```

脚本通过 SDK 的沙箱 Harness 运行 `dist/adapter.js`，将 `nonsHost.httpRequest` 接到真实 `fetch`，不打印 Token、Cookie 或预览 URL。2026-12-31 在本机网络（`APPLE_STOREFRONT=us`，关键词 `Taylor Swift`）实测结果：

```text
descriptor: Apple Music (applemusic), capabilities=search,browse,recommendations
search tracks: items=3, next=true
first track: Patient Zero / Taylor Swift; durationMs=225868; cover=present
search albums/artists/playlists: items=2 each, next=true
read-track: Patient Zero; album="The Life of a Showgirl: The Encore"
album detail: trackCount=16; description=present; album tracks: 5, next=true
playlist detail: Taylor Swift Essentials; trackCount=68; tracks: 5, next=true
artist detail: Taylor Swift; albumCount=10; albums: 3, next=true; tracks: 3, next=true
categories: 14
recommended playlists: 3, next=true; square(流行): 3, next=true
recommended tracks: 100; search suggestions: 3
lossless strict: status=error, code=unsupported
preview: actualQuality=higher; extent=preview 0-89024ms; headers=0; urlPresent=true
token cache: tokenPageFetches=1, secondSearchRequests=1, stateKeys=1
live smoke OK: requests=22, previewFetches=2
```

补充验证：

- 真实预览 URL `HEAD` 返回 200、`content-type: audio/x-m4p`、`accept-ranges: bytes`；Range GET 返回 206，MP4 `mvhd` 时长 90024 ms。
- 匿名 `/lyrics` 与 `/syllable-lyrics` 均返回 404（见上）。
- `itunes.apple.com/search` 与 `lookup` 的歌曲/专辑/艺人响应结构已单独连通性探测；适配器内的完整链路由离线测试覆盖。
- 未做真实播放器解码/ audible 验证（需要桌面 Nons 宿主与音频设备），也未做真实账号登录或完整无损播放验证（需要账号凭据与原生 DRM 解密能力）。

## 已知限制

- 仅公开目录与 30–90 秒试听预览；完整 ALAC/无损/Hi-Res、空间音频、受 DRM 保护的流不可用，且不会被伪装成可用。
- 不提供账号登录、个人曲库、收藏、歌单写入、私人 FM、歌词端点、MV、下载或播放上报。
- 匿名歌词接口当前不可用；若 Apple 改变接口或要求额外凭据，适配器不会绕过。
- 公开 developer token 来自 Apple 网页播放器脚本，属于非敏感目录访问令牌；如果 Apple 修改页面/脚本结构或收紧匿名访问，Token 获取可能暂时失败，此时仅有 iTunes 回退覆盖的操作仍可用。Token 不记录到日志，但会按契约缓存于适配器 state 键 `developer-token`；它不等同于用户账号凭据。
- 预览时长依赖 MP4 `mvhd` 可解析；HLS/其他容器或 `moov` 在 256 KiB 之外且无法读取尾部时回退 30 秒（保守值，可能小于实际时长）。
- 推荐和分类是公开榜单/搜索内容，不是个性化推荐；`order` 不影响结果。
- 分享链接固定使用 `/us/` 模板；非美国区目录内容可能被 Apple 重定向到本地商店。
- Apple Music 与 iTunes 接口、地区可用性及公开 Token 策略可能随时变化；错误只暴露稳定错误码，不包含上游原始文本。
- 仅实现 QuickJS 适配器，不提供 Android 完整播放运行时或原生 helper；本仓库不含 amdl 或 DRM 解密代码。

## 许可证与致谢

本仓库以 **GPL-3.0-only** 发布。原因是构建产物打包了 `@nonsplayer/music-adapter-sdk`（GPL-3.0-only）的运行时辅助函数。详见 [License](License) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

实现仅参考了公开协议与接口行为，没有复制 `ypm-plugin-apple-music-jdxb`（AGPL-3.0）或其他参考项目的代码、二进制与资源；全部逻辑与测试为独立编写。Apple Music、Apple、iTunes 是 Apple Inc. 的商标，本项目与 Apple 无关联。
