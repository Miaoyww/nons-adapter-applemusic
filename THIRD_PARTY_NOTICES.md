# Third-Party Notices

本仓库的原创适配器代码以 **GPL-3.0-only** 发布，见 [License](License)。选择 GPL-3.0-only 是因为构建产物 `dist/adapter.js` 会打包来自官方 SDK 的 GPL-3.0-only 运行时代码。该许可证与 NonsPlayer 插件/适配器目录兼容。

## 打包进 `adapter.js` 的第三方代码

| 组件 | 版本 | 许可证 | 说明 |
| --- | --- | --- | --- |
| `@nonsplayer/music-adapter-sdk` | 1.0.0 | GPL-3.0-only | 打包了 `defineMusicAdapter`、`AdapterError`、`normalizeErrorCode`、请求封套/响应封套辅助函数。源码：<https://github.com/NonsPlayer/Nons>（`packages/music-adapter-js-sdk`）。 |

SDK 的完整许可证文本为 GNU General Public License version 3（见 [License](License)），版权归 NonsPlayer 项目贡献者所有。本仓库未修改 SDK；运行时代码由 `nons-adapter build` 打包。

## 仅用于构建/测试、未打包进适配器的依赖

以下依赖来自锁文件，仅用于 TypeScript 检查、Vite 打包、Manifest 校验与测试，不随 `adapter.js` 或 Release ZIP 分发：

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| `vite` | 8.4.6 | MIT |
| `rolldown` | 1.6.0 | MIT |
| `typescript` | 6.0.3 | Apache-2.0 |
| `ajv` | 8.21.0 | MIT |
| `fflate` | 0.8.4 | MIT |
| `semver` | 7.8.6 | ISC |

各依赖的完整许可证文本随 npm 包分发，可在 `node_modules/<package>/` 中查阅。

## 协议研究参考（未复制代码或资源）

实现前仅阅读了以下项目的公开协议与接口边界，用于确认 Apple Music 公开目录的请求路径、公开 developer token 获取方式与已知能力限制；**没有复制其源代码、二进制、图标、翻译、测试或文档内容，也没有引入其原生 helper/amdl/Android sidecar**：

- `ypm-plugin-apple-music-jdxb`（AGPL-3.0，仅供协议研究）
- `apple-music-api` / `apple-music-downloader`（Android/Go 服务端参考，仅供接口边界研究）
- `music-lib` 的 Apple 实现与 `musicdl` 的 Apple 模块（仅供公开目录/回退思路研究）

适配器的 HTTP 请求、JWT 解析、Token 缓存/刷新、类型映射、MP4 `mvhd` 时长探测、分页游标、iTunes Search/Lookup 回退与全部测试均为独立实现。

## 商标声明

Apple Music、Apple、iTunes 及相关标识是 Apple Inc. 的商标。本项目是第三方非官方适配器，与 Apple Inc. 无关联、未获其认可或赞助。所有 Apple Music 内容、试听片段和封面的权利归其权利人所有。
