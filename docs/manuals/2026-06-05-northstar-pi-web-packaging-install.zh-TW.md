# Northstar + pi-web 打包與跨機安裝手冊

日期：2026-06-05

本手冊說明如何將本機的 `~/apps/northstar` 與 `~/apps/pi-web` 搬到另一台機器安裝。目標是讓新機器可以：

- 執行 Northstar CLI / watch。
- 從 consumer repo 的 `.northstar.yaml` 推進 issue。
- 啟動 `pi-web` 並顯示 Northstar board。
- 保留乾淨的版控與 credentials 邊界，不把 token、runtime DB、worktree、session log 打包進去。

## 建議安裝拓樸

目標機器建議使用同樣的 sibling layout：

```text
~/apps/
  northstar/
  pi-web/
  <consumer-repo>/
```

`pi-web` 的 Northstar board 目前透過 `lib/northstar/local-api-loader.js` 直接載入 `../../../northstar/...` 的 Northstar source。也就是說，`pi-web` 與 `northstar` 最好放在同一層目錄。若安裝路徑不同，需同步修改 `~/apps/pi-web/lib/northstar/local-api-loader.js` 的 Northstar source path。

## 不要打包的內容

以下內容不可放入安裝包：

- `node_modules/`
- `.git/`
- `.env`、`.env.*`
- `.northstar/runtime/`
- Northstar worktree：`.northstar/runtime/worktrees/`
- Northstar sync worktree：`.northstar/runtime/sync-worktrees/`
- SQLite runtime DB：例如 `.northstar/runtime/control-plane.sqlite3`
- GitHub token、SDK credentials、agent session secrets
- 大量 agent session logs，除非是明確要做除錯封存

跨機安裝時應在目標機器重新 `npm install`，並在目標使用者帳號下重新設定 `gh`、Codex、Pi、OpenCode 等 host credentials。

## 目標機器前置需求

Linux / macOS：

```bash
node --version
npm --version
git --version
gh --version
```

需要：

- Node.js `>=22.22.2`
- npm
- git
- GitHub CLI `gh`
- 可以連 GitHub 與 npm registry 的網路
- 若使用 Pi host adapter，目標使用者需完成 Pi / pi-agent 所需的本機 credentials 設定
- 若使用 Codex / OpenCode host adapter，目標使用者需完成對應 SDK 的 credentials 設定

Windows：

- Node.js `>=22.22.2`
- Git for Windows
- GitHub CLI `gh`
- PowerShell 7+
- 建議仍用 `C:\Users\<user>\apps\northstar`、`C:\Users\<user>\apps\pi-web`、`C:\Users\<user>\apps\<consumer-repo>` 這種 sibling layout

## 打包方式 A：使用 Git clone

這是最建議的方式。source 機器先確認兩個 repo 的修改都已 commit / push，目標機器直接 clone。

目標機器：

```bash
mkdir -p ~/apps
git clone https://github.com/paulpai0412/northstar.git ~/apps/northstar
git clone https://github.com/paulpai0412/pi-web.git ~/apps/pi-web
```

安裝 Northstar：

```bash
cd ~/apps/northstar
npm install
node --run northstar -- --help
```

安裝 pi-web：

```bash
cd ~/apps/pi-web
npm install
npm run build
```

## 打包方式 B：離線 tarball

若目標機器不能直接 clone，source 機器可從目前 commit 建立乾淨 tarball。這種方式只封裝 Git tracked files，不會帶入 `.git`、`node_modules` 或 runtime 檔案。

source 機器：

```bash
mkdir -p ~/dist/northstar-bundle
git -C ~/apps/northstar archive --format=tar --prefix=northstar/ HEAD | tar -C ~/dist/northstar-bundle -xf -
git -C ~/apps/pi-web archive --format=tar --prefix=pi-web/ HEAD | tar -C ~/dist/northstar-bundle -xf -
tar -C ~/dist -czf northstar-pi-web-20260605.tar.gz northstar-bundle
```

將 `~/dist/northstar-pi-web-20260605.tar.gz` 複製到目標機器。

目標機器：

```bash
mkdir -p ~/apps
tar -C ~/apps -xzf northstar-pi-web-20260605.tar.gz
mv ~/apps/northstar-bundle/northstar ~/apps/northstar
mv ~/apps/northstar-bundle/pi-web ~/apps/pi-web
rmdir ~/apps/northstar-bundle
```

