# iOS 插件

适用于 [zhuguibiao/MusicFree-ios](https://github.com/zhuguibiao/MusicFree-ios)。

## 安装

在 App 的“插件管理 → + → 从网络安装插件”中输入 [iOS 订阅地址](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/plugins.json)，或单独安装 [Bilibili](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/bilibili.js)、[YouTube](https://raw.githubusercontent.com/hongxiang-zhao/MusicFreePlugins/master/ios/youtube.js)。

安装后核对 `bilibili` 为 `0.3.4-ios.1`、`Youtube` 为 `0.1.2-ios.1`。这两份文件的更新来源均在本目录，不会自动切换为安卓插件。

也可下载 JS 文件本地导入。作者原来的“b站-ios”与本包的 `bilibili` 是不同平台；该平台已有歌单不会自动改名，可重新搜索或导入公开收藏夹。

## 适配内容

- Bilibili 优先 HTML5 MP4，保留网页/CID 和 WBI 备用解析，拒绝错误分 P、FLV/WebM 及需要拼接的多段源。HTML5 MP4 可能同时含视频，因此流量可能大于纯音频。
- YouTube 在音质排序前筛选 AAC/MP4，并根据 HLS 关联的 CODECS 选择 AAC 音轨，避免返回无声视频子播放列表。
- 必要的 User-Agent、Referer 和完整签名 URL 保留，不改媒体文件后缀，不引入转码服务器。
- 专用文件不依赖目标 App 错误标记为 Android 的插件环境变量。

模拟测试通过不等于 iOS 真机完整播放验证。YouTube 的部分视频或会话仍可能要求插件未实现的网页签名、PO Token 或登录。出错时请保留插件版本、视频链接和 App 导出的日志。

按仓库根目录 [GPL v3 许可](../LICENSE) 发布；原插件作者为猫头猫。
