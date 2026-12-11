# 微信小程序 DevTools CLI 助手

基于 **Node.js 18+ 标准库**的跨平台微信开发者工具 CLI v2 助手，零 npm 依赖，完整覆盖微信开发者工具官方 CLI v2 命令，支持原生方向键菜单与同级产物目录自动发现。

- **零依赖原生方向键交互**：`↑/↓`（或 `j/k`）移动、`Space` 多选、`a` 全选、`i` 反选、`1-9` 数字直达、`Enter` 确认、`Esc`/`q` 返回
- **同级目录自动发现**：把仓库克隆/拷贝为项目根目录下的 `scripts/`（与 `dev/`、`build/` 同级）即可自动识别含 `project.config.json` 的子目录，无需手改项目列表
- **两层清爽菜单 + 常驻项目上下文**：主菜单仅保留 9 个高频入口（支持 `1-9` 一键直达），低频工具收进「更多工具 ▸」二级菜单；同会话缓存 CLI 版本、登录态与云环境 ID
- **完整覆盖微信 CLI v2**：上传、免扫码自动预览（支持手机/PC 与持续监听）、紧凑二维码监听预览、构建 npm、重建文件监听、清除缓存、窗口/进程控制（`open` / `open-other` / `close` / `quit`）、登录管理（`login` / `islogin`）、自动化调试与回放（`auto` / `auto-replay`）、云开发管理（`cloud env` / `cloud functions` 全套，自动发现本地云函数目录）

## 推荐目录布局

```text
<你的小程序项目>/
├── build/          # 自动识别（含 project.config.json）
├── dev/            # 自动识别（含 project.config.json）
└── scripts/        # git clone https://github.com/NietzscheLi/wechat-devtools-cli.git scripts
```

## 启动方式

### 1. 交互模式（推荐）

```powershell
# Windows PowerShell 7
.\scripts\bin\upload-windows.ps1
```

```bash
# macOS / Linux
./scripts/bin/upload-macos.sh
```

主菜单（方向键选择或按 `1-9` 直达）：

1. 上传代码（`upload`，单 AppID 与项目一致时直传原目录，多 AppID 按需建临时副本）
2. 自动预览·免扫码直推（`auto-preview`，支持单次/持续监听推送手机或 PC 微信）
3. 二维码预览·监听变化（`watch-preview`，默认 `--qr-size small` 紧凑二维码）
4. 构建 npm（`build-npm`）
5. 重建文件监听（`reset-fileutils`）
6. 清除工具缓存（`cache`，默认 `compile`）
7. 更多工具 ▸（`open` / `open-other` / `close` / `quit` / `login` / `islogin` / `auto` / `auto-replay` / `cloud`）
8. 切换项目
9. 退出

### 2. 快捷子命令

```powershell
# 高频开发
.\scripts\bin\upload-windows.ps1 upload --profile build --version 2.0.1 --desc "修复视频链接"
.\scripts\bin\upload-windows.ps1 auto-preview --profile dev --auto-preview-type mobile --watch
.\scripts\bin\upload-windows.ps1 preview --profile dev --qr-size small
.\scripts\bin\upload-windows.ps1 build-npm --profile dev --compile-type miniprogram
.\scripts\bin\upload-windows.ps1 reset --profile build
.\scripts\bin\upload-windows.ps1 cache --profile dev --cache-types compile

# 窗口与进程控制
.\scripts\bin\upload-windows.ps1 open --profile dev --pure-simulator
.\scripts\bin\upload-windows.ps1 open-other --other-path .
.\scripts\bin\upload-windows.ps1 close --profile dev
.\scripts\bin\upload-windows.ps1 quit

# 登录与自动化
.\scripts\bin\upload-windows.ps1 islogin
.\scripts\bin\upload-windows.ps1 login --qr-size small
.\scripts\bin\upload-windows.ps1 auto --profile dev --auto-port 9420
.\scripts\bin\upload-windows.ps1 auto-replay --profile dev --replay-all

# 云开发管理
.\scripts\bin\upload-windows.ps1 cloud --cloud-op env-list
.\scripts\bin\upload-windows.ps1 cloud --cloud-op fn-list --env prod-xxx
.\scripts\bin\upload-windows.ps1 cloud --cloud-op fn-deploy --env prod-xxx --names login,pay --remote-npm-install
.\scripts\bin\upload-windows.ps1 cloud --cloud-op fn-inc-deploy --env prod-xxx --names login --file index.js
.\scripts\bin\upload-windows.ps1 cloud --cloud-op fn-download --env prod-xxx --names login --download-path ./cloudfunctions/login
```

所有命令均支持透传全局选项：`--port <port>`、`--lang <zh|en>`、`--debug`、`--dry-run`、`--result-json <path>`，并完全兼容旧版 `--action <...>` 参数。

## 配置说明

默认零配置即可自动发现同级目录；如需自定义微信开发者工具路径或全局默认项，复制 `config/upload.config.example.json` 为 `config/upload.config.json`（已被 `.gitignore` 忽略）。

## 测试

无需安装依赖，在仓库根目录运行：

```bash
node --test test/*.test.mjs
```
