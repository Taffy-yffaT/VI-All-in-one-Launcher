# GTA VI PC 移植 —— 部署适配器调研笔记

生成时间：2026-11-29（本机 Windows，MSYS bash / node 24 / python 3.14）
数据源：`https://vi.ramirinko.top/api/dashboard`（109 项目，其中 `type=="runner"` 65 个）
产出：`catalog.json`（65 条离线目录）、`adapters.json`（65 条适配器）、`gh-cache/`（atom + expanded_assets 原始抓取）、`readmes/`（各仓库 README 快照）

---

## 1. 结论速览

| 指标 | 数量 |
|---|---|
| runner 总数 | 65 |
| **现在可部署（有 Windows 产物）** | **15** |
| 有 Release 但产物不是可运行端口 | 4（R0Y00、flamingo、AnyPS5、GiovannaSGuerrera） |
| 无 Release、只能源码构建 | 30（13 个 victory 系 + 17 个其它） |
| 仓库已 404 / 被删 | 14 |
| 真正“能跑进游戏世界”的 | ~10（其余只到菜单/首屏/示例程序） |

**没有任何仓库发布游戏本体**——所有项目都要求用户自备 Xbox Series 版 GTA VI（v1.0.2.1）的**自有 dump**（含 `game_scarlett_master.exe`）。这不是选项，是硬前提。

---

## 2. 现在可部署的 15 个（按推荐度）

### A. victory 家族（最成熟，单 exe / 小 zip，直接丢进 dump 目录）
| 仓库 | Release | 产物 | 启动 exe（解压后相对路径） | 备注 |
|---|---|---|---|---|
| **trustno1-coder/VIctory-NVIDIA** | `v2026.11.29.01` | `victory.exe` 15.1 MB（单文件） | `victory.exe` | **首选**。与 `game_scarlett_master.exe` 同目录双击即玩；自带 DLSS/FSR3/Agility SDK 下载器 |
| **DoubleGhosty/cool_fox** | `v2026.11.29.02` | `cool_fox-windows-x64.zip` 4.15 MB | `target/release/victory.exe` | 附 4 个 `Play-VIctory*.cmd`（按显存档） |
| **rpatty-dev/PercyScarlett** | `v1.0.0` | `PercyScarlett_v1.0.0_runtime_Win64.zip` 6.34 MB | `PercyScarlett-runtime/victory.exe` | 附 `play.bat "<dump目录>"` 与 GUI |
| **ZigZagBoi1/ScarlettPort** | `v0.5.8` | `ScarlettPort-v0.5.8-win64.zip` 13.6 MB | `ScarlettPort.exe` | 自带 GUI 启动器 + Prepare shaders + 更新器；`runtime/` 必须并列 |
| **PastiiJay/klbf-lab** | `v26.11.10` | `KLBF-Lab-win64.zip` 7.27 MB | `KLBF Lab.exe` | 自带启动器，首启自动装 D3D12/FSR/DLSS/XeSS |
| **fablinoo/kelvaroq** | `v0.2.0` | `Kelvaroq-0.2.0-windows-x64.zip` 30.4 MB | `Kelvaroq.exe` | 仓库已改名 `stellarr-studio/kelvaroq`；独立 runtime，非 victory 分支 |
| **DesignWithTommy/Neonbridge** | `v0.4.14` | `i95-0.4.14.zip` 17.2 MB | `i95/i95.exe` | 已改名 `i95-GTA6-PC-Launcher`；**是 launcher 不是 runtime**，首次会在本机编译 runtime（需 Rust） |
| **LooperSalty/AnyXboxX** | `launcher-v0.3.1` | `anyxboxx-launcher.exe` 12.4 MB（单文件） | `anyxboxx-launcher.exe` | 首启自行构建 VIctory 并预热 |

