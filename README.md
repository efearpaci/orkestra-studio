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
| [Python 3.11+](https://www.python.org/downloads/) | Optional (legacy Opus 5.5 Medium launcher workers and lessons) | Optional (tick **Add python.exe to PATH**) |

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

**5. Create or choose a project and send your first message**

In **New chat**, pick a project below the message box (or choose **Browse folder…** to add an existing folder). To create a new empty workspace, click **+** next to **Projects** in the sidebar. A project folder and a connected manager are both required before you can send. Choose **Read only** to ask questions without edits, or **Edit + workers** when you want changes or worker proposals.

Try a first message like this.

> Read this project folder, explain what the main files do, and suggest a small plan for improving error handling.

Press **Enter** to send or **Shift+Enter** to add a new line.

## Continue a chat

![Orkestra Studio active conversation showing a fictional Billing retries plan chat, collapsed actions, a code block, sidebar history, and the bottom reply box](docs/screenshots/chat.png)

Select a project under **Projects** in the left sidebar to start a new chat there, or expand a project to open its separate chat history (with pinned chats listed first inside that project). Each project row also has quick buttons to start a new chat in that project or open **Project settings**. Chats whose project is no longer listed appear under **Unknown project**. You can also press **Cmd+K** / **Ctrl+K** to open **Search**. Each chat keeps its conversation history locally inside its project, and **New chat** keeps unsent drafts separate per project while Studio is open. If you switch from an unscoped draft to a project that already has a saved draft, Studio asks whether to **Use current draft** or **Open saved draft** so you do not lose text. You can pin, rename, or delete a chat from its menu, expand or collapse action groups in replies, and in single-manager chats switch model or effort for your next message.

- **Read only** lets the manager read files and answer questions without making edits or proposing workers.
- **Edit + workers** lets the manager edit project files and propose Helium or Opus workers where supported. Helium work uses the Orkestra engine by default.
- **Full auto** runs commands without asking and should only be used in trusted folders. Studio does not default to **Full auto**, and resets it after starting a new chat so future chats do not inherit it by accident.
- The **+** menu offers **Insert handoff** to add a sanitized, fingerprinted summary of the project's tasks and recent runs without copying raw logs or paths (validation evidence in a handoff is labeled as potentially stale). It also offers **Propose Helium task**, which prepares a message starting with `/dispatch `.
- **`/dispatch ` review** turns a message starting with `/dispatch ` into a proposal card for one Helium run with its scope, brief, mode, and effort. Nothing runs until you click **Approve & launch Helium**. This shortcut requires **Edit + workers** or **Full auto** access.

### Team plan (CEO + Project Manager)

Click **Team** next to the model picker in **New chat** (or switch between **Single** and **Team** inside the model menu) to run a two-provider chat.

- **Models and effort** Pick any available Codex, Claude, or Google model (including validated custom model IDs) and supported effort (or **Default (provider)** where supported) independently for the CEO and the Project Manager. Click **Swap** or **Swap roles** to trade full role configurations. Legacy two-field plans continue to pair **Astra 6.3** (Codex) and **Opus 5.5** (Claude) with **High** or **XHigh** effort.
- **Two-step turn** On each message, the **CEO** runs strictly read-only first to give a short decision on scope, risks, and priorities without editing files, running commands, or launching workers. Only after a non-empty CEO decision does the **Project Manager** run within your selected access (**Read only**, **Edit + workers**, or **Full auto**) to handle execution, worker proposals, and the reply.
- **Locked after starting** Providers, models, and roles are fixed for that chat once you send the first message. Access controls only the Project Manager, and the CEO always stays read-only. Studio never carries **Full auto** across a role swap or mode switch.
- **Both providers receive context** On every turn, both selected providers receive your request, project instructions, and the relevant decision/PM context, and quota is used for each role. Each provider may read project files directly, rather than automatically receiving all of the same accessed files.
- **Availability and subscription checks** Both selected CEO and PM models must be available (no silent substitution). Whenever Claude is used in either role, Claude Code needs an active subscription sign-in (`claude auth login --claudeai`), checked before starting either role.
- **Claude / Opus worker rules still apply** Selecting **Team** does not authorize a Claude or Opus worker. All Claude workers require per-run authorization, subscription sign-in, and never go through the Orkestra engine.
- **Stopping a turn** Click **Stop** in the reply box to cancel the active CEO or Project Manager step and end the turn.

## Per-role models, discovery, and limitations

You can choose a Codex, Claude, or Google model and supported effort independently for **single managers**, **Team CEO and PM**, **workers**, **project defaults**, **Studio defaults** (**Settings**), and **single-manager chat overrides**. Studio remembers your selections across reloads and remembers the last effort used per model when switching. Validated **Custom model ID…** entries let you target newly released or unlisted models without flag injection (letters, numbers, `.`, `_`, and `-` only).

**Discovery vs fallback vs custom status**

- **Google (`agy`)**: runs bounded, read-only `agy models` discovery (cached, 15s refresh cooldown) and strips `gemini-helium-low`. Models returned by `agy models` are marked **Confirmed**; otherwise offline entries are marked **Fallback**.
- **Codex (`codex`)**: the CLI does not expose a guaranteed read-only local model catalog across versions. Studio optionally reads Codex's local `models_cache.json` (`CODEX_HOME` or `~/.codex`, fixed filename, bounded to 2 MB, read-only, no symlink following, no raw metadata exposed) when present and valid, validating each model `slug`, visible/selectable status (`visibility: "list"` and not API-unsupported/hidden), `supported_reasoning_levels` (including `effort` entries), and `default_reasoning_level`. Absent or malformed caches are tolerated safely and merged with the latest observed local session model metadata, **Fallback** options, and saved **Custom** IDs.
- **Claude (`claude`)**: no read-only local model list exists without running a live generation. Studio shows **Fallback** options plus **Custom model ID…** and verifies subscription auth without listing secrets.
- **Custom**: saved custom model IDs are marked **Custom** (unconfirmed until run). Studio never silently substitutes another model or effort if a CLI rejects a selection.

**Real provider and policy limitations**

- **No silent substitutions or hidden downgrades**: unsupported efforts, unavailable providers, and rejected custom IDs show actionable errors instead of falling back.
- **Codex effort options**: offline/custom Codex models default to `low`–`xhigh`. Efforts such as `none`, `minimal`, or `max` are accepted only when explicitly confirmed for the selected Codex model in `models_cache.json` and are passed verbatim to Codex without silent substitution.
- **Google Antigravity (`agy`)**: effort is passed as a model-ID suffix (so suffixed custom IDs must use **Default** effort). Antigravity managers support only **Read only** or **Full auto** (not **Edit + workers**).
- **Minimum Helium effort**: `gemini-helium` requires **Medium**, **High**, or **XHigh** (`low` and `gemini-helium-low` are rejected).
- **Orkestra engine scope**: only exact `gemini-helium` workers run through the durable Orkestra engine (with optional post-edit syntax validation). `claude-opus-5-5` at **Medium** runs via the legacy `opus-worker` launcher (requiring Python), while other Claude workers run directly via Claude Code CLI with strict model/alias verification. Codex workers run directly via `codex exec --json` and verify reported model/effort whenever stdout emits model metadata (warning if stdout omits it). Non-Helium Google workers run directly via `agy` and verify `init.model`.
- **Claude auth & consent**: every Claude worker run (including custom IDs and aliases) requires explicit per-run consent and verified subscription-only sign-in (`claude auth login --claudeai`), and strips API-key/auth-token credential env vars from subprocesses. Team chats using Claude verify subscription-only sign-in and strip those env vars before either role runs; single-manager Claude chats use your existing Claude Code sign-in directly.

## Provider setup

Install and sign in to the CLI for each provider you want to use with your own account.

- **Google Antigravity CLI** runs Helium workers, non-Helium Google workers, and Gemini managers. Place it at `~/.gemini/bin/agy` on macOS or `%USERPROFILE%\.gemini\bin\agy.exe` on Windows (or anywhere on `PATH`), run `agy login`, and run `agy models` to confirm available models (including `gemini-helium-medium`).
- **Codex** (optional) populates local usage data and supports Codex manager sessions and direct Codex workers.
- **Claude Code** (optional) supports Claude managers, **Team** chats, Opus 5.5 Medium launcher workers, and direct Claude workers. Run `claude auth login --claudeai` with an active subscription. Team chats using Claude and all Claude worker runs verify that subscription-only sign-in before starting. Legacy Opus 5.5 Medium launcher workers also require Python; all Claude workers require per-run authorization in the launch dialog.

## Workspace features

### Activity and live controls

Open **Activity** in the sidebar to see a live roster grouped by project, including running workers, queued jobs, active managers, connection health (`Live`, `Reconnecting`, `Stale`, or `Disconnected`), elapsed time, and recent activity.

- **Pause dispatch** stops new and queued Studio workers from starting while letting currently running workers finish. Use **Resume dispatch** when you are ready for the queue to continue. It only pauses the Studio worker queue and does not stop running workers, active manager chats, or external CLI runs.
- **Stop** cancels a single running Studio worker or active manager turn (including the active CEO or Project Manager step in a team chat) after an inline **Confirm stop** step.
- **External CLI work** Imported CLI runs appear as **External · read-only** in **Activity** and under **Imported runs** in the project scope menu. They are visible for tracking, but cannot be paused, stopped, or edited from Studio.

### Projects and settings

Add a project from **+** next to **Projects** in the sidebar, **Browse folder…** in **New chat**, **Choose folder** on **Activity**, or **Tools** → **Projects**.

- **Existing folder** Browse in the app, use the optional **System dialog** when available, or enter an absolute path. Safe external folders and mounted volumes are supported with no home-directory restriction, while symlinks, system, hidden, and overlapping folders are blocked. Review the settings and tick the confirmation box before clicking **Add & use folder**. If the folder is already connected, clicking **Use project** reuses it without changing its settings.
- **Managed empty workspace** Select **Or create a new empty workspace inside Studio**, fill in the project settings, and click **Create empty workspace** to start with a blank folder inside Studio.
- **Settings before and after** Set a project's name (up to 60 characters), **Default access** (**Read only** or **Edit + workers**, never **Full auto**), **Default workflow** (**Solo manager** or **CEO + Project Manager** with per-role model/effort defaults and **Swap CEO & Project Manager**), and optional plain-text **Instructions** (up to 4,000 characters) when creating a project. You can update them later with **Save settings** from the gear icon on the project row in the sidebar or **Settings** on **Tools** → **Projects**.
- **Defaults and fixed folder** Project defaults prefill **New chat** and stay editable before sending. They never raise access above what you choose. Once a project is added, its folder path is fixed and cannot be changed in **Project settings**.
- **Existing chats unaffected** Changes to project settings or instructions apply only to future chats. Existing chats keep their original settings.

On workspace pages, use the project scope menu in the top bar to switch between **All projects**, a single managed folder, or read-only **Imported runs** grouped by project label.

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

**Local access token.** Each time Studio starts, it requires a fresh per-boot token (generated by the launcher and passed via `ORKESTRA_STUDIO_TOKEN`, which the server deletes from `process.env` immediately after reading so child processes do not inherit it). Opening the launcher URL (or the `Studio URL: http://127.0.0.1:<port>/?token=<token>` printed in the terminal) exchanges the token for an `HttpOnly`, `SameSite=Strict` session cookie (`orkestra_auth`) and redirects to the page without the token in the URL. All `/api/studio*` requests, uploaded image fetches, and the `/live` WebSocket require that cookie alongside the existing host, origin, fetch-site, and client header checks; if Studio is restarted, reopen it from **Start Studio** or the new Studio URL.

When you start a worker or manager turn, the brief, conversation, project instructions, and any accessed project files are sent to your chosen provider (Google Antigravity, Codex, or Claude Code) under your own account. In **Team** chats, they are sent to both selected role providers (Codex, Claude Code, and/or Google Antigravity). Keep credentials and private secrets out of briefs and connected folders, and review file diffs after edit runs because scope restrictions are prompt-enforced.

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
- Plans cannot execute arbitrary shell commands (`checks` inspect relative files only). `tokenBudget` is best-effort stop control between assignments or retries, not hard provider-side token enforcement. Claude workers (including Opus), Codex workers, and non-Helium Google workers are never routed through the engine. Scope restrictions are prompt-enforced, not an OS-level sandbox.

## Development checks

```bash
npm run check
npm test
npm run build
npm run integration
```

For offline smoke verification without live provider calls, run `studio-smoke`. The optional macOS `engine-pilot --live` check uses real provider quotas.
