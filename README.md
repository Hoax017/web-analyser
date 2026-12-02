<p align="center">
  <a href="https://hoax017.github.io/web-analyser/"><img src="docs/logo.svg" alt="Web Analyser logo" width="110" height="110" /></a>
</p>

<h1 align="center">Web Analyser: visual network analyser and HTTP request flow graph</h1>

<p align="center">
  <strong>Capture a real Chrome or Firefox, store every HTTP request locally and see how tokens and IDs flow between API calls.</strong><br />
  Free and open source (GPL-3.0) desktop app for Windows, macOS and Linux. Built with Tauri, Rust, SQLite and React Flow.
</p>

<p align="center">
  <a href="https://github.com/Hoax017/web-analyser/releases/latest"><img src="https://img.shields.io/github/v/release/Hoax017/web-analyser?label=release&color=3b82f6" alt="Latest release" /></a>
  <a href="https://github.com/Hoax017/web-analyser/releases"><img src="https://img.shields.io/github/downloads/Hoax017/web-analyser/total?color=34d399" alt="Downloads" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0b1220" alt="Platforms: Windows, macOS, Linux" />
  <a href="https://github.com/Hoax017/web-analyser/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/Hoax017/web-analyser/build.yml?branch=main&label=build" alt="Build status" /></a>
  <a href="https://hoax017.github.io/web-analyser/"><img src="https://img.shields.io/badge/website-hoax017.github.io-60a5fa" alt="Website" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="License: GPL-3.0" /></a>
  <a href="https://github.com/Hoax017/web-analyser/stargazers"><img src="https://img.shields.io/github/stars/Hoax017/web-analyser?style=flat&color=f472b6" alt="GitHub stars" /></a>
</p>

<p align="center">
  <a href="https://hoax017.github.io/web-analyser/"><strong>Website</strong></a> ·
  <a href="https://github.com/Hoax017/web-analyser/releases/latest"><strong>Download</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#mcp-server-connect-web-analyser-to-claude">MCP</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="README.fr.md">Français</a>
</p>

![Web Analyser workspace: request list and graph of data flows between API requests](docs/screenshots/workspace.png)

Web Analyser is a **desktop network analyser** for developers, QA engineers and security testers. Instead of a flat
list of requests like Chrome DevTools, it keeps every request in a local SQLite database and **rebuilds the graph of
data flows** between them: the `token` returned by `/login` and reused by `/me`, the cart ID sent to `/checkout`, and
so on. Useful for API reverse engineering, debugging authentication flows and writing integration tests.

- No proxy and no certificate to install: the app drives the browser directly (Playwright, CDP or WebDriver BiDi).
- All data stays on your machine. No account, no server, no telemetry.
- The interface is available in 10 languages (English, 中文, हिन्दी, Español, العربية, Français, বাংলা, Português,
  Русский, اردو), with a right-to-left layout for Arabic and Urdu. Screenshots show the French UI.

## Features

- **Projects**: list of saved analysis sessions, create a project and start capturing in one click.

  ![Home](docs/screenshots/home.png)

- **Interactive graph**: infinite canvas (zoom, pan), layered or circular layout, re-centering, and "View from this
  node" (right click) to isolate a node and its descendants. Identical requests are merged into a single node with a
  counter.
- **Automatic correlation**: detects values (JWT tokens, IDs, UUIDs...) returned by a response and then reinjected
  into a later request (header, URL parameter, path segment, body). Hover a link's bubble to see the variables
  flowing through it; links can be edited, created and deleted by hand.

  ![Link tooltip](docs/screenshots/link-tooltip.png)

- **Global search** across URLs, request values and response values (SQLite FTS5); matching nodes are highlighted,
  and the "Filter graph" option hides the others.

  ![Search](docs/screenshots/search.png)

- **Virtualized request list** (thousands of entries), resizable panel, identical requests stacked with one tab per
  occurrence, glob display filters (e.g. `/_nuxt/*.js`).