### B. 其它兼容层 / 重编译（有产物，但完成度较低）
| 仓库 | Release | 产物 | 启动 exe | 状态 |
|---|---|---|---|---|
| **ProjectLeonidaL/leonida** | `build-768` | `leonida-windows-x64.zip` 4.64 MB | `leonida/leonida.exe` | 静态重编译，能过菜单/片头/首个场景；**尚不可玩**（帧率低、阴影全黑） |
| **californiaAlmonds/OpenScarlett** | `v0.6.0-alpha` | `OpenScarlett-v0.6.0-alpha-win64.zip` 26.7 MB | `OpenScarlett-v0.6.0-alpha-win64/OpenScarlettLauncher.exe` | 官方 quick start 只到 60s 硬件自检；大型 3A 画面仍黑 |
| **sammwyy/xvalkyrie** | `0.1.0` | `XValkyrie-Win-x86_64-Portable.zip` 17.5 MB（另有 .msi） | `xvalkyrie.exe` | 转译层；两款零售游戏可运行 |
| **zortos293/XSEmu** | `v0.2.2` | `XSEmuLauncher-windows.zip` 58.8 MB（或单文件 `XSEmu.exe`） | `XSEmuLauncher/bin/XSEmuLauncher.exe` | 基于 XCL 的 Qt6 启动器，含预编译/监控；包内自带 VC++ redist |
| **jadeowaowa/scarlett-layer** | `v0.69.0-pre` | `scarlett-layer-v0.69.0-pre-win64.zip` 2.56 MB | `scarlett_studio.exe`（底层 `loader.exe`） | 只演示官方 GDK 示例 |
| **edupode/anyxboxseries** | `v0.4.0-preview.4` | `AnyXboxSeries-v0.4.0-preview.4-win-x64.zip` 848 KB | `Start-SignalRun.cmd` | 只跑自带示例 Signal Run；GTA VI 卡在启动前 |
| **OnlyMoisties/GTA6-BootTest** | `v0.1.0` | `GTA6-BootTest-v0.1.0-win64.zip` 641 KB | `GTA6-BootTest/bin/harness.exe` | **仅 boot 研究**，到首屏 UI 提示条，不可玩 |

> 说明：`adapters.json` 里这 15 个都是 `deployable:true`（有产物、可安装、可启动），但 `launch.notes` 里逐条写明了实际可玩性。若 launcher 要区分“可玩/仅研究”，建议再加一个 `playable` 字段（本次未加，避免偏离给定 schema）。

---

## 3. 跳过清单与原因

### 3.1 仓库已 404（14 个）——DMCA / 账号被删，**不要再尝试拉取**
`ItsNotRexed/Leonida`（T2 DMCA，曾是最活跃项目）、`realdody/americas-recomp`、`Zettrox/ztrx`、`zohaiblazuli/GrandTheftXbox`、`anrq0/SeriesX-Emulator`、`JPTuba9/xlaunch-vi`、`7jycwjmbfn-eng/scenegate-vi`、`rcx2135/proton-scarlett`、`Belobug/VIctory-Belobug-AMD`（账号 ToS 移除）、`Steinkoloss/port-of-the-americas`、`avatarmanz/VIctory-7900XTX`（账号移除）、`RKouchoo/rdna4rage`、`lucas-TagDev/VKarameloVI`、`Op-lite/victory-scarlett`。
判定方式：`GET https://github.com/<owner>/<repo>/releases.atom` 返回 404（零 GitHub API 配额消耗）。dashboard 的 summary 里也标注了 404。

### 3.2 有 Release 但产物不是可运行端口（4 个）
- `R0Y00/Xbox2Windows` → `Xbox2Windows-GpuCheck-win-x64.zip` 只是 **GPU 自检工具**。
- `realblastex/flamingo` → release 里**只有 3 张 PNG 截图**，无程序。
- `boykopovar/AnyPS5` → v0.1.5 的 25 个 asset 是 **PS5 重链接工具链**（relinker/prx/web），最新 v0.1.6 无 asset。
- `GiovannaSGuerrera/Victory-RTX2080` → 有 tag 但 **所有 tag 的 assets 均为 0**，纯源码。

