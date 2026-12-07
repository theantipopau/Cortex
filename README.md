# Cortex Overlay

A Windows desktop mission control for AI coding agents. One agent, **Cortex**, plans
the work and delegates it to other agents (workers). The app runs the workers, shows
their progress, and asks you when a decision is needed.

## What it does

- **Cortex** runs in a terminal pane on one engine: Claude Code, Codex, GitHub Copilot or Freebuff. It can switch engines by itself when Claude hits its limit.
- **Workers** take delegated jobs: Claude Sonnet and Haiku, Codex, Copilot, Freebuff, Antigravity, Groq, Z.AI, Alibaba and a local LLM (llama.cpp). Each job can get powers: shell (allowed commands only), Unreal Editor, Blender, screen capture, images.
- **Your input** collects every decision and review waiting on you, and can push them to your phone through Home Assistant, with tap-to-answer buttons.
- **Dashboard tabs:** Brain (Cortex and workers live), Summary (plain-English checklist, latest screenshots and evidence, cards Cortex pins for you), Memory (`CORTEX.md`, the plan, past decisions), Timeline, Resource Flow and Model Comparison.
- **Editors:** with your permission the app opens Unreal Editor or Blender for editor jobs, saves after a clean job, and closes an editor it opened before a build.
- **Floating status orb:** a small always-on-top light showing idle, working, paused or needs you.
- **Voice:** Ctrl+Space talks to Cortex (your words go into the CLI). Ctrl+Shift+Space opens **Ask Cortex**, a read-only side chat that answers out loud about live status without touching the CLI or running jobs. Cortex's messages are read out, and an optional sound pack plays a clip for each event.

## Requirements

- Windows 10 or 11.
- Claude Code (`claude`) signed in, or an Anthropic API key in Settings, Providers. Cortex needs one of these.
- Optional: Node.js (for the npm-installed CLIs), Codex, Copilot CLI, Freebuff, Antigravity, Groq / Z.AI / Alibaba keys, llama.cpp, Home Assistant.

## Install

Run `CortexOverlay-Setup-<version>.exe`. On first start Cortex asks for your name and a
project folder. Then open **Settings → Setup check**: it shows what works, copies the
install command for anything missing, and opens a terminal to sign in.

Full steps, including setting up every worker for a new user: [`docs/INSTALL.md`](docs/INSTALL.md).

## Build from source

```
npm install
npm test
npm run electron
```

The installer is built with `installer/build-installer.ps1` (Inno Setup).

## Keys and privacy

Keys and tokens are stored with Windows encryption (Electron safeStorage), only
decrypt for the Windows user who saved them, and are never written to logs. A saved
Anthropic key is billed per token to your API account; with no key, Claude Code uses
its own login. Voice audio goes to Groq's Whisper unless you set a local speech server.

## Licence

MIT. See `LICENSE` and `THIRD_PARTY_NOTICES.md`. Sound packs you add are not part of
Cortex and keep their own licences.
