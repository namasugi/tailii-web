<p align="right">English / <a href="README.ja.md">日本語</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-light.svg">
    <img src="https://raw.githubusercontent.com/namasugi/tailii-web/main/assets/tailii-logo-light.svg" alt="Tailii" width="280">
  </picture>
</p>

<h1 align="center">tailii-web</h1>

<p align="center">
  Browser client for <a href="https://github.com/namasugi/tailii-host">Tailii</a> to control Claude Code, Codex, and Antigravity sessions on your host
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tailii-web"><img src="https://img.shields.io/npm/v/tailii-web" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="license MIT"></a>
</p>

`tailii-web` is a local web server and browser frontend for working with coding agent sessions running on your macOS or Linux machine. Session lifecycle and agent control are handled by [`tailii-host`](https://github.com/namasugi/tailii-host).

## Quick start

Prerequisites: macOS or Linux, Node.js 22.13+, and at least one supported agent CLI (`claude`, `codex`, or `agy`) installed and signed in on the host.

Run the launcher on your host machine. On first run, it installs `tailii-web` into `~/.tailii/web` and starts the server:

```sh
npx tailii-host web
```

Open `http://127.0.0.1:47832/` in your browser.

### Accessing from another device (Tailscale)

The server binds only to `127.0.0.1`. To open it from a phone or another computer on your tailnet, run the `tailscale serve` command printed at startup:

```sh
tailscale serve --bg http://127.0.0.1:47832
```

WebSocket requests from `https://*.ts.net` origins are allowed without extra flags.

### Installing as an app (PWA)

Add the page to your home screen (Safari on iPhone: Share → Add to Home Screen) or install it from the address bar in desktop Chrome to run it in its own window. Open it through the HTTPS address from `tailscale serve` when installing from another device. It still needs a connection to your host; there is no offline mode.

### Updates

When started through `npx tailii-host web`, the web client updates itself. A new version is swapped in at startup, and while it is running whenever no browser is connected. If a new version appears while a browser is connected, an Update action shows up in Notices (the bell). Versions that the host version cannot run are not installed; Notices says the host needs an update instead.

Turn automatic updates off under Preferences → Web Client Updates, or with `npx tailii-host web --no-auto-update`. After a swap, pages left open reload on their own (a page with unsent text waits until the text is gone). An installed app also checks for a new build each time it returns to the foreground.

### Standalone launch and demo mode

If `tailii-host` (v0.26.0+ recommended) is already on your `PATH`, you can run `tailii-web` directly:

```sh
npx tailii-web --port 47832
```

A standalone launch does not update itself (run `npx tailii-web@latest` to fetch a newer version).

To inspect the UI without connecting to a host, click the connection badge in the top bar and switch to **Demo mode**. Sample sessions, approvals, review cards, and API responses run locally in the browser.

## What it does

### Sessions and agent control

- **Supported agents**: Claude Code, OpenAI Codex, and Antigravity (`agy`, when available on the host). Create sessions by browsing host directories or entering a path.
- **Chat**: Send prompts, watch live response previews, attach or paste images and files, answer agent questions, allow or deny tool calls, and interrupt running turns.
- **History**: Conversations open at the latest message and load older history as you scroll up, with a button to jump back to the bottom. Consecutive tool calls are grouped into one expandable row.
- **Progress**: The live view shows whether the agent is thinking, running a tool, or responding, including elapsed time and tool count for agents without a terminal preview (`agy`).
- **Session settings**: Change model, permission/sandbox policy, mode, and reasoning effort.
- **List and search**: Filter by agent source (Claude / OpenAI / API) and state (running, waiting for input, unread, worktree), pin sessions, save custom filter tabs, and search across sessions.
- **Usage and notices**: View account usage, host version and `doctor` diagnostics, host/CLI update notices with auto-update toggles, and pending `ops` approval requests from the top bar.
- **Layout**: The session list and the open conversation sit side by side on wide screens (720 px and up) and switch to a single column on narrow ones.
- **Disconnect handling**: Last known working states stay visible while WebSocket is disconnected and reconcile with the host once reconnected.

### Kyubi stage, language, and audio

Up to nine sessions are mapped onto the tails of the Kyubi stage, indicating running, attention-needed, and error states by color and motion. Click or tap the character (or focus and press Enter / Space) to switch between standing and lying poses. Walking, gaze tracking, and lip-sync are reduced when `prefers-reduced-motion` is enabled, and environments without WebGL fall back to static artwork.

From the Preferences sheet (slider icon in the top bar), you can configure:

- UI language (Japanese / English, initialized from browser locale)
- Sound effects on/off and volume (Web Audio synth and bundled MP3 assets)
- Per-event Kyubi voice clips (Japanese / English MP3) and volume, with lip-sync during playback

### Review Cards

In standard Claude Code and Codex sessions, agents can present visual check items as individual cards. Swipe right (or click) for OK, swipe left to flag an issue, and submit all feedback back to the session in one batch.

- Freehand drawing annotations on images and HTML cards (with pinch-zoom and undo/redo)
- Opt-in auto-generation (off by default, scoped to messages sent from this browser) and on-demand requests

### Workspace tools

Tools open alongside conversations and can be parked in the minimized dock while switching tasks:

- **File browser**: Browse and read files under the host working directory
- **Git diff**: Working tree status, unified diff view, commit history, branch switching, and discard
- **Image preview & media player**: Zoomable image inspection and HTTP Range streaming for host audio/video (up to 512 MB, with floating mini-player and repeat mode)
- **Web preview tunnel**: Proxy local dev servers running on the host (HTTP + WebSocket) into the browser, listed by page title when available

### API workflows

- **Run via API**: Send prompts to Claude Messages or OpenAI Responses, or generate and edit images with OpenAI image models. API keys are resolved on the host via auto-detection, file path, or environment variable name—never entered in the browser.
- **Claude API Work**: Run terminal-free Claude Agent SDK sessions with per-turn and cumulative budget limits, and hand off between regular Claude Code sessions and API Work on supported hosts.

### Mobile navigation

Supports edge-swipe back navigation, pull-down sheet dismissal, keyboard swipe-down dismissal, and browser Back history integration.

## Architecture and security

- **Loopback only**: Binds strictly to `127.0.0.1`. Remote access is expected to pass through an authenticated channel such as `tailscale serve` or SSH port forwarding.
- **Origin enforcement**: `/ws` allows `http://localhost:<port>`, `http://127.0.0.1:<port>`, `http://[::1]:<port>` (matching the server's listen port), HTTPS loopback (`:443` or listen port), and `https://*.ts.net` by default. Pass `--allow-origin` for additional origins (such as `http://localhost:5173` during `npm run dev` or a reverse proxy).
- **Process model**: Each WebSocket connection spawns `tailii-host engine` for sessions and questions, and opens per-session `tailii-host serve --session <name>` channels for tool approvals, all multiplexed over `/ws`.
- **HTTP endpoints**: Serves static assets (with Brotli/gzip compression), `/health`, `/ws`, `/media/<token>` (ephemeral token-gated media streaming), and `/tunnel/<token>` (local dev server HTTP/WebSocket proxy).
- **Where data lives**:
  - Browser (`localStorage` / `sessionStorage`): language and audio preferences, Kyubi pose, connection settings, filter tabs, review card drafts, and Direct API history
  - Browser (IndexedDB): a cache of recent conversations (up to 300 entries each, 50 conversations) and files opened in the file browser (up to 1 MB each, 60 files), so they reopen without a full re-download. Conversations and files each have a 50 MB total limit across all hosts, and the least recently used entries are removed first when it is exceeded. Conversations are kept for 3 days after they were last opened or updated, and files for 3 days after they were saved and only while their size and modification time still match the host. On a shared device, clear the site data in the browser to remove them
  - Host: uploaded chat/API attachments (pruned after 30 days), generated Direct API image originals (kept up to 7 days), and API keys (read only on the host, never sent to the browser)
- **Differences from the iOS app**: Runs directly on the host so SSH/QUIC pairing is not needed. Background push notifications are not supported.

## CLI options and environment variables

### `tailii-web`

| Option | Default | Description |
| --- | --- | --- |
| `--port <port>` | `47832` | Listen port (`0`–`65535`) |
| `--static-dir <dir>` | Bundled `dist` | Directory of built static frontend files |
| `--allow-origin <origin>` | None | Additional WebSocket Origin to allow (repeatable) |
| `--host-cli <path>` | `tailii-host` on `PATH` | JavaScript entry point for `tailii-host` |
| `--help`, `-h` | — | Show help |

### `tailii web` (`tailii-host` launcher)

| Option | Default | Description |
| --- | --- | --- |
| `--port <port>` | `47832` | Port forwarded to `tailii-web` |
| `--allow-origin <origin>` | None | Allowed Origin forwarded to `tailii-web` (repeatable) |
| `--package <name>` | `tailii-web` | npm package name to install |
| `--version <version>` | `latest` | Package version to install |
| `--package-dir <dir>` | None | Run directly from a local package directory |
| `--install-dir <dir>` | `~/.tailii/web` | Managed install prefix |
| `--update` | — | Update the installed package |
| `--help`, `-h` | — | Show help |

### Environment variables

- `TAILII_HOST_CLI` / `TAILII_HOST_NODE`: Path to the `tailii-host` CLI script and Node binary spawned by `tailii-web` (set automatically by `tailii web`)
- `TAILII_WEB_PACKAGE_DIR`: Local package directory alternative to `--package-dir` for `tailii web`

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run serve
```

Use `npm run dev` for the Vite dev server, which proxies `/ws`, `/health`, `/media`, and `/tunnel` to `http://127.0.0.1:47832`. To test a local checkout via `tailii-host`, run `tailii web --package-dir .`.

Development-only pages (omitted from production builds and the npm package):

- `/#review-demo` — Review Cards demo dataset (settings are not saved to normal storage)
- `/kyubi-lab.html` — Kyubi expression, gaze, lip-sync, and lighting inspector

## License

MIT ([LICENSE](LICENSE))

Some UI icons are from [Tabler Icons](https://tabler.io/icons) (MIT License, Copyright (c) 2020-2025 Paweł Kuna). License files are included at `public/api-icons/LICENSE.txt` and `public/review-icons/LICENSE.txt`.
