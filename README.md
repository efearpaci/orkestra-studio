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

## Manager chat

Open **Managers** in the sidebar to chat with a project manager that plans the work and delegates it to Helium workers.

1. Click **New session**, then pick the project, the manager and its model and effort:
   - **Astra 6.3** through Codex
   - **Opus 5.5** or **Sonnet 5.5** through Claude Code
   - **Gemini Helium, Neon or Carbon** through Antigravity
2. Choose what the manager may do on its own:
   - **Read only:** reads and answers.
   - **Edit + workers:** edits project files and launches Orkestra workers, but other shell commands are denied.
   - **Full auto:** runs any command without asking. Use it only in trusted projects.

   Gemini managers offer only Read only and Full auto, because Antigravity can't allow just the worker commands.
3. Chat as you would in the provider's own app. Each session keeps its history and resumes the same provider conversation, even after Studio restarts. You can change the model or effort for the next message, rename or delete sessions, and press **Stop** to end a running turn.

Workers that a manager launches appear under **Runs**. Managers use your own CLI sign-ins and count against your plan limits.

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
