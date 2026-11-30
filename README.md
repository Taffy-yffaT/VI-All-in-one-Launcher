<div align="center">

# VI All-in-one Launcher

**云控多仓库 GTA6 PC 一键部署 / 启动器**

[![version](https://img.shields.io/badge/version-1.0.1-2f6bff?style=flat-square)](package.json)
[![electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white)](package.json)
[![platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D6?style=flat-square&logo=windows&logoColor=white)](#快速开始)
[![license](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

[功能特性](#功能特性) · [界面预览](#界面预览) · [快速开始](#快速开始) · [目录结构](#目录结构) · [已知限制](#已知限制)

</div>

---

## 这是什么

**VI All-in-one Launcher** 是一个 Electron 桌面启动器。它读取 [vi.ramirinko.top](https://vi.ramirinko.top/) 的「工程档案」，
把各大 GTA6 Xbox Series → PC 移植仓库（VIctory 系、recomp 系、兼容层、模拟器）汇总成一份可部署清单：

- 对**有 Release 产物**的仓库：一键下载 → 解压 → 定位可执行文件 → 自动探测启动参数 → 启动
- 对**没有产物**的仓库：明确标记跳过并给出原因，不浪费时间
- 清单由云端下发，新仓库 / 新版本上线后启动器自动感知，无需更新客户端

> ⚠️ **本启动器不分发、不下载、不修改任何游戏本体文件。**
> 所有游戏资源必须来自你自己的 Xbox Series 版 GTA VI 转储。
> 所有移植仓库均为社区实验性项目，未签名、未完成、帧率极低，请自行评估风险。

---

## 界面预览

### 主界面

<img src="docs/screenshots/home.jpg" alt="主界面" width="880">

无边框自绘标题栏（版本 pill + 更新提示 chip）、左下工程动态时间线、右下仓库下拉 + 启动按钮。

### 仓库档案

<img src="docs/screenshots/library.jpg" alt="仓库档案" width="880">

三档筛选（可部署 / 全部 / 已跳过）+ 搜索，每个仓库带图标、摘要、家族标签与 star 数。

### 设置面板

<table>
<tr>
<td width="50%"><img src="docs/screenshots/settings-game.jpg" alt="游戏目录"><br><sub><b>游戏目录</b> — 目录检查、自动查找、已部署仓库管理</sub></td>
<td width="50%"><img src="docs/screenshots/settings-params.jpg" alt="启动参数"><br><sub><b>启动参数</b> — 分辨率档、DLSS、帧生成、Series S 档</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/settings-precompile.jpg" alt="预编译与缓存"><br><sub><b>预编译与缓存</b> — 启动前预热，避免首次进图卡编译</sub></td>
<td width="50%"><img src="docs/screenshots/settings-cloud.jpg" alt="云控与适配源"><br><sub><b>云控与适配源</b> — 自动检查更新、一键全部更新</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/settings-look.jpg" alt="外观与背景"><br><sub><b>外观与背景</b> — Wallpaper Engine 动态壁纸、毛玻璃、主题取色</sub></td>
<td width="50%"><img src="docs/screenshots/about.jpg" alt="关于"><br><sub><b>关于</b> — 开发人员、运行环境、工程档案来源</sub></td>
</tr>
</table>

---

## 功能特性

### 主界面

- 无边框自绘标题栏：`VI All-in-one Launcher` + 版本 pill + **更新提示 chip**（`N 个端口可更新`，点击直达更新面板）+ 最小化 / 最大化 / 关闭
- 左下 **工程动态时间线**：实时抓取站点 `timeline`，按「今天 / 昨天 / N 天前」分组，带类型圆点（进展 / 发布 / 更正）与仓库名
- 右下「选择游戏仓库」下拉：每项带仓库图标，弹出可搜索面板并标注 **可部署 / 已部署 / 跳过**
- 「启动游戏」主按钮的副标题实时反映状态：
  `选择仓库后继续` → `尚未部署，先点「部署」` → `请先在设置里选择游戏目录` → `准备就绪` → `启动中`
- 左右两个区块底边对齐；默认窗口 1040×604，可在外观面板用 80%–120% 缩放微调

### 仓库档案

- 三档筛选（可部署 / 全部 / 已跳过）+ 搜索
- 卡片显示仓库图标、标题、`owner/repo`、摘要、标签（家族 / 状态 / ★ star）与「一键部署 / 重新部署」「启动」「预编译」「仓库页」
- 内置清单：站点档案共 **160 个项目（117 个 runner）**，适配清单覆盖其中 **65 个**，**15 个可部署**、**50 个标记跳过并给出原因**
- 图标来源与站点一致：优先仓库专属 logo，没有则用 owner 头像；由主进程代理下载、落盘缓存并转 data URL 注入（渲染层 `connect-src 'none'`）

### 部署与启动

- 下载 Release 产物 → 解压 → 剥离顶层目录 → 定位可执行文件 → 写入部署记录
- **自动适配**：读目录布局 + `--help` 文法 + 可执行文件内嵌环境变量名，推断出真实的 `argv` / `env`
- **静默启动入口探测**：先按已知规则匹配，再用 `--help` 解析与候选扫描兜底；PE 头判断子系统，GUI 程序不拉起做探测
- 启动失败时把退出码翻译成人话（如 `0xC0000135` → 缺少依赖 DLL）
- 需要源码构建的端口（如 AnyXboxX）支持 clone 定位 / 解压 / 引擎直启

### 预编译与缓存

- 启动前自动跑一遍着色器 / 管线预热，游戏内不再第一次见画面就现场编译
- 缓存位置可选「所有端口共用一个目录」或「每仓库独立目录」，可指向另一块 SSD
- 线程数可选（自动 / 满核心），避免吃满 CPU

### 云控与更新

- 定时对比 GitHub 最新 Release，逐条显示 `旧版本 → 新版本`
- 支持静默更新（后台重新部署，完成后左上角提示）、立即检查、全部更新
- 云档案与适配清单都支持远程地址覆盖，可查看原始数据
- 网络请求默认**先直连、失败再走 Windows 系统代理**；显式填了代理就只用填的那个

### 外观

- **Wallpaper Engine 动态壁纸**：读取本机 Steam 创意工坊库，动态壁纸在启动器内静音循环播放
- **自定义壁纸**：png / jpg / webp / gif / bmp，导入后复制进数据目录
- 壁纸主色提取 → 推导整套调色板；毛玻璃控件、压暗 0–90、模糊 0–24
- 视图切换、弹层开合、卡片入场、任务条、更新 chip、壁纸淡入均有过渡动画，并尊重系统「减少动态效果」

---

## 快速开始

### 环境要求

- Windows 10 / 11（x64）
- Node.js 18+（开发运行）或直接使用打包好的绿色版
- 运行游戏本体：≥32GB 内存、支持 SM6.6 / Mesh Shader 的 GPU

### 开发运行

```powershell
npm install
npm start
```

> **两个坑：**
> 1. 若环境里存在 `ELECTRON_RUN_AS_NODE=1`，Electron 会退化成纯 Node 进程并直接崩溃。
>    最省事的做法是双击仓库根目录的 **`start.cmd`**（已清空该变量并调用本地 Electron）。
> 2. 从 Git-Bash / MSYS 直接 spawn `electron.exe` 会静默失败，请用 `cmd` / PowerShell 启动。

手动启动：

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
.\node_modules\electron\dist\electron.exe .
```

### 打包

```powershell
npm run pack                  # 生成 dist/VI All-in-one Launcher/ 与 dist/VIAllInOneLauncher-<version>-win-x64.zip
node tools/pack.js --no-zip   # 只生成目录
```

产物是**免安装绿色版**：`dist/VI All-in-one Launcher/VI All-in-one Launcher.exe` 双击即用。

### 命令行辅助工具

```bash
node tools/gen-adapters.js     # 由 research/ 数据重新生成 resources/adapters.json
node tools/test-suite.js       # 一次跑完所有离线测试（推荐）
node tools/test-all.js         # 离线回归：清单一致性 + 15 个端口的启动 / 预编译参数
node tools/test-profile.js     # 自动探测解析器：help 文法、环境变量名、前缀推断
node tools/test-adapt-e2e.js   # 清空清单后重新探测，验证仍能拼出可执行命令
node tools/detect-all.js       # 打印每个已部署端口的自动探测结果
node tools/preview-effective.js# 打印探测结果合入后实际执行的 argv / env
node tools/test-engine.js      # 引擎测试：deploy | launch | preload
```

无头截图（需 PowerShell 启动 Electron，见 `tools/shot.sh`）：

```bash
bash tools/shot.sh shots/home.png home game 4000
bash tools/shot.sh shots/lib.png  library "" 4000
bash tools/shot.sh shots/pre.png  settings precompile 4000
```

---

## 数据目录

`%LOCALAPPDATA%\LauncherVI`（可用环境变量 `LAUNCHER_VI_DATA` 覆盖）

```text
settings.json              配置（schema v5）
logs/launcher.log          运行日志
cache/                     云档案、GitHub 元数据、适配清单远程覆盖
cache/icons/               项目图标（owner 头像 / 仓库 logo，转 data URL 注入渲染层）
cache/ports/               端口着色器缓存（共享模式）
wallpapers/                自定义背景图（复制进来的副本）
ports/                     已部署的仓库（每个仓库一个子目录）
downloads/                 下载的 Release 产物
```

---

## 内置适配清单

`resources/adapters.json`（schema v2）由 `research/catalog.json` + `research/adapters.json` + `research/gh-cache/` 生成，
也可以从远端 `cloud.adaptersUrl` 拉取覆盖版（存到 `cache/adapters.remote.json`，按 repo 名合并）。

单条适配记录长这样：

```jsonc
{
  "repo": "trustno1-coder/VIctory-NVIDIA",
  "title": "VIctory NVIDIA",
  "family": "victory",              // victory | recomp | compat-layer | emulator | research
  "deployable": true,
  "skipReason": null,
  "deploy":  { "strategy": "single-exe", "targetSubdir": "", "stripRootDir": true, "requiredFiles": [] },
  "launch":  { "exe": "victory.exe", "argsTemplate": ["play", "{gameExe}", "--res", "{res}"], "supportsSet": true, "guiOnly": false },
  "preload": { "exe": "victory.exe", "argsTemplate": ["preload", "{gameDir}"], "supportsJobs": true, "supportsMode": true, "cacheEnvKeys": ["VICTORY_CACHE_DIR"] },
  "params":  [ { "key": "res", "label": "分辨率档", "type": "select", "options": ["1440", "1080to1440", "4k"] } ],
  "env":     { "VICTORY_HOME": "{dataDir}/victory" }
}
```

### 当前可部署的端口

| 仓库 | 家族 | 说明 |
| --- | --- | --- |
| `ProjectLeonidaL/leonida` | recomp | Leonida Legacy — 社区接续的静态重编译项目 |
| `trustno1-coder/VIctory-NVIDIA` | victory | 面向 RTX 卡的 VIctory 调优分支（foxhound 底座） |
| `californiaAlmonds/OpenScarlett` | compat-layer | 可运行演示的兼容层 |
| `edupode/anyxboxseries` | compat-layer | GTA VI 启动研究（仅自检可过） |
| `rpatty-dev/PercyScarlett` | victory | Rust 兼容层 |
| `jadeowaawa/scarlett-layer` | compat-layer | GDK 兼容层 |
| `LooperSalty/AnyXboxX` | victory | 需源码构建 |
| `sammwyy/xvalkyrie` | compat-layer | XValkyrie |
| `OnlyMoisties/GTA6-BootTest` | research | 引导测试 |
| `DesignWithTommy/Neonbridge` | victory | Windows GTA VI 兼容层（i95 分支） |
| `fablinoo/kelvaroq` | victory | 独立 Xbox Series 兼容运行时（Rust，自带引擎 + 固定版本 Victory 渲染后端） |
| `PastiiJay/klbf-lab` | victory | KLBF Lab — 合并多分支的 Xbox Series 兼容实验室 |
| `zortos293/XSEmu` | emulator | 基于 XCL 的 Xbox Series 运行器与启动器 |
| `DoubleGhosty/cool_fox` | victory | Xbox Series 兼容层与着色器翻译运行时 |
| `ZigZagBoi1/ScarlettPort` | victory | 带预编译启动器的原生移植层 |

其余 50 个仓库在清单里标记为跳过，卡片上会直接写明原因（无 Release 产物 / 仅源码 / 已归档等）。

---

## 目录结构

```text
src/
  main/                 Electron 主进程
    main.js             窗口、IPC、生命周期
    store.js            设置持久化（schema v5：壁纸 / 缩放 / 更新策略 / clone 目录 / 单实例）
    adapters.js         内置 + 远程适配清单合并
    catalog.js          云档案 × 适配清单（附带图标 data URL）
    deploy.js           下载 / 解压 / 定位 / 安装
    icons.js            站点 logo / owner 头像下载与缓存
    wallpaper.js        自定义背景图导入与读取
    wallpaper-engine.js 读取 Wallpaper Engine 创意工坊库 / 当前壁纸
    media.js            we-media:// 协议（动态壁纸视频流）
    scene-store.js      we-scene:// 协议（场景壁纸渲染页 / 项目文件 / WE assets）
    theme.js            壁纸主色提取与整套调色板推导
    gif.js              GIF 首帧解码（Chromium nativeImage 不支持 GIF）
    news.js             站点时间线 → 工程动态
    engine/launch.js    启动参数与进程
    engine/precompile.js 预编译与缓存
    engine/updates.js   版本比较 / 更新计划
    engine/headless.js  静默启动入口探测（已知规则 + --help 解析 + 候选扫描）
    engine/pe.js        PE 头子系统判断（GUI 程序不拉起做探测）
    engine/profile.js   自动适配：目录布局 + --help 文法 + 内嵌环境变量名 → 运行画像
    engine/clones.js    需要源码仓库的端口（AnyXboxX）的 clone 定位 / 解压 / 引擎直启
    lib/                paths / net(代理) / fsx / job / scan
  preload/preload.js    contextBridge API
  renderer/             index.html / styles.css / app.js（壁纸层、时间线、更新 chip、主题变量）

resources/adapters.json     内置适配清单
resources/seed/             云档案种子数据 + 仓库图标
resources/wallpaper-scene/  场景壁纸渲染页 + webwallgl 引擎（MIT）

assets/                 应用图标
docs/screenshots/       README 截图
tools/                  生成 / 测试 / 打包 / 截图脚本
research/               抓取与核验数据（不打包）
  verified-launch.json  15 个可部署端口的真机验证启动契约（生成 adapters.json 时读它）
```

**安全边界**：渲染层 `contextIsolation: true`、`nodeIntegration: false`，只通过白名单 IPC 访问主进程；
引擎层不依赖 Electron，可单独用 `node` 跑测试。

---

## 已知限制

- 移植仓库全部未签名，Windows Defender / SmartScreen 可能拦截。
- 少数端口本身还跑不了 GTA VI：`anyxboxseries` 只做到加载器 / 图形桥自检（游戏依赖 `xmem.dll` 等 Xbox 运行时 DLL，
  它没有对应 shim，实测启动游戏即 `0xC0000135`）；`OpenScarlett` 与 `scarlett-layer` 会在注入后因缺 shim DLL 退出。
  这些端口的适配清单里带「注意：」说明，参数面板顶部会显示，启动失败时也会把退出码翻译成人话。
- 网络请求（云档案 / GitHub / 图标 / 下载）默认先直连、失败再走 Windows 系统代理；显式填了代理就只用填的那个。
- 需要 Windows 10/11、≥32GB 内存、支持 SM6.6 / Mesh Shader 的 GPU；Win10 需先 `victory get-d3d12` 否则可能黑屏退出。
- 部分仓库只能源码构建（`deployable: false`），本启动器不代跑长时间编译。
- 实际帧率普遍在 1–22 fps，仅供研究。
- 云档案不可达时使用本地缓存（UI 标注「缓存」/「过期」）。
- 自动适配靠 `--help` 文本和可执行文件里的字符串推断，遇到加壳 / 压缩过入口的程序可能推不出东西（置信度会显示很低）。
  这种情况可以在「自动适配」里手动清除探测结果回退到清单配置，或者用 `profile:override` 把启动参数钉死。

---

## 免责声明

本项目**仅供技术研究与学习交流**，不提供、不分发任何游戏本体文件或破解内容。
使用本工具需要你自备合法的 Xbox Series 版 GTA VI 游戏转储。
GTA VI 及其所有相关资源版权归 **Rockstar Games** 所有，本项目与 Rockstar Games 无任何关联。
请自行承担使用第三方移植项目带来的风险。

---

## 致谢

- [vi.ramirinko.top](https://vi.ramirinko.top/) — 工程档案与动态数据源
- 所有移植仓库的作者与社区测试者
- [webwallgl](https://github.com/) — 场景壁纸渲染引擎（MIT）

## 许可

[MIT](LICENSE)（仅本启动器代码）。各移植仓库遵循其各自许可。

---

<div align="center">
<sub>开发者：<b>塔菲Taffy</b> · QQ <a href="https://qm.qq.com/q/iyTrBzRoNq">iyTrBzRoNq</a> · 抖音 <a href="https://v.douyin.com/VokA9ZnkyVk/">@塔菲Taffy</a></sub>
</div>
