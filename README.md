# GitHub 热榜雷达

自动拉取 GitHub 热门仓库，覆盖 **每日 / 每周 / 每季度 / 每年 / 总榜**，同一套界面可在网页、Windows 桌面端和 Android 端使用。

- 在线体验：<https://f-engtang.github.io/github-trend-hub/>
- 下载安装包：[GitHub Releases](https://github.com/f-engtang/github-trend-hub/releases/latest)（Windows 安装包 / Android APK）
- 当前版本：v1.2.4（每榜最多 100 条、深浅主题、应用内一键更新、全局逐层飞入动效、翻译开关）

| 深色 | 浅色 |
| --- | --- |
| ![深色主题](docs/screenshots/dark.png) | ![浅色主题](docs/screenshots/light.png) |
| ![设置面板](docs/screenshots/settings.png) | ![移动端](docs/screenshots/mobile.png) |

## 榜单口径

GitHub 官方 Trending 只提供 daily / weekly / monthly，没有季榜、年榜和总榜，因此采用混合口径并在界面上明确标注实际数据源：

| 榜单 | 口径 | 数据源优先级 |
| --- | --- | --- |
| 每日 | 当日真实涨星数 | GitStock → Lessx → GitHub 官方 Trending 页 → GitHub Search API |
| 每周 | 本周真实涨星数 | GitStock → Lessx → GitHub 官方 Trending 页 → GitHub Search API |
| 每季度 | 近 90 天新建项目按累计 Star 排序（近似区间增量） | GitHub Search API → OSS Radar |
| 每年 | 近 365 天新建项目按累计 Star 排序 | GitHub Search API → OSS Radar |
| 总榜 | 全站历史累计 Star | GitHub Search API → 精选仓库 Core API |

服务端每 10 分钟检查一次，榜单过期即自动拉取；缓存有效期分别为 2h / 4h / 12h / 24h / 24h。也可点击右上角刷新按钮强制更新。每个榜单最多收录 100 条：季/年/总榜直接取 GitHub Search 单页 100 条；日/周榜原始数据源通常只有 13~25 条，会自动补充 OSS Radar（24 小时涨星）或近 7 天新建项目补足，卡片上会标明各自口径。

### 国内网络适配
- 日/周榜优先走 GitStock 存档 API（国内可直连），其次才是 GitHub 官方页面。
- 季/年/总榜在 GitHub Search API 之后增加 `gh-proxy` 国内镜像作为自动降级源；主 API 失败时无需人工干预即可切换。
- 在线版由云端服务负责拉取数据，国内浏览器只需访问分享链接，不直连 GitHub。

### 中文翻译
- GitStock 数据源直接请求 `description_lang=zh`，日/周榜描述本身就是中文。
- 其余数据源的描述由 MyMemory 免费翻译接口处理，译文落盘缓存（桌面端在用户数据目录，APK 在 localStorage），不会重复翻译。
- 工具栏的「中文 / 原文」按钮可随时切换；翻译失败时自动保留英文原文。
- 设置 `GTH_TRANSLATE=0` 可关闭服务端翻译。

## 在线更新

- **应用版本更新**：`releases.json` 是版本清单，发布时同步生成静态清单 `docs/version.json`（与网页同域）；桌面端启动后以及每 6 小时检查版本清单，发现新版会弹窗提示并支持软件内一键下载、静默安装并重启（先退出应用、再由安装器延迟接管，不会出现「程序无法关闭」）；APK 通过「更新中心」下载后直接调起系统安装器（系统会要求确认安装一次）；网页端刷新即最新。桌面端可设置 `GTH_UPDATE_URL` 自定义检查地址。
- **下载地址主备**：清单同时给出主源（GitHub Release）与镜像（`gh-proxy.com`），桌面端主源失败自动切换镜像重试；安卓端优先镜像、镜像不可用可手动到 Releases 下载。
- **数据更新中心**：右上角时钟按钮打开更新中心，显示当前版本、最新版本的更新说明和下载入口，以及最近 30 次榜单拉取的时间线（本地 Node 服务运行时可用；纯静态部署下自动降级为空列表）。服务端每次刷新都会写入 `data/history.json`。
- **新数据提醒**：页面定时同步时若发现服务端产生新的拉取记录，顶部会弹出「每日已更新 · 新上榜 N 个」提示，点击可查看更新中心。
- **发布新版本**：更新 `package.json`、`android/app/build.gradle`（versionCode 递增）、`public/update-center.js` 的 `APP_VERSION` 与 `releases.json` 的版本号、更新说明和安装包文件名；重新构建 Windows 安装包与 APK，把两个安装包上传到 GitHub Releases（文件名与 `releases.json` 的 `platforms.*.file` 保持一致），再把 `public/` 下的前端文件同步到 `docs/` 并按 `releases.json` 重新生成 `docs/version.json`，推送到 `main` 即可（GitHub Pages 从 `docs/` 发布）。
- **下载文件注意事项**：安装包不要放进 `public/downloads/` 后执行 `npx cap sync android`，否则会被打包进 APK 造成体积暴涨。安装包统一放 GitHub Releases；本地构建产物放在 `releases-local/`。

## 功能更新记录

### v1.2.4
- **真正修复安卓端状态栏遮挡**：v1.2.3 给 WebView 控件本身设置 `padding` 的方案在 Android WebView 上不生效（内容区不跟随 padding 收缩）。现改由 Capacitor 内置的 SystemBars 处理安全区：边到边模式下插件会向页面注入 `--safe-area-inset-top/bottom/left/right`，顶栏、弹窗、提示条与更新横幅按这些变量自动避让状态栏、刘海和导航栏；旧版 WebView 则由插件给原生容器加边距，两种模式不会重复留白。
- **系统栏配色同步**：`capacitor.config.json` 的 SystemBars 默认深色图标，页面切换深色/浅色主题时通过 `setChromeColor` 同步状态栏、导航栏图标颜色与窗口底色。
- **缓存结构版本校验**：`lib/store.js` 增加 `CACHE_SCHEMA`，升级后旧版本写入的缓存自动判定过期并重新拉取，不会再出现升级后仍沿用 30 条旧榜单。
- **桌面端打包内置 `releases.json`**：本地版本接口不再告警。

### v1.2.3
- **桌面端标题栏去白边**：启用深色原生标题栏，并在页面切换深色/浅色主题时通过 IPC 同步 `nativeTheme` 与窗口底色，Windows 下不再出现白色标题栏或白边。
- **安卓端状态栏遮挡修复（v1.2.4 已替换方案）**：适配 Android 15+ 强制边到边显示，按系统栏、刘海与输入法安全区为 WebView 设置内边距；状态栏/导航栏图标颜色随页面主题切换（`GTHInstaller.setChromeColor`）。
- **榜单扩容到 100 条**：GitHub Search 每页由 30 提升到 100，OSS Radar 降级榜同步取 100；日/周榜不足 100 时自动补充数据源。
- **静态站点首屏优化**：改为先渲染榜单、再在后台翻译当前榜单描述，避免条目增多后首屏等待过久。

### v1.2.2
- **修复应用内更新冲突**：旧流程拉起安装器后 1.8 秒才退出应用，安装器启动瞬间检测到程序仍在运行会弹「无法关闭，请手动关闭后重试」。现改为用 PowerShell 延迟启动安装器并立即退出应用（带 2 秒强制退出兜底），安装程序在应用完全退出后才运行。
- **移除平台标识**：安卓包名与桌面应用标识改为 `com.ghtrend.radar`，原生包目录迁移到 `com/ghtrend/radar`；官网、版本清单与更新检查统一改到 GitHub（`f-engtang.github.io/github-trend-hub`），不再依赖任何第三方托管域名。
- **纯静态站点**：页面资源改用相对路径（`manifest`、Service Worker、图标、脚本），可部署在任意子路径；取消云端聚合接口与 `sharecode` 注入逻辑，浏览器直接请求 GitStock / GitHub Search（带 `gh-proxy` 降级）。

### v1.2.1
- **更新后自动清理历史安装包**：桌面端每次启动清理 `%TEMP%/github-trend-radar-update/` 下旧版本 exe/blockmap；安卓端启动清理 `cache/updates/` 残留 APK，并移除了「复用缓存旧包」分支，每次更新都重新下载，避免二次更新装回旧版本。

### v1.2.0

#### 应用内一键安装更新
- **Windows 桌面端**：更新中心点「立即下载并安装」后，由 Electron 主进程下载新版安装包到临时目录，校验文件大小与 `content-length` 后以 NSIS 静默参数 `/S` 拉起安装，1.8 秒后自动退出，重启即为新版本。全程在界面内显示下载/校验/安装进度，无需手动找安装包。
- **Android 端**：通过原生 Java 桥 `GTHInstaller` 下载 APK（`HttpURLConnection` 手动跟随重定向）到应用缓存目录，经 `FileProvider` 调起系统安装器；首次会跳转到「允许安装未知来源应用」页面，返回后自动续装。Manifest 已声明 `REQUEST_INSTALL_PACKAGES`。
- **网页端**：仍为浏览器下载。
- 版本检查同时读取 `/api/version` 与线上 `GTHRemoteData.fetchVersion()`，取版本更高者，保证旧客户端也能发现新版本。

#### 国内加载优化
- 移除外部 `cdn.jsdelivr.net` 统计脚本。
- APK 优先请求云端 `/api/boards` 聚合接口（服务端已缓存、已翻译），失败才回退直连并带 `gh-proxy` 镜像。
- 服务端对 HTML / JS / CSS / JSON 启用 gzip（`app.js` 25 KB → 7.8 KB 传输）。
- 前端用 `localStorage` 缓存上一次榜单实现秒开，再后台同步。
- Service Worker 改为网络优先、失败回退缓存，避免旧脚本滞留。

#### 翻译可开关
- 工具栏按钮与设置面板均可切换「中文翻译 开/关」，写入 `gth:translate`（兼容旧键 `gth:original`），开启时补拉缺失译文。

#### 深浅主题与全局动效
- 支持「深色 / 浅色 / 跟随系统」三档，`html[data-theme]` + CSS 变量实现，首屏内联脚本防闪烁，`meta[name=theme-color]` 同步。
- 面板级 `fly-panel`、列表级 `fly-in` 逐层飞入（按 `--i` 以 34ms 步进延迟），弹窗/横幅/设置项均有进出动画；可在设置中关闭动效（`data-motion="off"`），并兼容 `prefers-reduced-motion`。

## 三端使用

### 1. 网页版
克隆后直接运行（服务端零运行时依赖，无需 `npm install`）：

```bash
node server.js
# 打开 http://localhost:3000
```

服务端监听 `PORT` 环境变量，默认 3000。线上版本是纯静态站点，源码在 `docs/`（含 `version.json` 版本清单），由 GitHub Pages 从 `main` 分支的 `/docs` 目录发布。

### 2. Windows 桌面端
- 安装包：`releases-local/GitHub-Trend-Radar-Setup-1.2.2.exe`（双击安装，可创建桌面快捷方式，含 GitHub 反白猫 + 雷达环图标）
- 免安装版：`dist-electron-v122b/win-unpacked/GitHub 热榜雷达.exe`

桌面端内嵌本地数据服务，缓存写入系统用户目录，界面与网页版一致；启动后自动检查新版本，支持应用内一键下载并静默安装。

### 3. Android 端
- APK：`android/app/build/outputs/apk/debug/app-debug.apk`（版本 1.2.2，versionCode 5，包名 `com.ghtrend.radar`）
- 安装：传到手机后点击安装，需允许「安装未知来源应用」；应用内更新同样会引导授权并自动续装

APK 优先通过云端聚合接口取数（`GTHRemoteData.fetchCloudBoards`），失败回退 GitStock 与 GitHub Search API 直连（带 `gh-proxy` 镜像）；打开应用或下拉即可刷新。

## 项目结构

```
github-trend-hub/
├── server.js            # HTTP 服务 + API + 定时刷新
├── lib/sources.js       # 多源级联抓取与降级
├── lib/store.js         # 缓存、刷新调度、榜单汇总
├── lib/history.js       # 数据更新历史与变更对比
├── lib/version.js       # 版本清单解析与版本比较
├── releases.json        # 版本清单（版本号、说明、下载地址）
├── public/              # 网页前端（响应式 + PWA）
│   ├── app.js
│   ├── remote-data.js   # 移动端直连公开 API 的降级通道
│   ├── update-center.js # 应用更新检查 + 数据更新中心
│   └── ...
├── electron/main.js     # 桌面端入口
├── electron/preload.js  # contextBridge 暴露 gthDesktop（安装/进度/弹窗）
├── electron/download.js # 安装包下载、重定向跟随与完整性校验
├── electron/updater.js  # 桌面端在线更新检查与静默安装
├── android/             # Capacitor Android 工程（含 InstallerBridge.java 原生安装桥）
├── docs/                # GitHub Pages 静态站点（前端文件 + version.json + 截图）
├── public/icons/        # 应用图标（GitHub 反白猫 + 雷达环）
└── tools/               # 本机构建用 JDK / Android SDK（不参与运行，未纳入版本库）
```

> 以下目录只存在于本地构建环境，已在 `.gitignore` 中排除：`node_modules/`、`dist-electron*/`、`releases-local/`、`tools/`、`data/`、`web/`、`android/app/build/`、`*.exe`、`*.apk`。

## 提高 GitHub API 配额

未认证时 GitHub Search API 为 10 次/分钟、Core API 60 次/小时，共享出口 IP 容易触发限流。设置环境变量可提升配额：

```bash
export GITHUB_TOKEN=你的_Personal_Access_Token
```

## 重新构建

```bash
# 桌面端（国内网络建议设置镜像）
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
npm run electron:build

# Android（需 JDK 21 + Android SDK 36）
npx cap sync android
cd android && ./gradlew assembleDebug
```

## 许可证

[MIT](LICENSE)
