# Orkestra Studio

Orkestra Studio is a local macOS dashboard for managing Orkestra workflows, usage, and projects. No accounts or credentials are bundled.

## Prerequisites

- macOS
- Node.js 24 and npm
- Git
- Python 3.11+
- Perl

## Install & Run

Clone the repository over HTTPS, install dependencies, run setup, build, and start the dashboard:

```bash
git clone https://github.com/efearpaci/orkestra-studio.git
cd orkestra-studio
npm ci
npm run setup
npm run build
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317) in your browser.

`npm run setup` installs only missing `~/.local/bin/helium` and `~/.agents/skills/orkestra` files. It does not overwrite existing files or modify `AGENTS.md`.

## Provider Setup

You can explore Studio without connecting any accounts. To launch workers, install and sign in to the relevant CLI with your own account.

- **Google Antigravity CLI (workers):** Install Google Antigravity CLI at `~/.gemini/bin/agy`. Run `~/.gemini/bin/agy login`, then run `~/.gemini/bin/agy models` to confirm `gemini-helium-medium` is available.
- **Codex (optional):** Open Codex desktop sessions to populate usage data, and invoke `$orkestra` in a new Codex chat.
- **Claude Code (optional):** Run `claude auth login --claudeai` if your subscription includes Opus 5.5. Studio looks for `~/.local/bin/claude`. Each Opus launch requires confirmation.

## First Run & Security

1. Select **New run** and choose **Playground**, a fresh folder inside Studio.
2. Enter a title and a brief like “List the files here and explain what you find.” Leave **Read only** selected and click **Start worker**.
3. Open the run to see its report. Use **Projects** to connect your own trusted folders. **Allow edits** lets the worker change files. Scope is prompt-enforced. Keep secrets out of briefs and folders, since workers send context to their provider.
4. Use the moon or sun in the top bar to switch themes. Open **Execution map** for timing and token details. **More tools** includes comparisons, usage analytics and local lessons.

If a provider is missing, verify its CLI path and login, then restart Studio. Model availability depends on your account. Imported CLI runs are read-only. Only jobs started here support cancellation and retry.

Local `.studio` state and provider data may contain sensitive information. Keep Orkestra Studio local on `127.0.0.1` and do not expose or host it remotely.

## Restarting & Testing

To restart the dashboard, stop the running process (`Ctrl+C`) and run `npm start` again (re-run `npm run build` after code changes).

Run checks with:

```bash
npm test
npm run integration
```
