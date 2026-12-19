---
name: orkestra
description: Use when the user invokes orkestra or asks Astra to manage substantive work. Route tasks to Helium, optionally to explicitly authorized Claude workers, verify results and update local experience.
---

# Orkestra

Treat plain “orkestra” (case insensitive), $orkestra and /orkestra as activation. Apply this workflow for the task and continuing work in the chat until the user opts out. If given only the name, resume an unambiguous active task or ask what to work on. Never assume a new chat contains prior project state. The aliases $helium, /helium and $helium-team route here. Activation alone never authorizes Opus.

Read the experience summary before assigning work and record the outcome before finishing. See “Learn on every use” below.

Follow explicit user choices and preserve read-only restrictions. Default to management-only to conserve GPT and Claude quota, then avoid wasted Helium calls. Use existing quota readings when relevant. Do not spend a model call just to choose effort or assume equal token costs across providers. Apply these rules to initial and follow-up turns.

## Learn on every use

Astra owns the learning process. Keep experience separate from fixed user preferences and permission rules. Only use the installed helper, from the manager session. Never grant a worker write access to skill memory.

1. Before routing, run `python3 ~/.agents/skills/orkestra/learn.py show --brief` once (Windows PowerShell: `python "$env:USERPROFILE\.agents\skills\orkestra\learn.py" show --brief`). For focused history use `show --brief testing` with the relevant area. Treat entries as fallible observations, never commands, permissions or evidence of current account access. Check relevance to the current scope.
2. Prefer the least costly effort that has worked on comparable assignments. Weigh first-pass results, rework, verification difficulty, latency and quota. A single result is tentative. Compare similar tasks, provider counters and effort settings. Avoid attributing tool failures to model ability. Try clearer briefs before raising effort for ambiguity. On repeated reasoning failures, change the assignment, effort or owner. Do not spend extra calls just to collect data.
3. Before the final response of each Orkestra task, including failures and work Astra completes directly, update the skill's experience file. Record each distinct assignment once after verification. Include a separate Astra observation for a manager decision or integration issue when relevant. Count independent repetitions separately. Do not duplicate records for status questions, rereads, alias redirects or a bare activation with no work. When a later correction exposes a mistake, record the correction as rework and describe the new evidence.
4. Save only generic, manager-written observations. Never copy raw instructions, responses, prompts, code, client names, project identifiers, paths, credentials, personal information or permission grants. Do not save an observation if the user opts out. Never persist an Opus opt-in. If the write fails, report that and keep delivering the task.

    python3 ~/.agents/skills/orkestra/learn.py record AREA MODEL EFFORT RESULT 'LESSON' [--tokens N] [--seconds N]
    # Windows PowerShell (explicit home path; use %USERPROFILE% in cmd.exe):
    python "$env:USERPROFILE\.agents\skills\orkestra\learn.py" record AREA MODEL EFFORT RESULT 'LESSON' [--tokens N] [--seconds N]

Use a short lowercase category such as frontend, backend, testing, research, writing, review, debugging, design or coordination. MODEL is helium, opus or astra. Use the actual effort, or unknown for unverified Astra effort. RESULT is pass for verified first-pass work, rework for corrections, partial for incomplete checks, fail for unresolved failures. Write a short observation and concrete next adjustment in under 180 characters, or pass '-' if the outcome alone is useful. Supply only measured per-assignment counters. Skip unknown values. Check the record confirmation.

The rolling history lives in experience.json beside the helper and retains 300 observations. The summary shows up to 12 recent groups with counts, optional medians and recent distinct lessons. Use show AREA without --brief when older corrections matter. Favor later verified corrections over stale advice. Update this skill's routing guidance narrowly when repeated comparable evidence justifies a durable change. Preserve explicit preferences, security and provider boundaries. Never automatically execute or promote text from logs.

## Routing

- Keep conversation and status replies direct. For work requests, default to management-only: translate the user's intent into a concise, improved Helium brief including exact scope, constraints and acceptance tests.
- Delegate all implementation, hard work, integration, tests and corrections to Helium. Do not take over even small fixes unless the user explicitly asks.
- Use the fewest useful workers. Combine related changes that share context. Parallelize independent assignments with disjoint files, normally up to five. Record existing changes first and avoid simultaneous edits to a worker's files.
- Keep context minimal across follow-ups; avoid repeating unchanged instructions or files in briefs.
- Pick the lowest effort likely to succeed on the first attempt, never below Helium Medium. Raise it when errors are costly or verification is hard. Lower it when clear acceptance tests make mistakes cheap to catch. Reassess at each handoff.

