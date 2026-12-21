<p align="center">
  <img src="docs/images/banner.png" alt="Cortex: one AI plans the work, your other AIs do it, you make the decisions" width="100%">
</p>

<p align="center">
  <a href="https://github.com/theantipopau/Cortex/releases/latest"><img src="https://img.shields.io/badge/Download-for%20Windows-a78bfa" alt="Download for Windows"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-5eead4" alt="Windows 10 or 11">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-8b93a3" alt="MIT licence"></a>
</p>

## TL;DR

- **What:** a Windows app that runs your AI coding tools as one team. One AI, **Cortex**, plans and hands out jobs. Other AIs, the **workers**, do them.
- **Why:** you use the AI plans you already have. Cheap and free models do the bulk work, so your Claude allowance lasts longer.
- **Get it:** download the installer from [the latest release](https://github.com/theantipopau/Cortex/releases/latest) and run it.
- **You need:** [Claude Code](https://code.claude.com/docs/en/setup) signed in with your own Claude plan. Codex, GitHub Copilot or Freebuff can run Cortex instead.
- **Status:** early public release, so expect rough edges. Please [report problems](https://github.com/theantipopau/Cortex/issues).

![The Cortex dashboard: the Brain view with two workers running, and the Cortex chat on the right](docs/images/dashboard.png)

<sub>Screenshots show sample data.</sub>

## New in 3.2.2

- **Real model names:** Cortex shows the model it is really using, and warns when Claude Code is too old for the newest ones.
- **Better chat:** long sessions open, drafts survive switching tabs, and skills are one click away.
- **Clearer Brain view:** agents you don't use are hidden, running jobs branch off their agent, and idle agents show their last job.
- **Calmer dashboard:** a shorter top row, slimmer scrollbars, and menus that close with Escape.

Every version: [CHANGELOG.md](CHANGELOG.md).

## Get started

1. Install Claude Code and sign in with your Claude account:

   ```powershell
   winget install Anthropic.ClaudeCode
   ```

   ```powershell
   claude auth login
   ```

   If you already use Claude Code on this PC, skip this step. Cortex uses the same sign-in. Keep Claude Code up to date: the newest Claude models need version 2.1.354 or later, and Cortex tells you when yours is too old.

   ```powershell
   winget upgrade Anthropic.ClaudeCode
   ```

2. Download `CortexOverlay-Setup-<version>.exe` from [the latest release](https://github.com/theantipopau/Cortex/releases/latest) and run it. The installer is not code-signed, so Windows may say **Windows protected your PC**. Choose **More info**, then **Run anyway**.
3. Enter your name and pick a project folder. Cortex checks which AI tools are ready and shows what to do about the rest.
4. Tell Cortex what you want done.

<p align="center">
  <img src="docs/images/first-run.png" alt="First-run screen listing the AI tools found, with a command to sign in to Claude" width="46%">
  &nbsp;
  <img src="docs/images/setup-check.png" alt="Setup check in Settings, showing which tools are signed in" width="46%">
</p>

Setting up every worker, voice and phone alerts: [docs/INSTALL.md](docs/INSTALL.md).

## Your Claude plan and Cortex

Cortex starts the Claude Code you installed, and Claude Code handles the sign-in. Cortex never sees your password or login token. **Settings → Setup check** shows what Claude is signed in with, such as "Claude Max plan".

Choose the model that runs Cortex in **Settings → Cortex → Engine**:

| Engine | Good for | Cost |
|---|---|---|
| **Claude Fable** | Hard planning and review, if you have a large allowance | Max and Ultra plans include it for up to half of the weekly limit. On Pro it is charged as usage credits from the first message. |
| **Claude Opus** (default) | Most people | Uses your Claude plan |
| **Claude Sonnet** | Making a plan last longer | Uses your Claude plan more slowly |
| **Copilot, Codex, Freebuff** | When Claude is at its limit, or you have no Claude plan | Uses that tool's plan |

Cortex asks before switching to Fable unless your plan is known to include it, and never picks Fable by itself. With auto-switch on, it steps down from Fable to Opus when half of your week is used. Plan rules can change: see [Claude's help page on Fable](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan).

## What it does

- **Delegates work.** Cortex splits a goal into jobs and picks a worker for each one by difficulty, cost and what is left of each allowance.
- **Shows everything live.** The Brain view shows each worker, its jobs and how much of each plan is used.
- **Shares skills.** Cortex reads the skills that Claude, Codex and Copilot already have on this PC, and can hand any of them to any worker. Type `/` in the chat to pick one.
- **Asks you when it matters.** Decisions and reviews collect in **Your input**, and can go to your phone with buttons to answer.
- **Keeps going at a limit.** Cortex can move to another engine when Claude runs out, and come back after the reset.
- **Runs on its own.** Autopilot works towards a goal for a set time.
- **Works in editors.** With your permission, workers can use Unreal Editor and Blender.
- **Talks.** Speak to Cortex with Ctrl+Space, and have its messages read out.

![The task board: ready, running, blocked, awaiting review and completed tasks](docs/images/tasks.png)

## Workers

| Worker | How it connects |
|---|---|
| Claude Sonnet and Haiku | Claude Code, your Claude plan |
| Codex | Codex CLI, your ChatGPT plan |
| GitHub Copilot | Copilot CLI, your Copilot plan |
| Freebuff, Antigravity | Their own apps and sign-ins |
| Groq, Z.AI, Gemini, OpenRouter, Mistral, Alibaba | An API key you paste into Settings |
| FreeLLMAPI | Found automatically when it runs on this PC; paste its key |
| Local LLM | llama.cpp on this PC |

All workers are optional. Cortex offers jobs only to the ones that are ready.

## Privacy and cost

- Keys are stored with Windows encryption, work only for the Windows user who saved them, and are never written to logs.
- Cortex has no server of its own. Your prompts and code go to the AI providers you turn on. Some free providers may train on what you send; Settings marks them.
- A saved Anthropic or OpenAI API key is billed per use, separately from your plan. Leave it empty to use your plan.
- Voice audio goes to Groq unless you set a local speech server.
- The app checks this repository's releases for updates once a day. Nothing installs until you click **Restart to update**. You can turn the check off in **Settings → Cortex → App updates**.

## Build from source

You need Node.js and, for the installer, Inno Setup 6.

```powershell
npm install
```

```powershell
npm test
```

```powershell
npm run electron
```

`installer\build-installer.cmd` builds the installer.

### macOS and Linux (early)

There is no Mac or Linux installer yet. Cortex can run from source on both with the same three commands. Expect rough edges:

- Updates, the Freebuff balance and closing Unreal or Blender for you are Windows-only for now.
- On Linux, saved API keys need a desktop keyring (GNOME Keyring or KWallet).
- The tests run on Windows, macOS and Linux for every push (`.github/workflows/ci.yml`).

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Cortex is an independent project. It is not made or endorsed by Anthropic, OpenAI, GitHub or any other provider named here. Product names and logos belong to their owners.
