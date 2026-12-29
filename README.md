# ntfy-Notifier

Windows 系统托盘 / Android 常驻通知工具，订阅 ntfy 消息并弹出系统通知。

当前版本基于 **Tauri 2 + Rust + 原生 HTML/CSS/JS**，数据继续保存在 `%APPDATA%\ntfy-notifier\` 下，与早期版本兼容。

## 功能

- 系统托盘常驻，关闭窗口隐藏到托盘（Windows）
- 托盘菜单：左键/右键均可呼出，双击托盘图标直接打开推送页（Windows）
- 单主窗口：推送 / 规则 / 设置 / 关于
- SSE 实时订阅，无轮询延迟
- Windows Toast 系统通知；Android 前台服务常驻通知栏
- Android 通知栏常驻"最新推送"，每条新消息高优先级提醒（声音/震动）
- 验证码"一键输入"：通知栏"复制验证码"按钮 + 收到验证码自动复制到剪贴板（由"规则"页驱动）
- 推送历史：SQLite 本地保存最近 1000 条，表格支持拖动列排序、调整列宽并记忆
- 可配置验证码规则：关键词、位数、匹配模式、优先级、启用状态
- 明/暗主题：跟随系统或手动切换
- 开机自启（Windows 注册表 / Android Boot 广播）、单实例运行（Windows）
- 密码使用 Windows DPAPI 加密后保存
- Android 窄屏适配：竖屏/窄屏自动切换底部导航栏，自动避让状态栏与手势条安全区，推送历史表格可横向滑动

## 下载

发布版可在 GitHub Releases 页面获取：

<https://github.com/a01lu01/ntfy-notifier/releases>

**当前发布版为 `v1.1.10`**，包含以下附件：

- `ntfy-notifier.exe`：Windows 便携版，直接运行
- `ntfy-Notifier_1.1.10_x64-setup.exe`：Windows NSIS 安装包
- `ntfy-Notifier_1.1.10_universal.apk`：Android 通用 APK（含全 ABI）

> **Android 安装说明**：当前发布版 APK 使用项目默认的 debug 签名，首次安装时系统可能会提示"未知来源"；如未来切换为正式签名版本，升级前需先备份配置并卸载旧版。

如需从源码自行构建，请参考下方「开发环境」「打包」与「Android 构建」章节。

## 快速上手与 ntfy 服务端部署

ntfy-Notifier 是 [ntfy](https://ntfy.sh/) 的客户端，使用前需要准备一个可访问的 ntfy 服务端。

### 1. 选择或部署 ntfy 服务端

#### 方式 A：使用官方公共服务（仅适合快速体验）

直接将客户端「服务器地址」填为 `https://ntfy.sh`，主题填一个足够长且随机的名称（如 `my-alerts-9f3a8c2e`），用户名与密码留空即可体验。

> **隐私提醒**：官方公共服务默认无需鉴权，任何人只要知道主题名即可订阅或发送消息。**如需接收短信验证码或个人敏感通知，强烈建议采用下方方式 B 自建带鉴权的私有服务端。**

#### 方式 B：自建私有 ntfy 服务端（推荐）

以下以域名 `https://ntfy.example.com` 为例，开启强制鉴权与 HTTPS。

**① 准备服务端配置文件 `server.yml`**

```yaml
listen-http: "127.0.0.1:8080"
base-url: "https://ntfy.example.com"
auth-file: "/etc/ntfy/auth.db"
auth-default-access: "deny"
```

- `listen-http` 仅监听本机回环地址，由反向代理统一提供 HTTPS 接入。
- `auth-default-access: "deny"` 禁止匿名读写，所有订阅与推送都必须通过账号验证。

**② 启动 ntfy 服务（任选一种）**

- **Docker Compose（推荐）**：

  ```yaml
  services:
    ntfy:
      image: binwiederhier/ntfy:latest
      command: serve
      restart: unless-stopped
      ports:
        - "127.0.0.1:8080:8080"
      volumes:
        - ./server.yml:/etc/ntfy/server.yml:ro
        - ./ntfy-data:/etc/ntfy
  ```

  启动后创建账号（按提示设置密码）：

  ```bash
  docker compose up -d
  docker compose exec ntfy ntfy user add --role=admin myuser
  ```