接著照 Git clone 安裝方式執行：

```bash
cd ~/apps/northstar
npm install
node --run northstar -- --help

cd ~/apps/pi-web
npm install
npm run build
```

## consumer repo 搬移

每個被 Northstar 管理的 consumer repo 應該獨立 clone 或搬移。不要搬 `.northstar/runtime/`。

目標機器：

```bash
mkdir -p ~/apps
git clone https://github.com/<owner>/<consumer-repo>.git ~/apps/<consumer-repo>
```

確認 consumer repo 內有：

```text
.northstar.yaml
.northstar/workflows/issue-to-pr-release.yaml
```

若 `.northstar.yaml` 內有絕對路徑，搬到新機器後必須更新：

```yaml
project:
  root: /home/<user>/apps/<consumer-repo>

workflow:
  path: .northstar/workflows/issue-to-pr-release.yaml
```

`github.repo`、`git.base_branch`、`runtime.host_adapter`、`runtime.auto_release`、`credentials` 也要確認符合目標機器與目標 repo。

建議 credentials 設定：

```yaml
credentials:
  github:
    token_env: GITHUB_TOKEN
    allow_gh_token_fallback: true
  host_sdk:
    codex:
      mode: sdk_default
    pi:
      mode: sdk_default
    opencode:
      mode: sdk_default
```

## GitHub credentials

互動式 shell 可用：

```bash
gh auth login
gh auth status
export GITHUB_TOKEN="$(gh auth token)"
```

systemd service 不一定能讀到互動式 shell 的 environment。建議建立一個只放在目標機器的 env file：

```bash
mkdir -p ~/.config/northstar
chmod 700 ~/.config/northstar
printf 'GITHUB_TOKEN=%s\n' "$(gh auth token)" > ~/.config/northstar/northstar.env
chmod 600 ~/.config/northstar/northstar.env
```

不要把 `~/.config/northstar/northstar.env` commit 或打包。

## 安裝 Northstar skill / agent 指令

目標機器完成 `npm install` 後，可安裝 Northstar skill 到本機 agent 環境：

```bash
cd ~/apps/northstar
npm run skill:install-agents
npm run skill:doctor
```

若只要檢查某個 consumer repo：

```bash
cd ~/apps/northstar
npm run skill:doctor -- --config ~/apps/<consumer-repo>/.northstar.yaml --require-ready
```

## 手動啟動 Northstar watch

Linux / macOS：

```bash
cd ~/apps/<consumer-repo>
NORTHSTAR_ROOT=$HOME/apps/northstar $HOME/apps/northstar/scripts/northstar-watch-here.sh
```

Windows PowerShell：

```powershell
cd C:\Users\<user>\apps\<consumer-repo>
$env:NORTHSTAR_ROOT = "C:\Users\<user>\apps\northstar"
& "$env:NORTHSTAR_ROOT\scripts\northstar-watch-here.ps1"
```

watch runner 會從目前所在 consumer repo 找 `.northstar.yaml`，並輸出適合人看的 pretty log 與定期 issue summary。若要調整 summary interval，可在支援的 shell wrapper 或底層 CLI 參數中設定。

## Linux systemd user service：Northstar watch

建議每個 consumer repo 建一個 service。範例檔案：

```text
~/.config/systemd/user/northstar-watch-<consumer-repo>.service
```

內容：

```ini
[Unit]
Description=Northstar watch for <consumer-repo>
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/apps/<consumer-repo>
Environment=HOME=%h
Environment=NORTHSTAR_ROOT=%h/apps/northstar
Environment=NORTHSTAR_WATCH_LOG=pretty
Environment=NORTHSTAR_WATCH_SUMMARY_INTERVAL=30
EnvironmentFile=-%h/.config/northstar/northstar.env
ExecStart=%h/apps/northstar/scripts/northstar-watch-here.sh
Restart=on-failure
RestartSec=10
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
```

啟動：

```bash
systemctl --user daemon-reload
systemctl --user enable --now northstar-watch-<consumer-repo>.service
journalctl --user -u northstar-watch-<consumer-repo>.service -f
```

若需要登出後仍持續執行：

```bash
loginctl enable-linger "$USER"
```

