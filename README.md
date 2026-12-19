# Orkestra Studio

Orkestra Studio is a local dashboard for managing Orkestra workflows, usage, and projects. It runs natively on **macOS** and **Windows 10/11**. No accounts or credentials are bundled.

## Prerequisites

| | macOS | Windows |
|---|---|---|
| [Node.js 24 LTS](https://nodejs.org/) (includes npm) | required | required |
| [Git](https://git-scm.com/downloads) | required | required |
| [Python 3.11+](https://www.python.org/downloads/) | optional (Opus workers, lessons) | optional (Opus workers, lessons) — tick **Add python.exe to PATH** |

## Install & Run

**1. Download the code**

```bash
git clone https://github.com/efearpaci/orkestra-studio.git
```

(Or use **Code → Download ZIP** on GitHub and unzip it.)

**2. Start Studio**

- **macOS:** open the `orkestra-studio` folder and double-click **`Start Studio.command`**. If macOS says it can't verify the file, right-click it → **Open** → **Open**.
- **Windows:** open the `orkestra-studio` folder and double-click **`Start Studio.bat`**. If SmartScreen appears, click **More info** → **Run anyway**.

The first start installs dependencies, installs the Orkestra helpers and builds the app, which takes a few minutes. Later starts are fast. Your browser opens [http://127.0.0.1:4317](http://127.0.0.1:4317) automatically. Keep the terminal window open while you use Studio, and close it to stop Studio.

<details>
<summary>Prefer the terminal?</summary>

```bash
cd orkestra-studio
node setup/start.mjs
```

This works the same on macOS (Terminal) and Windows (PowerShell or cmd).
</details>

The launcher installs only missing helper files: the Helium worker (`~/.local/bin/helium` on macOS, `%USERPROFILE%\.local\bin\helium.mjs` on Windows) and the `orkestra` skill in `~/.agents/skills/orkestra`. It never overwrites existing files or modifies `AGENTS.md`.

## Provider Setup

You can explore Studio without connecting any accounts. To launch workers, install and sign in to the relevant CLI with your own account.

- **Google Antigravity CLI (workers):** Install Google Antigravity CLI so it lives at `~/.gemini/bin/agy` (Windows: `%USERPROFILE%\.gemini\bin\agy.exe`, or anywhere on your `PATH`). Run `agy login`, then `agy models` to confirm `gemini-helium-medium` is available.
- **Codex (optional):** Open Codex desktop sessions to populate usage data, and invoke `$orkestra` in a new Codex chat.
- **Claude Code (optional):** Run `claude auth login --claudeai` if your subscription includes Opus 5.5. Studio looks for `~/.local/bin/claude` (Windows: `%USERPROFILE%\.local\bin\claude.exe`) or `claude` on your `PATH`. Opus workers need Python. Each Opus launch requires confirmation.

## Configuring the AI

Orkestra has two roles:

- **The project manager** defaults to a management-only workflow to conserve GPT and Claude quota: it answers conversation and status directly, turns work requests into concise Helium briefs (scope, constraints, acceptance tests), reviews concise evidence, and sends specific feedback back to Helium for fixes and verification rather than taking over unless you explicitly ask.
- **Workers** do all implementation, hard work, integration, tests, and corrections in your project folder. Gemini Helium is the default worker (minimum effort Medium). Opus 5.5 workers run only when you explicitly allow them.

All screenshots below are from a real Studio session.

### 1. Check which AIs are connected — Settings → Connections

![Settings page: worker defaults and connected workers and managers](docs/screenshots/settings.jpg)

Open **Settings** in the sidebar. **Connections** shows each AI Studio found on this computer:

- **Workers:** Helium needs Google Antigravity CLI. Opus 5.5 needs Claude Code signed in with a Claude subscription.
- **Managers:** each available manager lists its models. A missing one shows how to install or sign in to it (see [Provider Setup](#provider-setup)).

**Worker defaults** on the same page:

| Setting | What it does |
|---|---|
| Helium effort | Default effort for new worker runs: Medium, High or XHigh |
| Concurrent Studio workers | How many workers Studio runs at once (one per project, so edits never collide) |
| Daily worker token warning | Warns before a run that would cross this many tokens today. `0` turns the warning off |

Click **Save settings** after changing them. **Quota left** on the right shows the remaining 5-hour and weekly limits for Codex and Google Gemini.

### 2. Choose your project manager — Managers → New session

<img src="docs/screenshots/new-manager-session.jpg" alt="New manager session dialog with manager, model, effort and access options" width="440">

Open **Managers** in the sidebar and click **New session**:

1. **Project:** the folder the manager works in. Add your own under **Projects → Add project**.
2. **Manager:** which AI is the project manager.
3. **Model** and **Effort:** see the table below. Higher effort thinks longer and uses more of your quota.
4. **Access:** what the manager may do without asking you.
5. **First message:** describe the task, then click **Start session**.

| Manager | Models | Effort | Access options |
|---|---|---|---|
| Astra (Codex) | Astra 6.3 | Low – XHigh | Read only, Edit + workers, Full auto |
| Claude (Claude Code) | Opus 5.5, Sonnet 5.5 | Low – Max | Read only, Edit + workers, Full auto |
| Gemini (Antigravity) | Gemini Helium, Neon, Carbon | Low – XHigh (Carbon: Low – High) | Read only, Full auto |

| Access | The manager can… |
|---|---|
| **Read only** | Read the project and answer. No edits, no workers. |
| **Edit + workers** | Launch Helium workers (Opus workers only if you allow them in the chat); edit project files only when you explicitly ask. Other shell commands are blocked. |
| **Full auto** | Run any command without asking. Use only in trusted projects. |

Gemini managers have no **Edit + workers** option, because Antigravity can't allow just the worker commands.

### 3. Chat with the manager and control the session

![A manager session: the manager delegated to a Helium worker, then verified the result](docs/screenshots/manager-chat.jpg)

- **Session list (left):** every session with its model, effort and status. A green dot means idle, a pulsing purple dot means the manager is working, and a red dot means its last turn failed.
- **Header:** the manager's model and effort, its access level, its status and the tokens used. Use the pencil to rename the session and the bin to delete it.
- **Transcript:** your messages appear on the right and the manager's replies on the left. **N actions** folds up what the manager did, such as writing briefs, launching workers and reading files. Click it to expand.
- **Composer (bottom):** type your next message (Enter sends, Shift+Enter adds a new line). The two menus change the **model** and **effort** for the next message only, for example Sonnet for quick questions and Opus for planning. While the manager works, **Send** becomes **Stop**.

In the example above, the manager (Gemini Helium, Full auto) wrote a brief, launched one Helium worker, checked the new file with a Python assertion, and reported the worker's model, tokens and time. Sessions keep their history and continue the same provider conversation, even after Studio restarts.

### 4. Run a single worker yourself — Overview → New run

<img src="docs/screenshots/new-worker-run.jpg" alt="New run dialog with project, brief, worker, effort and edit permissions" width="440">

To skip the manager and give one worker a job directly, click **New run** on the Overview:

- **Assignment** and **Brief:** a short title, then the goal, the files in scope and how to check the result. The worker sees only this brief.
- **Worker:** **Gemini Helium**, or **Opus 5.5** (asks for permission each time).
- **Effort:** Medium, High or XHigh for Helium. Opus always runs at Medium.
- **Read only** or **Allow edits:** whether the worker may change files.
- **Typical usage:** shows the median tokens of comparable past runs, so you can pick an effort with cost in mind.

### 5. Watch workers and quota — Overview

![Overview with recent worker runs and remaining quota](docs/screenshots/overview.jpg)

**Recent runs** lists every worker, whether started by you, by a manager or from the command line, with its status, tokens and time. Click one to open its report, events and file changes. **Quota left** shows how much of each plan remains. **Execution map** shows runs on a timeline.

## First Run & Security

1. Select **New run** and choose **Playground**, a fresh folder inside Studio.
2. Enter a title and a brief like “List the files here and explain what you find.” Leave **Read only** selected and click **Start worker**.
3. Open the run to see its report. Use **Projects** to connect your own trusted folders. **Allow edits** lets the worker change files. Scope is prompt-enforced. Keep secrets out of briefs and folders, since workers send context to their provider.
4. Use the moon or sun in the top bar to switch themes. Open **Execution map** for timing and token details. **More tools** includes comparisons, usage analytics and local lessons.

If a provider is missing, verify its CLI path and login, then restart Studio. Model availability depends on your account. Imported CLI runs are read-only. Only jobs started here support cancellation and retry.

Local `.studio` state and provider data may contain sensitive information. Keep Orkestra Studio local on `127.0.0.1` and do not expose or host it remotely.

## Restarting & Testing

To restart Studio, press `Ctrl+C` in its terminal window (or close the window), then double-click the launcher again. The launcher rebuilds automatically when the code changes, for example after `git pull`.

Run checks (macOS and Windows; GitHub Actions runs them on both for every push):

```bash
npm test
npm run integration
```