- **Linux 宿主机安装（Debian / Ubuntu）**：

  按 [ntfy 官方安装文档](https://docs.ntfy.sh/install/) 安装软件包后，将上述配置写入 `/etc/ntfy/server.yml`，启动服务并创建账号：

  ```bash
  sudo systemctl enable --now ntfy
  sudo ntfy user add --role=admin myuser
  # 建议收紧凭据库与配置文件权限
  sudo chmod 600 /etc/ntfy/auth.db /etc/ntfy/server.yml
  ```

  > 如果只想给客户端授予单个主题的读写权限，可创建普通用户并授权：`ntfy user add myuser` 后执行 `ntfy access myuser your-topic rw`。

**③ 配置 HTTPS 反向代理（以 Caddy 为例）**

将域名 DNS 解析指向服务器后，在 `/etc/caddy/Caddyfile` 中添加：

```caddyfile
ntfy.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

重载 Caddy 即可自动签发并续期 Let's Encrypt TLS 证书：

```bash
sudo systemctl reload caddy
```

### 2. 配置客户端

首次运行 ntfy-Notifier 后，打开「设置」页填写连接信息并保存：

| 字段 | 说明 |
| --- | --- |
| 服务器地址 | ntfy 服务器地址，推荐使用 `https://`（如 `https://ntfy.example.com`） |
| 用户名 | ntfy 用户名（自建开启鉴权时必填；公共服务留空） |
| 密码 | ntfy 密码（自建开启鉴权时必填；公共服务留空） |
| 主题 | 订阅的话题名，如 `your-topic`（仅允许字母、数字、`-`、`_`，最长 64 字符） |
| 允许远程不安全 HTTP | 默认关闭；仅在不具备 HTTPS 的内网/测试场景按需开启 |
| 界面主题 | 跟随系统 / 浅色 / 深色 |
| 开机自启 | 是否随 Windows / Android 开机启动 |
| 自动复制验证码 | 命中「规则」页条件时，自动将验证码复制到剪贴板 |

Windows 端托盘图标变为**绿色**（或 Android 常驻通知显示"正在接收推送"），即表示 SSE 长连接已建立。

### 3. 发送测试消息验证

在任意终端执行以下命令，验证推送提醒与验证码自动复制是否生效：

```bash
# 自建带鉴权服务
curl -u "myuser:your-password" \
  -H "Title: 测试通知" \
  -d "您的验证码是 123456，5分钟内有效" \
  https://ntfy.example.com/your-topic

# 如使用官方公共服务体验（无需 -u）
curl -H "Title: 测试通知" \
  -d "您的验证码是 123456，5分钟内有效" \
  https://ntfy.sh/your-random-topic-name
```

正常情况下客户端会立即弹出系统通知，推送页新增一条记录；若开启了"自动复制验证码"，`123456` 会同时写入剪贴板。

### 4. 常见消息上游与保活建议

- **手机短信转发（验证码同步）**：
  - **iOS**：使用系统「快捷指令」→「自动化」→「信息」（包含"验证码"等关键词）→ 执行「获取 URL 内容」（方法 `POST`，URL 为 `https://ntfy.example.com/your-topic`，请求体为短信内容，请求头添加 `Authorization: Basic <base64(用户名:密码)>`）。
  - **Android**：使用支持 Webhook 的短信转发工具，按同样格式向上述 URL 发送 `POST` 请求。
  - **脚本与监控告警**：任何支持 HTTP POST 的工具（`curl`、GitHub Actions、服务器监控等）均可直接推送。
- **Android 后台保活设置**：
  - 首次启动授予通知权限；
  - 在系统应用设置中关闭本应用的**电池优化 / 省电限制**，并允许**自启动**与**后台运行**（国产定制 ROM 尤为重要），以确保常驻前台服务不被系统回收。

### 数据目录

Windows 数据文件位于 `%APPDATA%\ntfy-notifier\`：

| 文件 | 用途 |
| --- | --- |
| `config.json` | 配置，密码以 Windows DPAPI 加密保存 |
| `preferences.json` | 界面主题偏好（与 `config.json` 分开存储） |
| `history.db` | SQLite 推送历史（最近 1000 条） |
| `ui_state.json` | 表格列顺序与列宽记忆 |
| `rules.json` | 验证码规则（关键词、位数、匹配模式、优先级） |
| `app.ico` | 通知图标，运行时自动生成 |

> 密码加密依赖 Windows DPAPI，与当前 Windows 用户绑定。直接拷贝 `config.json` 到其他电脑无法解密，需在新机器上重新填写密码。Android 端数据位于应用私有目录，凭据使用 Android Keystore 加密保存。

## 开发环境

- Windows 10/11（系统自带 WebView2）
- Node.js 20+
- Rust stable（含 Cargo）

### Android 额外要求

- JDK 17+（如 Temurin 21）
- Android SDK / NDK（`ANDROID_HOME` 环境变量指向 SDK；需要 platform-tools、platforms;android-36、build-tools;36.0.0、NDK 27）
- rustup 安卓目标：

```powershell
rustup target add aarch64-linux-android x86_64-linux-android
```

- `src-tauri/gen/android/` 已提交并包含定制 Kotlin 通知服务；不要重新运行 `tauri android init` 覆盖它
- Windows 下需要开启"开发者模式"（Tauri CLI 需创建符号链接）
- 构建/联网受限时，可为 Gradle 配置代理（写入 `%USERPROFILE%\.gradle\gradle.properties`）：

```properties
systemProp.http.proxyHost=127.0.0.1
systemProp.http.proxyPort=7897
systemProp.https.proxyHost=127.0.0.1
systemProp.https.proxyPort=7897
```

## 开发运行

```powershell
cd tauri
npm install
npm run tauri dev
```

## 打包

```powershell
cd tauri
npm run tauri build
```

产物：

- 便携版：`tauri/src-tauri/target/release/ntfy-notifier.exe`
- 安装包：`tauri/src-tauri/target/release/bundle/nsis/ntfy-Notifier_1.1.10_x64-setup.exe`

## Android 构建

```powershell
cd tauri
# 调试 APK（x86_64，配合模拟器；--no-default-features 关闭桌面专用特性）
.\node_modules\.bin\tauri.cmd android build --debug -t x86_64 -- --no-default-features
# 全 ABI 发布版
.\node_modules\.bin\tauri.cmd android build -- --no-default-features
```

产物：

- 调试 APK：`tauri/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
- 发布 APK：`tauri/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`
- 发布 AAB：`tauri/src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab`

通知小图标的替换、干净构建与 APK 成品检查见 [`docs/android-notification-icons.md`](docs/android-notification-icons.md)。

在真机上安装调试：

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r "tauri/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk"
```

Android 端说明：

- 首次启动会请求通知权限；随后启动前台服务，通知栏常驻"最新推送"（不可滑掉），每条新消息额外弹出高优先级提醒。
- 通知仅使用左侧小图标，不设置会占用通知右侧空间的大图标。
- Android 14+ 使用声明了具体用途的 `specialUse` 前台服务，避免 Android 15+ 对 `dataSync` 类型施加的 6 小时运行上限；如上架 Google Play，需在 Play Console 申报此前台服务用途。
- 验证码由"规则"页匹配：命中时通知上出现"复制验证码"按钮，开启"自动复制验证码"（设置页）时自动写入剪贴板，配合输入法剪贴板栏实现一键输入。
- 数据目录为应用私有目录（`app.path().app_data_dir()`），包含 `config.json`、`history.db`、`ui_state.json`、`rules.json`。
- Android 端"开机自启"由 Boot 广播接收器实现（需系统允许自启动）。
- 当前 `gen/android/app/build.gradle.kts` 中 `release` 构建类型默认复用 `debug` 签名；如需上架应用商店或独立正式分发，请替换为自己的 release signingConfig。

## 测试

```powershell
# 前端单元测试
cd tauri
npm test

# 后端 Rust 测试
cd tauri/src-tauri
cargo test
```

CI 还会额外强制检查格式与 Clippy 告警，建议推送前本地先跑一遍：

```powershell
cd tauri/src-tauri
cargo fmt --all -- --check
cargo clippy --all-targets --all-features --locked -- -D warnings
```

## 项目结构

```text
ntfy-notifier/
├── tauri/
│   ├── src/                  # 前端：HTML/CSS/JS
│   │   ├── main.js           # 页面编排与全部 UI 逻辑
│   │   ├── rules-model.js    # 验证码规则前端模型
│   │   ├── table-model.js    # 表格列排序/调宽模型
│   │   ├── history-poller.js # 移动端历史轮询
│   │   ├── settings-model.js # 设置页数据模型与校验
│   │   └── styles.css        # 样式与主题变量
│   ├── public/assets/fonts/  # 打包使用的字体
│   ├── tests/                # 前端单元测试
│   ├── src-tauri/            # Rust 后端与打包配置
│   │   ├── src/              # 配置、订阅、历史、规则、通知等模块
│   │   │   ├── subscription.rs   # 订阅状态机、退避重连
│   │   │   ├── sse.rs            # SSE 帧解码
│   │   │   ├── history.rs        # SQLite 历史与订阅游标
│   │   │   ├── rules.rs          # 验证码规则匹配/持久化
│   │   │   ├── startup.rs        # Windows 开机自启与快捷方式
│   │   │   ├── notify_mobile.rs  # 安卓通知插件（Rust 端）
│   │   │   └── appdata.rs        # 跨平台数据目录
│   │   ├── gen/android/      # Android 工程（Kotlin 插件/前台服务）
│   │   └── tauri.conf.json   # 窗口与打包配置
│   └── package.json
├── docs/
│   ├── android-notification-icons.md # Android 通知图标与干净打包指南
│   └── ui-design.md          # 界面设计规格（字体/颜色/尺寸）
└── README.md
```

> 版本号需在 `tauri/package.json`、`tauri/src-tauri/Cargo.toml`、`tauri/src-tauri/tauri.conf.json` 三处保持同步。

## 历史说明

仓库根目录下的 `src/`、`tests/` 等为早期 Python 版代码，仅作历史保留，当前版本不再维护。旧文档已随 Tauri 版落地移除，当前设计规格见 `docs/ui-design.md`。