## 啟動 pi-web

開發模式：

```bash
cd ~/apps/pi-web
npm run dev
```

預設 dev port 是 `3030`。

production 模式：

```bash
cd ~/apps/pi-web
npm run build
NORTHSTAR_CONFIG=$HOME/apps/<consumer-repo>/.northstar.yaml npm run start
```

預設 production port 是 `30141`，開啟：

```text
http://localhost:30141
```

`NORTHSTAR_CONFIG` 可指定預設 Northstar board 使用的 consumer repo config。UI request 也可透過 `?config=<cwd>/.northstar.yaml` 選擇不同 workspace。

## Linux systemd user service：pi-web

範例檔案：

```text
~/.config/systemd/user/pi-web.service
```

內容：

```ini
[Unit]
Description=pi-web with Northstar dashboard
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/apps/pi-web
Environment=HOME=%h
Environment=PORT=30141
Environment=NORTHSTAR_CONFIG=%h/apps/<consumer-repo>/.northstar.yaml
ExecStart=/usr/bin/env bash -lc 'npm run start'
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
```

啟動：

```bash
systemctl --user daemon-reload
systemctl --user enable --now pi-web.service
journalctl --user -u pi-web.service -f
```

## 安裝後驗證清單

在目標機器依序檢查：

```bash
node --version
gh auth status
```

Northstar：

```bash
cd ~/apps/northstar
npm install
node --run northstar -- --help
npm run skill:doctor -- --config ~/apps/<consumer-repo>/.northstar.yaml --require-ready
```

consumer repo：

```bash
cd ~/apps/<consumer-repo>
git status --short
test -f .northstar.yaml
test -f .northstar/workflows/issue-to-pr-release.yaml
```

pi-web：

```bash
cd ~/apps/pi-web
npm install
npm run build
NORTHSTAR_CONFIG=$HOME/apps/<consumer-repo>/.northstar.yaml npm run start
```

Northstar watch：

```bash
cd ~/apps/<consumer-repo>
NORTHSTAR_ROOT=$HOME/apps/northstar $HOME/apps/northstar/scripts/northstar-watch-here.sh
```

## 常見問題

### pi-web 看不到 Northstar board 資料

先檢查：

```bash
test -d ~/apps/northstar
test -f ~/apps/pi-web/lib/northstar/local-api-loader.js
test -f ~/apps/<consumer-repo>/.northstar.yaml
```

若 `pi-web` 與 `northstar` 不是 sibling layout，更新 `~/apps/pi-web/lib/northstar/local-api-loader.js` 的 Northstar source path。

### Northstar doctor 顯示 GitHub credential missing

互動式執行：

```bash
gh auth login
export GITHUB_TOKEN="$(gh auth token)"
```

systemd 執行：

```bash
cat ~/.config/northstar/northstar.env
systemctl --user restart northstar-watch-<consumer-repo>.service
```

### 搬移後 project root 不正確

修改 consumer repo 的 `.northstar.yaml`：

```yaml
project:
  root: /absolute/path/to/target/consumer-repo
```

不要沿用 source 機器的絕對路徑。

### 不要讓 root checkout 卡住 release

Northstar 的 release flow 不應依賴 operator 正在使用的 consumer repo root checkout。需要最新 main 時，應使用 `.northstar/runtime/sync-worktrees/main` 這類 sync worktree。跨機搬移時不要打包這些 sync worktree，讓目標機器重新建立。

### watch 重複啟動

優先用 service manager 管控單一 process：

```bash
systemctl --user status northstar-watch-<consumer-repo>.service
```

若是手動啟動，先確認沒有既有 watch process。不要直接刪除 fresh lock；先看 log 與 process 狀態。

## 升級流程

若使用 Git clone：

```bash
cd ~/apps/northstar
git pull --ff-only
npm install

cd ~/apps/pi-web
git pull --ff-only
npm install
npm run build
```

升級後重新啟動 service：

```bash
systemctl --user restart northstar-watch-<consumer-repo>.service
systemctl --user restart pi-web.service
```

若使用 tarball，請在 source 機器重新從 committed HEAD 產生 tarball，再在目標機器覆蓋安裝。覆蓋前先停止 service，並保留目標機器自己的 credentials 與 consumer repo `.northstar.yaml`。