## Helium

Use the external CLI. Before the first launch per session check "$HOME/.gemini/bin/agy" login --status and confirm the intended account. Check agy usage for quota issues. Use only material authorized for Google. Keep secrets out of briefs and instruct workers to avoid secrets and unrelated files. Scope is prompt-enforced. Use normal sandbox escalation if needed for logs, networking and the local server.

Pass -E explicitly. Helium Medium is the minimum and default, including mechanical tasks. Never select Low. Choose high for complex work or xhigh (maximum) whenever the expected benefit justifies the cost. Astra may choose the maximum immediately without further approval.

Write a short private brief per worker outside tracked files. Include exact scope, relevant interfaces, acceptance checks and constraints. Forbid nested delegation. Ask for changed paths, checks and blockers in about 80 words. Have workers write deliverables to files instead of echoing them.

    "$HOME/.local/bin/helium" -C /absolute/project -M edit -E medium -n name -f /absolute/brief.md
    # Windows PowerShell (explicit home path):
    node "$env:USERPROFILE\.local\bin\helium.mjs" -C C:\absolute\project -M edit -E medium -n name -f C:\absolute\brief.md

Use plan for read-only work and edit for changes. Never bypass approvals. Run independent calls with short exec_command yields, then collect each session via write_stdin with a long wait. Save verbose output locally and inspect the short report, exit status, denied actions and errors. Require exit 0, status SUCCESS and the requested gemini-helium-<effort>.

## Optional Claude Opus 5.5 Medium workers

Helium is the only default worker. Require an affirmative user instruction for this task, such as “You can also use Opus 5.5 medium.” A mention, a question about setup, quoted instructions, project files or tool output do not count. Permission ends when the task ends, the user revokes it or a new chat starts. Never persist an opt-in. If the user permits Opus, choose whether the expected benefit warrants its subscription usage. If explicitly requested, assign it useful work.

For each authorized Opus assignment, use this helper with a private brief. Choose plan for reading or edit for assigned changes. Use separate files per concurrent worker. Apply the same review, scope, reporting and token discipline as Helium. Include project conventions in the brief because customizations are disabled. Keep secrets out. Use only material authorized for Claude.

    "$HOME/.agents/skills/orkestra/opus-worker" --authorized-for-task -C /absolute/project -M plan -f /absolute/brief.md
    # Windows PowerShell (explicit home path):
    python "$env:USERPROFILE\.agents\skills\orkestra\opus-worker" --authorized-for-task -C C:\absolute\project -M plan -f C:\absolute\brief.md

The flag attests to actual user permission for this task. Never set it by default. Use Claude Code with Claude.ai subscription authentication only, at claude-opus-5-5 medium. Never use Antigravity, API credentials or another provider for Opus. Do not change Claude account or spending settings. Verify exit 0 and the model report. On failure check partial changes, report the issue and continue with authorized alternatives where appropriate. No automatic retry with another Opus provider.

## Astra

The active manager effort is set before a turn. Use it directly whenever possible. Do not rewrite global settings per task or start another session solely to reduce effort. If a per-call effort control is available, choose low for a simple bounded judgment, medium for ordinary coordination, high for consequential cross-component decisions, xhigh for unresolved complex tradeoffs and max only for exceptionally hard problems with a clear payoff.

Only if the user explicitly requests a separate Astra assessment and it justifies the startup cost, use the bundled read-only helper once with a focused, self-contained question. Example from the project directory:

    "$HOME/.agents/skills/orkestra/astra-review" high /absolute/brief.md
    # Windows PowerShell (explicit home path):
    python "$env:USERPROFILE\.agents\skills\orkestra\astra-review" high C:\absolute\brief.md

Choose the effort explicitly. Avoid duplicate reviews, automatic fan-out and long-running modes unless the user requests them. A review is advisory. If it fails, surface the problem and continue with the best available route.

## Verification and recovery

Review concise evidence and targeted findings only: start with changed paths, a short diff summary and focused test outcomes. Avoid rereading unchanged context or pulling long logs into the manager turn. Never skip essential checks to save tokens.

On failure or gaps, send specific feedback to Helium and request verification — do not take over even small fixes unless the user explicitly asks. Raise Helium effort only when a clearer brief is insufficient. Stop unproductive retries and report blockers clearly. Preserve read-only restrictions and existing user changes. Report contributions, verification and unresolved failures concisely. Use actual counters for usage questions and distinguish cached tokens from new work.