### 3.3 无 Release，只能源码构建（30 个）
**victory 系 13 个**：`Marvisak/VIctory`、`fxceless/victory-fork`、`DexNom/VIctory`、`ka1qux/BRVIctory-ka1qux`、`uiliannn/VItoriaBr`、`Yaekai/victory-scarlett-3070`、`naixue2233/Yuk1-nvdia-gta6`、`Linox-IDK/LNX-victory`、`TaynanGT/Vice-Tay`、`whiteh4cker-tr/VIctory_sm86`、`rorodev6/victory-nvidia-megafork`、`rorodev6/victory-megafork-amd`（+ `GiovannaSGuerrera` 见上）。
**其它 17 个**：`omonkeyz/xbox-emulator`、`drycheetah84/TomBox`、`brcly/TuxBox`（Linux）、`JamesCicada/GTAVI-Recomp`、`Ender-0001/GDKScarlett`、`Dark3581/AnyBox`、`Freminet/ScarlettX`、`xcl-dev/xcl`、`ProhorovIlja/NativeX-Runtime`、`Hylanderry/DedSec`、`ljm-233/Xbgtasix`、`SSTGxf/ScarlettCompat`、`OpenCommunityEdition/OpenScarlett`、`ThatRecompDev/five-star-recomp`、`Kajcsi/G6Recomp`、`luizwidmer/palmetto`、`paveledits/ScarlettMac`（macOS）、`x6j1ZiqfbxA3u12HVk/Project-Americas`、`Aoody743/MetalVI`（macOS）。
**平台不符**：`TuxBox`、`ScarlettMac`、`MetalVI`、`rcx2135/proton-scarlett` 面向 Linux/macOS，Windows launcher 无法部署。

---

## 4. victory 家族参数面（launcher 必须暴露的并集）

### 4.1 `victory.exe play` 原生开关（本机实测 `--help`）
```
victory.exe play [OPTIONS] [EXE]
  --series-s                      Series S 档（1280x720 内部）
  --res <1440|1080to1440|4k>      默认 1440（输出与场景均 2560x1440）
  --dlss <off|dlaa|quality|balanced|performance|ultraperformance>   默认 quality
  --framegen <2..6>               帧生成倍率（不给=off）
  --framegen-ready / --no-framegen-ready
  --fg-type <auto|dlss|fsr|fsr4>  默认 auto；fsr4 实验性最多 2X
  --fps <30..1000>                默认 1000（30=title 自身速率，1000=不限）
  --set <NAME=VALUE>              可重复
  --preload                       启动前预编译
```
EXE 省略时自动取本程序旁的 `game_scarlett_master.exe`，否则取当前目录 —— 所以 launcher 若把 victory.exe 复制进 dump 目录，**不需要传游戏路径**。

### 4.2 子命令（launcher 的“准备/维护”页直接用）
```
victory.exe preload [--jobs N] [--used|--all] [PATHS...]   # = shaders 然后 warm
victory.exe shaders [--jobs N] [PATHS...]                  # 只翻译着色器
victory.exe warm [--jobs N] [--limit N] [--again] [--used] # 只制造 GPU 管线
victory.exe clear-shaders                                  # 清空着色器/管线缓存
victory.exe config                                         # 打印解析后的路径并自检
victory.exe get-dlss | get-fsr | get-d3d12 | get-mfg      # 下载可选依赖
victory.exe pads | upscaler-check [--device] [--present]   # 输入/上采样自检
```

### 4.3 脚本启动器参数（`scripts\play-nvidia.ps1` = `play-foxhound.ps1`）
`-Exe <path>`、`-FrameGen`、`-FrameGenX N`、`-Dlss <mode>`、`-Fps N`、`-SeriesS`、`-Res <1080to1440|4k>`、`-FrameGenReady`、`-FgType <auto|dlss|fsr>`、`-Preload`、`-Splash <file|URL>`、`-NoPreloadWindow`、`-Build diag`、`-More @{VICTORY_X='1'}` / `-More VICTORY_X=1`。
Steam 接入：`scripts\build-steam-launcher.cmd` → `play-foxhound.exe`；launch options 里只放游戏 exe 路径（首个非开关参数自动加 `-Exe`）；或写 `scripts\play-args.txt`（一行一参数）。

