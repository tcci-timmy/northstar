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

### 安裝/同步 Northstar skill（給 Codex/OpenCode/Pi）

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

### Step I — Pi managed workflow-v3

目前 workflow-v3 的 production host 是 Pi。Northstar 保留 lifecycle、task DAG、barrier、exception policy 與 release authority；Pi root 負責分解任務、判讀 child 結果與提出 structured decision，Pi child 負責實際工作。Codex/OpenCode 仍使用 workflow-v2，直到各自通過 managed-agent capability contract。

先確認 consumer config 已是 Pi managed workflow：

```bash
npm run skill:render-config -- --cwd /path/to/consumer-repo --json
npm run skill:doctor -- --config /path/to/consumer-repo/.northstar.yaml --require-ready
```

`doctor` 必須顯示 `runtime.host_adapter=pi`、workflow version `3.0`、`runtime.managed_agents.enabled=true` 以及六項 managed capability。執行前先用 `inspect` 確認 issue、stage root、task、child run、barrier 和 next action：

```bash
npm run northstar -- inspect --config /path/to/consumer-repo/.northstar.yaml --issue <ISSUE_NUMBER> --json
npm run northstar -- watch --config /path/to/consumer-repo/.northstar.yaml --max-cycles 3600 --interval-ms 1000 --log json
```

verification fail 會回到原 implementation root；同 owner correction 會 resume 原 child；reverification 會 resume 原 verifier root。若 session 遺失或損壞，runtime 會保留舊 run/artifact 並依 exception policy 建立 replacement session。`quarantine` 會由 production CLI 觸發 managed tree cancellation，確認 Pi descendants abort settled 後才進入 terminal state。

完整真實 qualification 只接受 real GitHub issues、real Pi model/session files、real git worktrees、real SQLite；不使用 fake、mock、smoke、fixture 或 seed。未取得 operator 的立即確認時，gate 只會明確 SKIP：

```bash
npm run test:e2e:full-live:pi-managed
```

確認六個已核准 issue、repo、mutation plan 後才可設定 `NORTHSTAR_LIVE_MUTATION_CONFIRMED=1` 執行。完成後必須保留 issue/PR URL、merge SHA、Pi root/child session ids、SQLite history evidence 與 quarantine evidence。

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