- **Detail view**: headers, parameters, body, JSON response tree, incoming/outgoing data flows, and a
  ready-to-copy POSIX `curl` command to replay the request.

  ![Request detail](docs/screenshots/request-detail.png)
  ![Data flows](docs/screenshots/request-flow.png)

- **Choice of browser**: Chrome driven by Playwright, your own Chrome via CDP, a Playwright Firefox, or your own
  Firefox via WebDriver BiDi.

  ![Browser settings](docs/screenshots/browser-settings.png)

- **MCP server for Claude and other AI assistants**: run the app with `--mcp` and let the assistant query your
  captures and graph, read-only ([details](#mcp-server-connect-web-analyser-to-claude)).

> [!WARNING]
> Captures contain sensitive data (cookies, tokens, typed passwords). They are stored only in the application's data
> folder (`%APPDATA%\dev.webanalyser.app` on Windows) and are never sent anywhere else.

## Install

Download the installer for your system from the
[latest release](https://github.com/Hoax017/web-analyser/releases/latest):

| System | Files |
| --- | --- |
| Windows 10 / 11 (x64) | `-setup.exe` (NSIS) or `.msi` |
| macOS (Apple Silicon and Intel) | `.dmg` |
| Linux (x86_64) | `.AppImage`, `.deb` or `.rpm` |

- **Node.js 20+** and **Google Chrome** (or Firefox) must be installed: the capture agent bundled in the app runs
  with the system `node` (override it with the `WEB_ANALYSER_NODE` environment variable).
- Binaries are not signed: on macOS, right click and choose Open (or `xattr -cr "/Applications/Web Analyser.app"`);
  on Windows, SmartScreen: "More info", then "Run anyway".

The GitHub Actions CI ([`build.yml`](.github/workflows/build.yml)) builds these installers on every push, available as
workflow artifacts. Pushing a `v*` tag (e.g. `git tag v0.1.0 && git push --tags`) creates a draft GitHub release with
these files.

## Usage

1. Create a project on the home page and start the capture: the selected browser opens.
2. Browse the site or app you want to analyse. Requests appear live in the list and in the graph.
3. Follow the links in the graph, search for a value, open a request to see its detail or copy it as `curl`.

Capture browser ("Browser" button on the home page, or the gear icon in the workspace), a global setting stored in
SQLite:

- **Driven Chrome**: Playwright launches Chrome with a dedicated profile (default behaviour).
- **My real Chrome**: CDP connection to your Chrome (`http://127.0.0.1:9222` by default). If nothing is listening,
  the app can open it itself (`--remote-debugging-port` + persistent profile folder); otherwise launch it manually
  with the command shown in the settings. Since Chrome 136, debugging is refused on the default "User Data" profile:
  use a dedicated folder. Stopping the capture does not close this Chrome.
- **Firefox**: a Playwright Firefox (`npm run firefox:install` then `npm run firefox:server`) or your own Firefox
  through WebDriver BiDi.

Display filters (funnel icon): per-project glob patterns (e.g. `/_nuxt/*.js`) matched against the path and the URL;
hidden requests stay in the database and keep feeding the correlation.

### MCP server: connect Web Analyser to Claude

Web Analyser ships a built-in **Model Context Protocol (MCP)** server. Connect it to Claude Code, Claude Desktop or any
MCP client, and the assistant can read your projects, requests and data-flow graph: explain an API, trace where a
token comes from, summarise a user flow or write the integration test for it.

Running the app executable with `--mcp` starts the server headless (JSON-RPC 2.0 over stdio) on the app database
instead of opening the window. It is **read-only** and **local**, and it can run while the GUI is open (SQLite WAL
mode). With Claude Code:

```bash
claude mcp add web-analyser -- "/path/to/web-analyser" --mcp
```

| Tool | What it returns |
| --- | --- |
| `list_projects` | All Web Analyser projects |
| `list_requests` | Captured requests of a project, newest first, with optional search |
| `get_request` | Full detail of one request: headers, bodies, timing |
| `list_occurrences` | Other occurrences of the same request (same method and URL pattern) |
| `get_graph` | Nodes and links (shared variables) between the requests of a project |

Examples of questions: "Which request returns the token used by `/api/me`?", "Summarise the checkout flow of my
ShopDemo project", "Write a Playwright test that replays this login and cart scenario".

## FAQ

**Is Web Analyser free?**
Yes. There is no price, no account and no paid tier. The project is open source under the GPL-3.0 license.

**Does my captured traffic leave my computer?**
No. Captures are stored only in the app's local SQLite database and are never sent anywhere.

**How is it different from Chrome DevTools or an HTTP proxy?**
DevTools shows requests one by one and forgets them, and a proxy needs a certificate to install. Web Analyser drives
the browser directly, keeps every request in a searchable database and links requests together: it shows which value
returned by one call is reused by the next ones.

**Which browsers can it capture?**
Chrome driven by Playwright, your own Chrome through CDP, a Playwright Firefox, or your own Firefox through WebDriver
BiDi.

**Can an AI assistant read my captures?**
Yes. Web Analyser has a built-in, read-only MCP server (`--mcp`): Claude Code, Claude Desktop or any MCP client can
list your projects and requests and read the request graph.

**Which operating systems are supported?**
Windows, macOS (Apple Silicon and Intel) and Linux.

## Development

### Requirements

- Node.js 20+, stable Rust, Google Chrome installed.
- `npm install`

Stack: Tauri v2 (Rust + SQLite), React + strict TypeScript (no `any`, no `@ts-ignore`), Tailwind / shadcn/ui,
React Flow, and a Playwright agent driving the browser.

### Running

```bash
npm run tauri dev      # builds the capture agent, starts Vite and the Tauri app
npm run app:build      # builds the installers into src-tauri/target/release/bundle
npm run app:update     # rebuilds, then silently replaces the installed version (Windows)
npm run firefox:install # installs the Playwright-compatible Firefox (once)
npm run firefox:server  # starts Firefox and its WebSocket server for captures
npm run typecheck      # strict TypeScript (front end + agent)
npm run lint           # ESLint: `any` and `@ts-ignore` are forbidden
npm test               # Vitest
cd src-tauri && cargo test
```

### Architecture

```
capture-agent/            Node + Playwright agent (child process, NDJSON over stdin/stdout)
  src/protocol.ts           Agent <-> Rust contract (mirror of src-tauri/src/capture/protocol.rs)
  src/session.ts            Chrome launch/connection, listens to requestfinished/requestfailed
src-tauri/src/
  commands/                 Tauri commands (projects, requests, graph, capture)
  db/                       SQLite: migrations, projects, requests (+ FTS5 trigram), links, positions
  correlation/              Flow detection: value extraction, type inference (JWT, UUID...)
  capture/                  Agent lifecycle, live insertion + correlation, events
  mcp.rs                    Headless read-only MCP server (--mcp)
  error.rs                  AppError serialized as { kind, message } to the front end
src/
  types/                    Domain model + typed IPC command table
  lib/tauri.ts, api/        Typed `command()`, front-end AppError, API wrappers
  stores/                   Zustand: capture, paginated list, graph, workspace
  features/home/            Project list, creation + capture start
  features/workspace/
    TopBar.tsx              Home, global search, pause/resume
    request-list/           Virtualized infinite-scroll list
    request-detail/         Detail view (headers, query, body, response, flows)
    graph/                  React Flow: nodes, links with bubble/tooltip, link editor, dagre
  components/ui/            shadcn/ui-style components
docs/                     Website (GitHub Pages): https://hoax017.github.io/web-analyser/
```

### Roadmap

- Bundle Node.js (sidecar) to no longer depend on a system install.
- Filters (method, status, domain), HAR export.
- AI-assisted correlation alongside the heuristic engine.

## License

Web Analyser is free software released under the [GNU General Public License v3.0](LICENSE) (GPL-3.0-only).
