# <img src="app/icon.svg" width="32" height="32" alt="Orkestra Studio" align="absmiddle" /> Orkestra Studio

Orkestra Studio is a local app for macOS and Windows 10/11 where you chat with AI managers, assign coding tasks inside a project folder, and follow progress and usage in one place. No accounts or credentials are included.

![Orkestra Studio New chat screen showing the sidebar, message box, project folder selector, model picker, and access menu](docs/screenshots/home.png)

Screenshots show the real Studio interface with fictional sample data.

## Get started

**1. Install prerequisites**

| Requirement | macOS | Windows |
|---|---|---|
| [Node.js 24 LTS](https://nodejs.org/) (includes npm) | Required | Required |
| [Git](https://git-scm.com/downloads) | Required | Required |
| [Python 3.11+](https://www.python.org/downloads/) | Optional (Opus workers and lessons) | Optional (tick **Add python.exe to PATH**) |

**2. Download the app**

```bash
git clone https://github.com/efearpaci/orkestra-studio.git
```

You can also click **Code** then **Download ZIP** on GitHub and unzip the folder.

**3. Start Studio**

- **macOS** Open the `orkestra-studio` folder and double-click **`Start Studio.command`**. If macOS blocks it, right-click the file, choose **Open**, and confirm **Open**.
- **Windows** Open the `orkestra-studio` folder and double-click **`Start Studio.bat`**. If SmartScreen appears, choose **More info** and then **Run anyway**.

The first launch installs dependencies, adds any missing Orkestra helpers, and builds the app. Later starts are faster. Your browser opens [http://127.0.0.1:4317](http://127.0.0.1:4317) automatically. Keep the terminal window open while using Studio, and close it or press `Ctrl+C` to stop.

<details>
<summary>Prefer the terminal?</summary>

```bash
cd orkestra-studio
node setup/start.mjs
```

This works in macOS Terminal and Windows PowerShell or Command Prompt.
</details>

**4. Connect a provider**

You can look around Studio without signing in. To send a chat or run workers, install and sign in to at least one provider CLI using the steps in [Provider setup](#provider-setup).

**5. Choose a project folder and send your first message**

In **New chat**, pick a project folder below the message box (or choose **Browse folder…** to add one on your computer). A project folder and a connected manager are both required before you can send. Choose **Read only** to ask questions without edits, or **Edit + workers** when you want changes or worker proposals.

Try a first message like this.

> Read this project folder, explain what the main files do, and suggest a small plan for improving error handling.

Press **Enter** to send or **Shift+Enter** to add a new line.

## Continue a chat

![Orkestra Studio active conversation showing a fictional Billing retries plan chat, collapsed actions, a code block, sidebar history, and the bottom reply box](docs/screenshots/chat.png)

Select any past chat from the left sidebar (grouped by project, with pinned chats at the top) or press **Cmd+K** / **Ctrl+K** to open **Search**. Each chat keeps its conversation history locally. You can pin, rename, or delete a chat from its menu, expand or collapse action groups in replies, and switch model or effort for your next message.

- **Read only** lets the manager read files and answer questions without making edits or proposing workers.
- **Edit + workers** lets the manager edit project files and propose Helium or Opus workers where supported. Helium work uses the Orkestra engine by default.
- **Full auto** runs commands without asking and should only be used in trusted folders. Studio does not default to **Full auto**, and resets it after starting a new chat so future chats do not inherit it by accident.
- The **+** menu offers **Insert handoff** to add a sanitized, fingerprinted summary of the project's tasks and recent runs without copying raw logs or paths (validation evidence in a handoff is labeled as potentially stale). It also offers **Propose Helium task**, which prepares a message starting with `/dispatch `.
- **`/dispatch ` review** turns a message starting with `/dispatch ` into a proposal card for one Helium run with its scope, brief, mode, and effort. Nothing runs until you click **Approve & launch Helium**. This shortcut requires **Edit + workers** or **Full auto** access.

## Provider setup

Install and sign in to the CLI for each provider you want to use with your own account.

- **Google Antigravity CLI** runs Helium workers and Gemini managers. Place it at `~/.gemini/bin/agy` on macOS or `%USERPROFILE%\.gemini\bin\agy.exe` on Windows (or anywhere on `PATH`), run `agy login`, and run `agy models` to confirm `gemini-helium-medium` is available.
- **Codex** (optional) populates local usage data and supports Astra manager sessions.
- **Claude Code** (optional) supports Claude managers and Opus 5.5 Medium workers. Run `claude auth login --claudeai` if your subscription includes it. Opus workers require Python and per-run authorization in the launch dialog.

## Workspace features

### Activity and live controls

Open **Activity** in the sidebar to see a live roster grouped by project, including running workers, queued jobs, active managers, connection health (`Live`, `Reconnecting`, `Stale`, or `Disconnected`), elapsed time, and recent activity.

- **Pause dispatch** stops new and queued Studio workers from starting while letting currently running workers finish. Use **Resume dispatch** when you are ready for the queue to continue.
- **Stop** cancels a single running Studio worker or active manager turn after an inline confirmation step. Imported CLI runs are read-only and cannot be stopped from Studio.

### Connecting project folders

Connect a trusted local folder from **New chat**, **Choose folder** on **Activity**, or **Tools** → **Projects**. You can use the in-app folder browser or the native folder picker (safe external folders and mounted volumes are supported with no home-directory restriction, while symlinks, system, hidden, and overlapping folders are blocked), or enter an absolute path manually. Existing folders require explicit confirmation before they are added.

Inside **Choose folder**, you can also select **Or create a new empty workspace inside Studio** if you want to start with a blank folder. On workspace pages, use the project scope menu in the top bar to switch between **All projects**, a single managed folder, or read-only **Imported runs** grouped by project label.

### Push to GitHub

Use **Push to GitHub** on **Activity** (which asks you to pick a connected project when scoped to **All projects**) or per project under **Tools** → **Projects**. Studio previews the `origin` GitHub `owner/repo`, current branch, HEAD short SHA, recent commits to push, and uncommitted change count, then requires fresh confirmation before running a non-force push with your local Git credentials (non-interactive HTTPS or SSH).

- **Commit-first** lets you commit only the files you tick (never secret-like files, Git hooks disabled, nothing staged or committed outside your selection) and then pushes committed `HEAD` to the same remote branch (first push supported). Studio never creates repositories, force-pushes, runs Git hooks, or pushes tags or other refs.
- **Preview and hooks** compare against your local `origin` tracking ref. Run `git fetch` first for the latest remote state. Pushes omit local Git hooks, so use `git push` directly if pre-push checks or Git LFS are required.
- **Safety checks** require the exact repository root, a single GitHub HTTPS or SSH `origin` push URL (no embedded credentials, mirror configs, or multiple push URLs), a non-detached branch, unchanged preview state, and no active Studio runs or manager sessions in that project.

### Runs, task board, and analytics

Open **Tools** in the sidebar to reach the rest of the workspace.

- **Runs** groups worker history by managed project or imported CLI label, putting active groups first. Search by task, project, model, or effort, filter by status, expand or collapse groups, and select a run to inspect its report, events, brief, observed file diff, and retry lineage.
- **Task board** organizes work for managed projects across **Backlog**, **Ready**, **Doing**, and **Done**. Link tasks to worker runs to follow active, failed, or completed status alongside unlinked runs, and launch a worker from any task card. Edits are disabled for imported read-only scopes.
- **Analytics** shows token usage breakdowns, cohort metrics, and the **Worker efficiency** panel to compare completed runs, success rate, median latency, and tokens per success across time windows and model effort cohorts, with sample-size indicators so small datasets are labeled clearly.
- **Attention**, **Compare**, **Memory**, and **Settings** are also under **Tools**.

## Local data and privacy

Studio stores runs, briefs, sessions, tasks, and observed diffs locally in its `.studio` database and binds to `127.0.0.1` for local use only. Detailed Orkestra engine job artifacts are stored privately under `~/.orkestra/jobs` (`%USERPROFILE%\.orkestra\jobs` on Windows, or `ORKESTRA_JOBS`). Do not expose or host Studio on a public network.

When you start a worker or manager turn, the brief, conversation, and any accessed project files are sent to your chosen provider (Google Antigravity, Codex, or Claude Code) under your own account. Keep credentials and private secrets out of briefs and connected folders, and review file diffs after edit runs because scope restrictions are prompt-enforced.

## Validation limitations

When launching a **Gemini Helium** run in **Allow edits** mode (directly or from an approved `/dispatch` proposal), you can opt in to post-edit JS/JSON syntax validation.

- It checks changed `.js`, `.mjs`, `.cjs`, and standard `.json` files only, skipping JSONC configs such as `tsconfig.json` and `jsconfig.json`.
- Checks are bounded to at most 64 files, 256 KB per file, 2 MB total, 5 seconds per file, and 25 seconds overall.
- If a check fails with a non-ambiguous error and enough time remains, Studio may attempt at most one Helium auto-repair pass, which consumes extra quota.
- Secret-named files and private key patterns are skipped or redacted during checks.
- This is syntax checking only, not a test suite, type checker, linter, or security scan.

## Setup details and upgrades

The launcher installs only missing helper files, including the Helium worker (`~/.local/bin/helium` on macOS or `%USERPROFILE%\.local\bin\helium.mjs` on Windows), the `orkestra` skill in `~/.agents/skills/orkestra` (or `%USERPROFILE%\.agents\skills\orkestra` on Windows), and the Orkestra engine (`engine.mjs`) with an adjacent `engine-root.txt` containing the absolute Studio directory. It never overwrites existing, unrelated, or custom files, and does not edit `AGENTS.md`.

### Upgrading an existing installation

To update an existing installation to the Orkestra engine without overwriting your custom files, preferences, account rules, `learn.py` helper, or experience history, run this command.

```bash
node setup/install.mjs --upgrade-engine
```

This refreshes `engine.mjs` and `engine-root.txt`, backs up any changed `SKILL.md` privately under `~/.agents/skills/orkestra/.backups/` (Windows `%USERPROFILE%\.agents\skills\orkestra\.backups\`), and updates the engine instructions block without breaking YAML frontmatter. Re-running it is idempotent.

If you **move the Orkestra Studio folder**, run `npm ci` in the new folder and then run `node setup/install.mjs --upgrade-engine` to re-link `engine-root.txt` and refresh `engine.mjs`.

### Restarting after updates

To restart Studio after pulling updates, stop the running terminal and launch `Start Studio.command` or `Start Studio.bat` again. The launcher rebuilds automatically when the source changes.

## Orkestra engine

Substantive Helium work uses the durable Orkestra engine by default.

```bash
# macOS / Linux
node "$HOME/.agents/skills/orkestra/engine.mjs" run /absolute/private/plan.json
```

```powershell
# Windows PowerShell
node "$env:USERPROFILE\.agents\skills\orkestra\engine.mjs" run C:\absolute\private\plan.json
```

- **`run PLAN.json`** runs sequentially (stopping on failure), blocks with no polling needed unless requested, and prints only a compact final receipt JSON (`jobId`, `status`, `tokens`, `retriesUsed`, `summary`, `assignments`, `started`, `ended`).
- **`submit PLAN.json`** starts a detached job and prints `{"jobId":"..."}` immediately. Use **`wait JOBID`**, **`status JOBID`**, or **`cancel JOBID`** when detached control is needed.
- **Plan schema** `{ version: 1, jobId?, workspaceRoot, wallMs?, tokenBudget?, assignments: [{ id, name, instructions, mode: "plan" | "edit", effort: "medium" | "high" | "xhigh", verify?, checks?: [{ path, contains }] }] }`. `workspaceRoot` must be an absolute path, and `jobId` is an optional UUID used by Studio.
- **Durable job folder** stores detailed artifacts (`plan.json`, `progress.json`, `events.ndjson`, `receipt.json`, and an optional `cancel` marker file) privately under `~/.orkestra/jobs/<jobId>/` (`%USERPROFILE%\.orkestra\jobs\<jobId>\` on Windows). Override with an absolute `ORKESTRA_JOBS` path.
- Plans cannot execute arbitrary shell commands (`checks` inspect relative files only). `tokenBudget` is best-effort stop control between assignments or retries, not hard provider-side token enforcement. Claude Opus workers are never routed through the engine. Scope restrictions are prompt-enforced, not an OS-level sandbox.

## Development checks

```bash
npm run check
npm test
npm run build
npm run integration
```

For offline smoke verification without live provider calls, run `studio-smoke`. The optional macOS `engine-pilot --live` check uses real provider quotas.
