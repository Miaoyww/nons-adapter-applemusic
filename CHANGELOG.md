# Changelog

## 1.0.0 — 2026-12-31

首个公开版本。

- 新增 `applemusic` 公开目录适配器（TypeScript + `@nonsplayer/music-adapter-sdk` QuickJS）。
- 支持歌曲、专辑、艺人、歌单搜索，以及分页游标（绑定查询、类型、页大小、商店地区和分类参数）。
- 支持曲目读取、专辑/歌单/艺人详情、专辑/歌单曲目、艺人专辑/曲目、曲目信息与搜索建议。
- 支持公开榜单推荐：`categories`、`recommendedPlaylists`、`recommendedTracks` 与 `radar`（均为公开榜单/编辑内容，不是个性化推荐）。
- 支持公开试听预览：`resolve-playback` 返回 `extent: { kind: 'preview', startMs: 0, endMs }`，通过公开 MP4 `mvhd` 解析时长并保守截断；无法解析时回退 30 秒；绝不标记为 `full` 或 `lossless`。
- 支持从 `music.apple.com/{storefront}/browse` 页面/脚本抽取公开 developer token，按 JWT 有效期缓存到 state；401/403 时刷新并重试一次。
- 增加 iTunes Search/Lookup 回退（搜索、曲目读取/播放解析、专辑详情/曲目、艺人详情/专辑），在 Token 获取失败、上游 5xx/网络错误等情况下增强鲁棒性。
- 增加 `storefront` 设置（默认 `us`，支持 `cn`/`jp` 等地区）。
- 元数据映射：`source: applemusic`，不透明实体 ID，四档封面，`lyricIdentifiers: [{ kind: 'song-id', id }]`，Apple Music 分享链接模板。
- 19 项离线契约测试全部通过，使用 `loadAdapterInSandbox` 运行打包产物并屏蔽 Node 全局。
- 真实匿名 smoke 验证通过：公开 Token、搜索、详情、曲目、榜单/分类、搜索建议与 90 秒预览取址。
- 明确不提供：账号登录、个人曲库、收藏、歌单写入、歌词能力（匿名歌词接口 404）和完整 ALAC/Hi-Res 播放（需要原生 DRM 解密）。
