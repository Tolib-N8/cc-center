<div align="center">

# CC Center

**A macOS workspace for Claude Code: many agents, several accounts, no more `/login`.**

[![CI](https://github.com/Tolib-N8/cc-center/actions/workflows/ci.yml/badge.svg)](https://github.com/Tolib-N8/cc-center/actions/workflows/ci.yml)
![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-black?logo=apple)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A5%2022-5FA04E?logo=node.js&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Русский](README.md) · English

<img src="docs/screenshots/agents.png" alt="Agent tab: permission request, Claude Code terminal and the changes panel with a diff" width="900">

<sub>The interface is in Russian.</sub>

</div>

## Why

When you work with Claude Code all day, three things get in the way:

1. **Usage limits.** An account hits its 5-hour limit, and you `/logout`, `/login` into another one and explain the task again.
2. **Many agents.** Five terminals, and no idea which one is waiting for you and which one finished long ago.
3. **Oversight.** What did the agent change, how much did it spend, when will the limit run out?

CC Center handles all three. It is two tools that work together or on their own:

- **`ccs` and `ccr`**: a tiny dependency-free CLI. It stores the logins of several accounts and switches between them in a second; when a limit is hit it moves to a free account and continues the same session.
- **CC Center.app**: a window where the real `claude` runs in tabs, surrounded by accounts, limits, session history, code changes and a task queue.

## Features

### Agents in tabs
Every tab is the real `claude` in its own folder (through a PTY), not an API wrapper. Commands, plugins and MCP servers work as usual.

- **Status at a glance**: working, waiting for you, answered, failed. A notification and a Dock badge when an agent needs you.
- **Answer permission requests without opening the tab.** "May I run `npm test`?" shows up as a card in the sidebar and above the terminal: **Allow** (⌘⏎), **Always**, **Deny**. The same prompt stays in the terminal, so either place works.
- **Changes panel** (⌘⇧D): files the agent changed, with diffs. Open, revert (new files go to the Trash) or commit everything. For agents in a **git worktree**: merge into main, remove the worktree, ask the agent to open a PR.
- **Model, effort and permission mode per tab.** Claude restarts with the same session and new flags; the global default model is untouched (unlike `/model`).
- **Per-tab usage**: tokens the session has used so far.

### Agent teams: flow map, timeline and feed
When a session runs subagents (for example a `/team` skill with an architect, developers in git worktrees, a reviewer, QA and security), the **Team** button opens a screen with the whole process: a **flow map** (who handed work to whom; agents started in one message share a column; arrows labelled with the handover and animated into running agents), a **timeline** (a lane per agent and for the lead, a tick per tool call coloured by kind, ✗ for errors, the lead's spawns, questions to you and merges; hover and click), and the selected agent's **live feed** (the lead's prompt, its words, every tool call with timing and result, its final report). Built from Claude Code's own subagent transcripts and `.team/<slug>/`.

### Overview of all agents
<img src="docs/screenshots/overview.png" alt="Overview: agent cards with status, last words, tokens and a permission request" width="900">

⌘0 shows every agent as a card: status and for how long, the agent's last words, tokens, changed files. Agents waiting for you come first, and permission requests can be answered right in the card.

### Accounts and limits
<img src="docs/screenshots/usage.png" alt="Usage: limits of two accounts, forecast, 5-hour limit chart for the week, tokens per day" width="900">

- **One-click switching** without `/login`; logins live in the macOS Keychain.
- **5-hour and weekly gauges** with reset times and a **forecast**: "≈ 40 min to the limit at the current pace".
- **Auto-switch on rate limit.** The tab moves to a free account and continues.
- **Switch ahead of time** (90% by default). Idle tabs restart right away, busy ones after they finish.
- **Pause until reset.** When every account is at the limit, the tab waits for the reset and continues by itself.
- **Menu bar** item with the limit, forecast and quick switching.
- **Stats**: limit history, tokens per day and model, top projects.

### Task queue
<img src="docs/screenshots/queue.png" alt="Queue: two tasks scheduled" width="900">

Write a task and choose "when there is room" or a time (say, at night). It starts as a new tab on its own, with a cap on parallel tasks, and the Mac stays awake while tasks wait.

### Session history
<img src="docs/screenshots/sessions.png" alt="Sessions: full-text search and a transcript" width="900">

Every past Claude Code session with full-text search, branches, models and tokens. Resume any of them in a new tab with another preset.

### Also
- **Quick task from any app**: ⌘⇧Space opens the new-task window.
- **Presets** (Fast: Sonnet + low, Deep: Opus + max + plan, Autopilot) and **prompt snippets** (⌘K).
- **Light and dark theme**, following the system.

## Install

Requires macOS (Apple Silicon), [Claude Code](https://docs.claude.com/en/docs/claude-code) and Node.js ≥ 22.

```sh
git clone https://github.com/Tolib-N8/cc-center.git
cd cc-center
npm link        # makes ccs and ccr available globally
ccs setup       # Claude Code hooks in ~/.claude/settings.json (backed up first)

ccs add work        # save the current claude login as "work"
# in claude: /login into the second account
ccs add personal
```

The app:

```sh
cd app
npm install
npx install-electron     # download Electron once
npm run install_app      # build and copy "CC Center.app" to ~/Applications
```

> [!NOTE]
> The app is not signed. The first time a tab opens in Documents, Desktop or Downloads, macOS asks whether CC Center may access that folder. Click Allow, or claude will wait silently.

## CLI

| Command | What it does |
|---|---|
| `ccs` | terminal panel: ↑↓, Enter to switch, `a` add, `d` delete, `r` refresh, `q` quit |
| `ccs use <name>` · `ccs next` | switch account |
| `ccs list` · `ccs status` · `ccs usage` | profiles · active · limits |
| `ccs add` · `ccs rename` · `ccs rm` | manage profiles |
| `ccs setup` · `ccs uninstall-hook` | install / remove hooks |
| `ccr [claude args]` | `claude` with auto-switching on rate limit |

## How it works

```mermaid
flowchart LR
  subgraph App["CC Center.app"]
    UI["React UI + xterm.js"] <-->|IPC| Main["main process<br/>tabs · accounts · git · queue · sessions"]
  end
  Main -->|node-pty| Claude["claude (the real CLI)"]
  Claude -->|Claude Code hooks| Hook["ccs hook"]
  Hook -->|unix socket: status, permissions, rate limit| Main
  Main -->|macOS Keychain| KC[("account logins")]
  Main -->|/api/oauth/usage| API["Anthropic API"]
```

- **Logins.** Claude Code keeps its login in the Keychain (`Claude Code-credentials`) and in `oauthAccount` of `~/.claude.json`; switching replaces both. Before each switch the live login is saved back to its profile, because Claude Code refreshes tokens. Only the Claude login is swapped; MCP server tokens stay.
- **Status and permissions** come from [Claude Code hooks](https://docs.claude.com/en/docs/claude-code/hooks) over a unix socket. The hooks only act for claude started by the app; in a plain terminal they do nothing.
- **Limits** come from the same source as `/usage` in Claude Code.

### Security and privacy
- Tokens live **only in the macOS Keychain** and go nowhere except the Anthropic API for limit checks.
- Keychain writes go through `security -i`, so the secret is not in the process list (long items go through arguments, the way Claude Code itself does it).
- `~/.claude/settings.json` and `~/.claude.json` are backed up to `~/.cc-center/backups` before any change.
- No telemetry, no third-party servers.

## Development

```sh
cd app
npm run typecheck
npm run build && npm test
```

`src/` is the dependency-free core (Keychain, profiles, switching, limits, hooks), `app/electron` the main process, `app/src` the React UI.

## Disclaimer

An independent project, not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic. Use CC Center with your own accounts and within [Anthropic's terms](https://www.anthropic.com/legal).

## License

[MIT](LICENSE)
