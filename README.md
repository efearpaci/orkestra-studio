# <img src="app/icon.svg" width="32" height="32" alt="Orkestra Studio" align="absmiddle" /> Orkestra Studio

Orkestra Studio is a local workspace dashboard for managing Orkestra worker runs, manager sessions, projects, and usage on **macOS** and **Windows 10/11**. No accounts or credentials are bundled.

![Overview showing recent worker runs and remaining provider quota](docs/screenshots/overview.jpg)

All screenshots show the real Studio UI with illustrative fictional sample data.

## Prerequisites

| Requirement | macOS | Windows |
|---|---|---|
| [Node.js 24 LTS](https://nodejs.org/) (includes npm) | Required | Required |
| [Git](https://git-scm.com/downloads) | Required | Required |
| [Python 3.11+](https://www.python.org/downloads/) | Optional (Opus workers and lessons) | Optional (tick **Add python.exe to PATH**) |

## Install and Run

**1. Download the repository**

```bash
git clone https://github.com/efearpaci/orkestra-studio.git
```

You can also choose **Code** then **Download ZIP** on GitHub and unzip it.

**2. Start Studio**

- **macOS** — open the `orkestra-studio` folder and double-click **`Start Studio.command`**. If macOS blocks it, right-click the file, select **Open**, and confirm **Open**.
- **Windows** — open the `orkestra-studio` folder and double-click **`Start Studio.bat`**. If SmartScreen appears, select **More info** and then **Run anyway**.

The first launch installs dependencies, sets up missing Orkestra helpers, and builds the app. Later starts are much faster. Your browser opens [http://127.0.0.1:4317](http://127.0.0.1:4317) automatically. Keep the terminal window open while using Studio, and close it or press `Ctrl+C` to stop Studio.

<details>
<summary>Prefer the terminal?</summary>

```bash
cd orkestra-studio
node setup/start.mjs
```

This command works the same way in macOS Terminal and Windows PowerShell or Command Prompt.
</details>

The launcher installs only missing helper files, including the Helium worker (`~/.local/bin/helium` on macOS or `%USERPROFILE%\.local\bin\helium.mjs` on Windows), the `orkestra` skill in `~/.agents/skills/orkestra` (or `%USERPROFILE%\.agents\skills\orkestra` on Windows), and the Orkestra engine (`engine.mjs`) with an adjacent `engine-root.txt` containing the absolute Studio directory. It never overwrites existing, unrelated, or custom files, and does not edit `AGENTS.md`.

### Upgrading an existing installation

To update an existing installation to the Orkestra engine without overwriting your custom files, preferences, account rules, `learn.py` helper, or experience history, run:

```bash
node setup/install.mjs --upgrade-engine
```

This refreshes `engine.mjs` and `engine-root.txt`, backs up any changed `SKILL.md` privately under `~/.agents/skills/orkestra/.backups/` (Windows: `%USERPROFILE%\.agents\skills\orkestra\.backups\`), and surgically inserts or updates the engine instructions block without breaking YAML frontmatter. Re-running it is idempotent.

If you **move the Orkestra Studio folder**, run `npm ci` in the new folder and then run `node setup/install.mjs --upgrade-engine` to re-link `engine-root.txt` and refresh `engine.mjs`.

## Provider Setup

You can explore Studio without connecting any accounts. To run workers or managers, install and sign in to the matching CLI with your own account.

- **Google Antigravity CLI** for Helium workers and Gemini managers. Place it at `~/.gemini/bin/agy` on macOS or `%USERPROFILE%\.gemini\bin\agy.exe` on Windows (or anywhere on `PATH`), run `agy login`, and run `agy models` to confirm `gemini-helium-medium` is available.
- **Codex** (optional) populates local usage data and supports Astra manager sessions.
- **Claude Code** (optional) supports Claude managers and Opus 5.5 Medium workers. Run `claude auth login --claudeai` if your subscription includes it. Opus workers require Python and per-run authorization in the launch dialog.

## Orkestra Engine

Substantive Helium work uses the durable Orkestra engine by default:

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
- **Plan schema:** `{ version: 1, jobId?, workspaceRoot, wallMs?, tokenBudget?, assignments: [{ id, name, instructions, mode: "plan" | "edit", effort: "medium" | "high" | "xhigh", verify?, checks?: [{ path, contains }] }] }`. `workspaceRoot` must be an absolute path; `jobId` is an optional UUID used by Studio.
- **Durable job folder:** detailed artifacts (`plan.json`, `progress.json`, `events.ndjson`, `receipt.json`, and an optional `cancel` marker file) are stored privately under `~/.orkestra/jobs/<jobId>/` (`%USERPROFILE%\.orkestra\jobs\<jobId>\` on Windows). Override with an absolute `ORKESTRA_JOBS` path.
- **Limitations:** plans cannot execute arbitrary shell commands (`checks` inspect relative files only). `tokenBudget` is best-effort stop control between assignments or retries, not hard provider-side token enforcement. Claude Opus workers are never routed through the engine. Scope restrictions are prompt-enforced, not an OS-level sandbox.

## Core Workspace Features

### Live Roster, Pause, and Stop

The Overview displays a live roster grouped by project, showing running workers, queued jobs, active managers, connection health (`Live`, `Reconnecting`, `Stale`, or `Disconnected`), elapsed time, and recent activity.

- **Pause dispatch** stops new and queued Studio workers from starting while letting currently running workers finish. Use **Resume dispatch** when you are ready for the queue to continue.
- **Stop** cancels a single running Studio worker or active manager turn after an inline confirmation step. Imported CLI runs are read-only and cannot be stopped from Studio.

### Project Connection

Open **Projects** or click **Choose folder** on the Overview to register a trusted local directory. Use the in-app folder browser or the native folder picker (with no home-directory restriction; safe external folders and mounted volumes are supported while symlinks, system, hidden, and overlapping folders are blocked), type an absolute path manually, or leave the path empty to create a fresh workspace inside Studio. Existing folders require explicit confirmation before they are added.

You can also select or connect a project directly when launching a worker run or starting a manager session. Use the project scope menu in the top bar to focus on **All projects**, a single managed folder, or read-only **Imported runs** grouped by project label.

### Push to GitHub

Use **Push to GitHub** on the **Overview** (which asks you to choose a connected project when scoped to **All projects**) or per project on **Projects**. Studio previews the `origin` GitHub `owner/repo`, current branch, HEAD short SHA, recent commits to push, and uncommitted change count, then requires fresh confirmation before running a non-force push with your local Git credentials (non-interactive HTTPS or SSH).

- **Commit-first:** From the dialog, Studio can commit the files you tick (never secret-like files, Git hooks disabled, and nothing staged or committed outside your selection) and then pushes committed `HEAD` to the same remote branch (first push supported). Studio never creates repositories, force-pushes, runs Git hooks, or pushes tags or other refs.
- **Preview & hooks:** Preview compares against your local `origin` tracking ref; run `git fetch` first for the latest remote state. Pushes omit local Git hooks—if pre-push checks or Git LFS are required, use `git push` directly.
- **Safety checks:** Pushing requires the exact repository root, a single GitHub HTTPS or SSH `origin` push URL (no embedded credentials, mirror configs, or multiple push URLs), a non-detached branch, unchanged preview state, and no active Studio runs or manager sessions in that project.

### Grouped Runs

![Runs page showing runs grouped by project](docs/screenshots/runs.jpg)

The **Runs** view groups worker history by managed project or imported CLI label, putting active groups first. You can search by task, project, model, or effort, filter by status, expand or collapse groups, and click any run to inspect its report, events, brief, observed file diff, and retry lineage.

### Linked Task Board

![Task board showing tasks linked to worker runs across workflow stages](docs/screenshots/board.jpg)

The **Task board** organizes work for managed projects across **Backlog**, **Ready**, **Doing**, and **Done**. Link tasks directly to worker runs to track active, failed, or completed status alongside unlinked runs for that project. You can launch a worker straight from a task card, and edits are disabled for imported read-only scopes.

### Worker Efficiency

Inside **More tools**, open **Analytics** to review token usage breakdowns, cohort metrics, and the **Worker efficiency** panel. Compare completed runs, success rate, median latency, and tokens per success across time windows and model effort cohorts, with sample-size indicators so small datasets are labeled clearly.

### Manager Chat, `/dispatch` Review, and Handoff

![Manager chat showing a conversation that delegates to a Helium worker and reports back](docs/screenshots/manager-chat.jpg)

Open **Managers** to start or continue sessions with Astra, Claude, or Gemini managers. Sessions keep their conversation history locally and let you switch model or effort for the next message.

- **Access levels** control what a manager may do. **Read only** answers without edits or workers. **Edit + workers** permits project edits and worker delegation where supported (via the Orkestra engine by default for Helium work). **Full auto** runs commands without asking and should only be used in trusted folders.
- **`/dispatch` review** turns a message starting with `/dispatch ` into a structured proposal card for one Helium run with scope, brief, mode, and effort. Nothing executes until you click **Approve & launch Helium**. This shortcut requires **Edit + workers** or **Full auto** access.
- **Insert handoff** inserts a sanitized, fingerprinted summary of the current project's tasks and recent runs into the composer so a new or ongoing manager session has context without copying raw logs or paths. Validation evidence in a handoff is labeled as potentially stale.

## Validation Limitations

When launching a **Gemini Helium** run in **Allow edits** mode (directly or from an approved `/dispatch` proposal), you can opt in to post-edit JS/JSON syntax validation.

- It checks changed `.js`, `.mjs`, `.cjs`, and standard `.json` files only, skipping JSONC configs such as `tsconfig.json` and `jsconfig.json`.
- Checks are bounded to at most 64 files, 256 KB per file, 2 MB total, 5 seconds per file, and 25 seconds overall.
- If a check fails with a non-ambiguous error and enough time remains, Studio may attempt at most one Helium auto-repair pass, which consumes extra quota.
- Secret-named files and private key patterns are skipped or redacted during checks.
- This is syntax checking only, not a test suite, type checker, linter, or security scan.

## Local Data Privacy

Studio stores runs, briefs, sessions, tasks, and observed diffs locally in its `.studio` database and binds to `127.0.0.1` for local use only. Detailed Orkestra engine job artifacts are stored privately under `~/.orkestra/jobs` (`%USERPROFILE%\.orkestra\jobs` on Windows, or `ORKESTRA_JOBS`). Do not expose or host Studio on a public network.

When you start a worker or manager turn, the brief, conversation, and any accessed project files are sent to your chosen provider (Google Antigravity, Codex, or Claude Code) under your own account. Keep credentials and private secrets out of briefs and connected folders, and review file diffs after edit runs because scope restrictions are prompt-enforced.

## Restarting and Checks

To restart Studio after pulling updates, stop the running terminal and launch `Start Studio.command` or `Start Studio.bat` again. The launcher rebuilds automatically when the source changes.

```bash
npm run check
npm test
npm run build
npm run integration
```

For offline smoke verification without live provider calls, run `studio-smoke`. The optional macOS `engine-pilot --live` check uses real provider quotas.