### 4.4 环境变量（README 汇总共 **267 个 `VICTORY_*`**，完整列表见 `adapters.json` 各条 `params` 与本文附录）
**必须暴露的 12 个**：
| 变量 | 作用 |
|---|---|
| `VICTORY_HOME` | 改数据根目录（默认 `%LOCALAPPDATA%\victory`） |
| `VICTORY_CACHE_DIR` | 覆盖 shader/管线缓存目录（**优先级高于 victory.toml 的 `[paths]`**） |
| `VICTORY_DATA_DIR` | 覆盖存档/数据目录（迁移老存档时用） |
| `VICTORY_GAME_DIR` | 直接指定游戏目录（免写 victory.toml） |
| `VICTORY_ADAPTER` | 多 GPU 机器按名字子串选卡（如 `RTX 5070 Ti`，忽略大小写） |
| `VICTORY_FIDELITYFX_DIR` | AMD FSR3 DLL 所在目录（否则找 exe 旁 `fidelityfx\`） |
| `VICTORY_STREAMLINE_DIR` | 已有 NVIDIA Streamline SDK 目录 |
| `VICTORY_PROMPTS` | `gamepad` = 显示 Xbox 键位提示 |
| `VICTORY_MNK` / `VICTORY_MENU_PAD` | 鼠键模拟手柄 / F1 菜单手柄导航 |
| `VICTORY_KEEP_AWAKE` | 运行中阻止系统休眠 |
| `VICTORY_BVH_BUILDER` | 光追结构构建（默认开，关掉可省内存/提速） |
| `VICTORY_PIPELINE_WAIT_MS` | 管线编译等待上限（卡顿时调大） |

其它高频：`VICTORY_LOG`/`VICTORY_LOG_FILE`、`VICTORY_WINDOW_MAX=1920x1080`、`VICTORY_RENDER_SCALE`、`VICTORY_OUTPUT`、`VICTORY_FRAME_INTERVAL_MS`、`VICTORY_WARMUP_RESTART=10`（旧式“玩 10 秒重启”预热）、`VICTORY_D3D12_DEBUG/DRED/GBV/WARP`、`VICTORY_AGILITY_SDK`、`VICTORY_LEVELS_ON_DEMAND`、`VICTORY_TEXTURE_MIP_DROP`（省显存）、`VICTORY_DLSS`/`VICTORY_DLSS_MODE`、`VICTORY_FRAMEGEN`/`VICTORY_FRAMEGEN_X`、`VICTORY_PRELOAD_JOBS`。

非 victory 系：`SCARLETT_*`（ScarlettPort）、`XCL_*`（XCL/XSEmu：`XCL_D3D12_DIR`、`XCL_DXC_DIR`、`XCL_DATA_ROOT`、`XCL_DXIL_CACHE`、`XCL_PREPARE=0`、`XCL_PSO_MANIFEST=1`、`XCL_SKIP_BINK`…）、`GTA6_*`（BootTest）、`XV_SHADER_CODE`（XValkyrie）。

---

## 5. 着色器预编译 / 缓存机制（launcher 的核心 UX 差异点）

1. **为什么需要**：Xbox Series 的 RDNA2 着色器要翻译成 PC 的 DXIL 并在本机驱动上编译。首次翻译 + 首次编译极慢（首版首启约 14 fps，正常后恢复），且**每次换 victory.exe 版本或换显卡驱动都要重做**。
2. **两层缓存**：
   - **翻译缓存**（`shaders`）→ 约 1.3 GB，翻译器变了才失效。
   - **管线库**（`warm`）→ 绑定到“生成它的那块 GPU + 驱动”，驱动变了才失效；约 27,000 条管线、4 MB。
3. **完成标记**：`%LOCALAPPDATA%\victory\warmed`（每版本一个标记）。旧式做法是 `--set VICTORY_WARMUP_RESTART=10`（玩 10 秒重启）。
4. **推荐 launcher 流程**：
   ```
   安装 → victory.exe config（校验路径）
        → victory.exe get-dlss / get-fsr / get-d3d12（按显卡与 OS 决定，Windows 11 不需要 get-d3d12）
        → victory.exe preload --jobs N（一次性，带进度条，可暂停续跑）
        → victory.exe play <game exe> --res ... --dlss ... --framegen N
   维护页：clear-shaders（画面异常/换驱动后）、preload --all（补全量）
   ```
5. **其它实现**：ScarlettPort 用 `scarlett shaders` + `scarlett warm` + `pipeline-cache --seed/--fill`（从游戏自带预编译管线缓存播种，最快）；Marvisak 用 `translate --cache --pipelines`（约 20 分钟/16 线程）；Linox 用 `VICTORY_WARM_CACHE=1` + `translate --jobs 10`；XSEmu/XCL 用 `XCL_PREPARE` / `XCL_PSO_MANIFEST`。
6. **预编译期间的 UI**：`-Preload` 会在 title 自己的启动画面之上盖一个进度窗（步骤、进度、剩余时间、Skip/Esc 跳过），`-Splash <file|URL>` 可换图，`-NoPreloadWindow` 只走控制台。

---

## 6. 必踩的坑

1. **游戏文件必须来自用户自有 dump**（Xbox Series 版 v1.0.2.1，含 `game_scarlett_master.exe` + `shaders.rpf` + `MicrosoftGame.config`）。所有仓库都不含游戏代码/资源；launcher 不得内置或分发。
2. **DMCA / 账号封禁**：14 个 runner 仓库已 404。**不要**在 launcher 里硬编码这些 repo 的下载地址，也不要做镜像自动 fallback。
3. **只支持 build 的仓库占多数**：30 个仓库没有 Release。launcher 若要支持，必须检测 Rust/MSVC/Windows SDK 工具链并在本机编译（耗时且易失败，`blake3` 的 `ml64.exe A1009: line too long` 长路径问题需要 `CARGO_TARGET_DIR=C:\vt`）。
4. **Windows 10 需要 D3D12 Agility SDK**：自带 D3D12 只到 SM 6.5，而翻译后的着色器需要 6.6，否则**黑屏几秒后退出**。`victory.exe get-d3d12` 会取 `D3D12Core.dll`（约 22 MB，nuget.org）放进 exe 旁 `D3D12\`；移动 exe 时必须带着该文件夹。Windows 11 用自己的运行时。
5. **硬件门槛**：Win10/11 x64、AVX2 CPU、**≥32 GB RAM**（世界内约 33 GB commit）、SSD、D3D12 卡且 **SM 6.6 + mesh shader**（GTX 10 系、RX 580 等不支持）。显存 8 GB 需开 `VICTORY_TEXTURE_MIP_DROP` 等省显存开关。
6. **未签名 exe**：所有产物都没有代码签名，SmartScreen 会拦；Windows 11 开 Smart App Control 会**直接阻止且不给 Run anyway**（leonida README 明确提到）。
7. **帧生成分卡**：RTX 40/50 用 DLSS FG（2x–6x）；RTX 20/30 只能 FSR3（最多 2x）或第三方 MFG Unlocker（默认关）；FSR3 需要 DLSS 上采样同时开启。
8. **性能预期极低**：多数分支世界内 1–10 fps，最好的（klbf-lab / ScarlettPort / cool_fox）约 7–22 fps。launcher 的文案不应承诺“流畅”。
9. **victory 系缓存不可跨版本共享**：升级 exe 后必须重新 preload；`VICTORY_CACHE_DIR` 若被多个版本共用需提示用户 `clear-shaders`。
10. **抓取方法备忘**（以后更新调研用，零 GitHub API 配额）：
    - `https://github.com/<o>/<r>/releases.atom` → 200+entries = 有 release，404 = 仓库没了。
    - `https://github.com/<o>/<r>/releases/expanded_assets/<urlencoded-TAG>` → 直接给出 asset 名/大小/sha256/下载链接。
    - zip 内部布局可用 HTTP Range 只取末尾 256 KB 读 ZIP 中央目录（`PK\x01\x02`），无需下载整包。
    - 注意：atom 的 `<title>` 是 release **name**，真 tag 要从 `<link ... /releases/tag/<TAG>>` 取。

---

## 7. 产物文件清单

```
research/
  adapters.json      65 条适配器（schema 按任务要求；family 用 victory/recomp/compat-layer/emulator/research）
  catalog.json       65 条 runner 离线目录（repo/title/status/summary/tags/stars/logo/url）
  notes.md           本文件
  gh-cache/          每仓库 releases.atom + expanded_assets HTML + 解析后的 JSON + 索引
  readmes/           29 份 README 快照（raw.githubusercontent.com）
```
