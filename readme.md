# MusicFree 插件：个人维护版

本仓库维护 Bilibili、YouTube 的安卓修复版与 iOS 适配版。原插件作者及许可保留，基于当前已验证的本地版本发布。

## 安装地址

在 MusicFree 的“插件管理 → + → 从网络安装插件”中粘贴对应地址。

- 安卓完整订阅（保留原有插件清单）：[plugins.json](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/plugins.json)
- iOS 订阅（Bilibili、YouTube）：[ios/plugins.json](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/plugins.json)

| 系统 | 插件 | 版本 | 单独安装 |
| --- | --- | --- | --- |
| 安卓 | bilibili | 0.3.8-android.1 | [index.js](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/dist/bilibili/index.js) |
| 安卓 | Youtube | 0.1.2-android.1 | [index.js](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/dist/youtube/index.js) |
| iOS | bilibili | 0.3.4-ios.1 | [bilibili.js](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/bilibili.js) |
| iOS | Youtube | 0.1.2-ios.1 | [youtube.js](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/youtube.js) |

此前通过本地文件安装的版本没有在线更新地址，请用以上对应链接重新安装一次。此后这四份插件的更新地址均指向本仓库及各自系统版本。平台名仍为 `bilibili` / `Youtube`，保留歌单归属。

## 安卓 Bilibili 搜索

单曲使用 B 站网页综合搜索，按返回顺序展示普通视频。专辑保留视频分类搜索，歌手保留 UP 主搜索。登录后仍可能与浏览器的结果略有差异。

默认可用游客搜索。如需登录，在「插件管理 → bilibili → 变量」中仅填写自己账号的 `SESSDATA` 值，保存后在单曲中搜索 `登录检查` 确认状态。登录凭据仅用于搜索和登录检查，播放保持匿名。

`SESSDATA` 是敏感登录凭据。变量框会显示原文，请勿分享或截图。过期后需手动更新。清空并保存即可恢复游客模式，卸载插件前也请先清空。

## 修复内容

- Bilibili：网页元数据与 CID、多分 P 校验、播放接口备用、请求头及 CDN 选择；iOS 额外优先 HTML5 MP4/AAC。
- 安卓 Bilibili 在播放时单独请求音源，并检测主备线路对普通 GET 和 Range 请求的响应。在 MusicFree 1.0.0 中，可在 bilibili 的单曲搜索里输入 `播放诊断` 查看最近几次解析的状态。
- YouTube：更新播放客户端与匿名会话请求，优先纯音频，修复音质选择和搜索翻页；iOS 只选适合 AVPlayer 的 AAC/MP4 或可确认编码的 AAC HLS。
- 临时签名播放地址不持久缓存；保留错误阶段及服务器状态，方便排查。
- Android 与 iOS 清单分开，安装时选择设备对应的版本。iOS 适配说明见 [ios/README.md](ios/README.md)。

## 开发与验证

```sh
npm ci --ignore-scripts
npm run build
npm run test:playback
```

安卓 Bilibili/YouTube 源文件为 `plugins/bilibili/index.js`、`plugins/youtube/index.js`，构建产物在 `dist/`。这两个入口直接使用已验证的 JavaScript；其余插件仍保留 TypeScript。iOS 文件位于 `ios/`，不参与安卓编译。

生成器只刷新安卓清单中 Bilibili、YouTube 两项，保留其他订阅项；另行生成只有这两个插件的 iOS 清单，不执行插件代码。

回归检查使用模拟接口，覆盖播放请求、签名、音质、分页、格式兼容及错误处理。此前实测 Bilibili 可取得 HTML5 MP4 并下载媒体片段；YouTube 搜索、翻页与音频地址解析成功，但测试环境的媒体 CDN 连接超时。完整播放仍以设备实际表现为准；本版不包含 YouTube 网页 JS 签名/n 解密、PO Token 生成或账户登录。

## 上游说明

## MusicFree插件

使用方式请参考：[这里](https://mp.weixin.qq.com/s?__biz=MzkxOTM5MDI4MA==&mid=2247483875&idx=1&sn=aedf8bb909540634d927de7fd2b4b8b1&chksm=c1a390c4f6d419d233908bb781d418c6b9fd2ca82e9e93291e7c93b8ead3c50ca5ae39668212#rd)

---
本仓库的插件只是示例，来自于网络公开的接口，**并过滤掉所有VIP/收费/试听歌曲**。仅供学习参考使用，请不要用于任何商业用途，合理合法使用。

---

收到了告知函，因此本示例插件仓库不再提供国内音乐厂商的源。
https://mp.weixin.qq.com/s/NXww80a6YX4rbjwmepL48w
