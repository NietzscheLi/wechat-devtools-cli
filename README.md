# 微信小程序 DevTools CLI 助手

基于 **Node.js 18+ 标准库**的跨平台微信开发者工具 CLI 助手，零 npm 依赖，支持方向键菜单、同级产物目录自动发现、上传、自动预览、重建文件监听与清除缓存。

- **零依赖原生方向键交互**：`↑/↓`（或 `j/k`）移动、`Space` 多选、`a` 全选、`i` 反选、`1-9` 数字直达、`Enter` 确认、`Esc`/`q` 返回
- **同级目录自动发现**：把 `scripts/` 放在项目根目录（与 `dev/`、`build/` 同级）即可自动识别所有含 `project.config.json` 的子目录，无需手改项目列表
- **先锁项目、常驻上下文**：单项目自动锁定，多项目选定后常驻顶部，连续执行多项操作免重复选项目，会话内缓存 CLI 版本与登录态
- **按需临时副本**：目标 AppID 与项目自身一致时直接上传原目录；仅在改写/多 AppID 上传时才创建、关闭并清理临时副本

## 推荐目录布局

```text
<你的小程序项目>/
├── build/          # 自动识别（含 project.config.json）
├── dev/            # 自动识别（含 project.config.json）
└── scripts/        # 直接拷贝整个目录即可使用
    ├── bin/
    │   ├── wechat-devtools.mjs
    │   ├── upload-windows.ps1
    │   └── upload-macos.sh
    ├── config/
    │   ├── upload.config.json
    │   ├── upload.config.example.json
    │   └── upload.config.schema.json
    ├── src/
    └── test/
```

## 启动方式

### 1. 交互模式（推荐）

Windows PowerShell 7：

```powershell
.\scripts\bin\upload-windows.ps1
```

macOS / Linux：

```bash
./scripts/bin/upload-macos.sh
```

或直接用 Node.js：

```bash
node scripts/bin/wechat-devtools.mjs
```

### 2. 快捷子命令

```powershell
# 上传代码
.\scripts\bin\upload-windows.ps1 upload
.\scripts\bin\upload-windows.ps1 upload --profile build --version 2.0.1 --desc "修复视频链接"

# 自动预览（监听构建产物目录变化）
.\scripts\bin\upload-windows.ps1 preview --profile dev

# 重建文件监听
.\scripts\bin\upload-windows.ps1 reset --profile build

# 清除编译缓存
.\scripts\bin\upload-windows.ps1 cache --profile dev --cache-types compile
```

同时完全兼容旧版 `--action <upload|watch-preview|reset-fileutils|cache>` 与 `--result-json` / `--dry-run` 等 CI 参数。

## 配置说明

默认无需在 `config/upload.config.json` 中手动填写 `projects`，工具会自动扫描 `scripts/` 上一级目录中的小程序产物目录。

仅当需要自定义微信开发者工具路径、默认版本号模板或单项目多 AppID 批量上传时，按需编辑 `config/upload.config.json`：

```json
{
  "$schema": "./upload.config.schema.json",
  "configVersion": 1,
  "minimumCliVersion": "1.06.0",
  "cliPath": {
    "windows": "D:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat",
    "macos": "/Applications/wechatwebdevtools.app/Contents/MacOS/cli"
  },
  "projects": [],
  "defaults": {
    "action": "upload",
    "description": "miniprogram update",
    "versionTemplate": "{packageVersion}{separator}{date}-{time}",
    "loginPolicy": "remote-only",
    "cacheTypes": ["compile"]
  }
}
```

- `loginPolicy` 默认为 `remote-only`：仅 `upload` 和 `watch-preview` 检测登录，`reset-fileutils` 与 `cache` 直接执行。
- `projects` 可留空；若对某个同级目录补充了自定义 `name` 或多 `appids`，会按路径自动合并覆写。

## 测试

无需安装依赖，在项目根目录运行：

```bash
node --test scripts/test/*.test.mjs
```
