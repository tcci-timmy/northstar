# Northstar Runtime + Skill 操作手冊

Northstar 是一個 durable control plane，用來協調長流程自動化（目前主力 workflow：`issue_to_pr_release`）。

本 README 提供：
- 安裝需求
- 安裝程序
- 使用手冊
- **consumer repo 從 0 到 1，用 Northstar skill 完成一條龍開發**

---

## 1) 安裝需求

- OS：Linux / macOS / Windows（WSL 亦可）
- Node.js：`>= 22.22.2`
- npm：隨 Node 安裝
- Git + GitHub CLI（`gh`）
- 可用的 host adapter 憑證（至少一種）：
  - Codex
  - OpenCode
  - Pi

> 建議先確認：
>
> ```bash
> node --version
> npm --version
> gh auth status
> ```

---

## 2) 安裝程序（Northstar repo）

```bash
cd /path/to

git clone https://github.com/paulpai0412/northstar.git
cd northstar
npm install
npm test
```

### 2.1 `/northstar-setup` 前的環境設定（必看）

`/northstar-setup` 會檢查 config、GitHub、host adapter、runtime 前置條件。建議先準備以下環境變數。

#### Linux / macOS

```bash
export NORTHSTAR_ROOT=/path/to/northstar
export GITHUB_TOKEN="$(gh auth token)"
# 可選：讓 CLI 預設指向同一個 consumer config
export NORTHSTAR_CONFIG=/path/to/consumer-repo/.northstar.yaml
```

#### Windows PowerShell

```powershell
$env:NORTHSTAR_ROOT = "D:\path\to\northstar"
$env:GITHUB_TOKEN = (gh auth token)
# 可選
$env:NORTHSTAR_CONFIG = "D:\path\to\consumer-repo\.northstar.yaml"
```

補充：
- `.northstar.yaml` 的預設模板已使用 `credentials.github.token_env: GITHUB_TOKEN` 且 `allow_gh_token_fallback: true`。
- 若不想在 shell 長駐 token，可只保留 `gh auth login`；但自動化/服務模式建議仍使用 env file 注入 `GITHUB_TOKEN`。
- 不要把 token 寫進 repo、README、`.northstar.yaml` 或任何 commit。

### 2.2 安裝/同步 Northstar skill（給 Codex/OpenCode/Pi）

```bash
# 同步到全域 skill 位置
npm run skill:sync

# 發佈到各 agent 位置（codex/opencode/pi）
npm run skill:install-agents
```

---

## 3) Consumer repo 一條龍（由無到有）

以下假設你的 consumer repo 路徑為：`/path/to/consumer-repo`。

### Step 0 — 先完成安裝

請先完成第 2 章（安裝 Northstar + 安裝/同步 skill）再進行 setup。

### Step A — 初始化 consumer 設定

在 Northstar repo 執行：

```bash
# 先看草稿
npm run skill:render-config -- --cwd /path/to/consumer-repo --json

# 確認後寫入 .northstar.yaml
npm run skill:render-config -- --cwd /path/to/consumer-repo --write --confirmed
```

### Step B — Doctor 檢查

```bash
npm run skill:doctor -- --config /path/to/consumer-repo/.northstar.yaml --require-ready
```

### Step C — 執行 `/northstar-setup`（建議）

在 consumer repo 開啟 agent 後先執行：

- `/northstar-setup`

它會引導你確認：
- consumer repo 與 `.northstar.yaml` 位置
- `runtime.host_adapter`（codex/opencode/pi）
- GitHub 憑證（`GITHUB_TOKEN` 或 `gh auth` fallback）
- Project viewer 是否啟用

### Step D — 用 skill 做規劃（在 agent 對話中）

在 consumer repo 開啟 agent 後，按階段執行：

- `/northstar-plan`
- `/northstar-grill`
- `/northstar-to-spec`
- `/northstar-to-plan`
- `/northstar-to-issues`

這條流程會把需求拆成可執行 issue 並寫回 GitHub。

### Step E — 執行（watch / 單 issue）

優先用 skill：
- `/northstar-execute`

或 CLI：

```bash
npm run northstar -- watch --config /path/to/consumer-repo/.northstar.yaml --max-cycles 40 --interval-ms 5000 --log pretty
```

### Step F — 觀察 / 驗證 / 放行 release

- 觀察：`/northstar-observe`
- 遇到 `release_pending` 需人工核准時：

```bash
npm run northstar -- release --config /path/to/consumer-repo/.northstar.yaml --issue <ISSUE_NUMBER> --confirmed
```

### Step G — 卡關恢復

- skill：`/northstar-recover`
- 或 CLI：

```bash
npm run northstar -- reconcile --config /path/to/consumer-repo/.northstar.yaml --issue <ISSUE_NUMBER>
npm run northstar -- repair-runtime --config /path/to/consumer-repo/.northstar.yaml
```

### Step H — 收尾報告

- skill：`/northstar-report`
- 搭配 GitHub 交叉驗證：

```bash
gh issue view <ISSUE_NUMBER> --repo <owner/repo>
gh pr view <PR_NUMBER> --repo <owner/repo>
```

---

## 4) 日常操作命令（CLI）

```bash
npm run northstar -- --help
npm run northstar -- inspect --config /path/to/consumer/.northstar.yaml --issue 15 --json
npm run northstar -- start --config /path/to/consumer/.northstar.yaml --issue 15
npm run northstar -- reconcile --config /path/to/consumer/.northstar.yaml --issue 15
npm run northstar -- retry-sync --config /path/to/consumer/.northstar.yaml --issue 15
npm run northstar -- quarantine --config /path/to/consumer/.northstar.yaml --issue 15 --reason "operator pause"
npm run northstar -- resume --config /path/to/consumer/.northstar.yaml --issue 15 --to ready --reason "runtime fixed"
```

---

## 5) 與 pi-web 搭配

- 可在 `pi-web` 的 Northstar board 觀察 lifecycle、issue 細節、事件與操作按鈕。
- 參考：`pi-web` repo 的 `README.northstar-suite.md`。

---

## 6) 注意事項

- 所有 consumer 操作都要帶明確 `--config /path/to/consumer/.northstar.yaml`。
- 讓 worker 負責實作、驗證、PR、merge、cleanup；operator 負責監控、批准、恢復。
- 生產操作前請先 `skill:doctor`，並確認憑證與 GitHub 權限完整。
