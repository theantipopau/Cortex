# Installing and updating Cortex Overlay

Cortex Overlay is a per-user Windows app. Download
`CortexOverlay-Setup-<version>.exe` from
[the latest release](https://github.com/theantipopau/Cortex/releases/latest).

New to Cortex? Go to **Install**. The next section is for people who already
have a copy.

## Before upgrading by hand

1. **Back up your data.** Quit Cortex Overlay, then copy
   `%APPDATA%\Cortex Overlay` to a safe folder. Paste `%APPDATA%` into File
   Explorer's address bar to find it. The backup includes projects, settings,
   logs and the encrypted credential files. Those credentials only decrypt for
   the same Windows user on the same PC; the backup is for restoring that
   profile, not for moving secrets to another person.
2. **Remove old test installs.** Open **Settings → Apps → Installed apps**, find
   **Cortex Overlay**, and choose **Uninstall**. You can also run
   `%LOCALAPPDATA%\Programs\Cortex Overlay\unins000.exe`. Uninstalling does not
   delete your data in `%APPDATA%\Cortex Overlay`. Every setup uses the same
   application id, so installing over an older copy is an upgrade rather than a
   second installation.
3. **Close every copy.** Close any development window (`npm run electron`) and
   any installed copy before installing or switching projects.

## Install

1. Double-click `CortexOverlay-Setup-<version>.exe`.
2. Windows SmartScreen may say **Windows protected your PC** because the
   installer is not code-signed. Choose **More info**, then **Run anyway**.
3. The installer is per-user and does not ask for administrator approval. It
   installs to `%LOCALAPPDATA%\Programs\Cortex Overlay`. Desktop and startup
   shortcuts are optional.
4. Launch **Cortex Overlay** from the Start menu. A profile migrated from the
   development app keeps its projects and settings; a new profile gets the
   first-run setup dialog.

## Set up the workers (new user)

Open **Settings → Setup check** after the first-run dialog. It lists every
enabled worker as ready or not, and says what to install or sign in to for the
rest. Each person signs in with their own accounts; nothing is shared from
another PC, because saved keys only decrypt for the Windows user who saved them.

| Worker | Install | Sign in |
|---|---|---|
| Claude Sonnet / Haiku (and Cortex itself) | `winget install Anthropic.ClaudeCode` | `claude auth login`, or nothing if Claude Code is already signed in on this PC |
| Freebuff | `npm install -g freebuff freebuff-mcp` (needs Node.js) | run `freebuff` once in a terminal and log in |
| Codex | `npm install -g @openai/codex` | `codex login` |
| GitHub Copilot | `npm install -g @github/copilot` | run `copilot`, then `/login` |
| Antigravity | install Google Antigravity (`agy`) | sign in once |
| Groq, Z.AI, Alibaba | nothing | paste the key in **Settings → Providers** |
| Local LLM | llama.cpp `llama-server` on `127.0.0.1:8080` | none; Settings shows it connected |
| Home Assistant (optional) | nothing | URL and a long-lived token in **Settings → Connections**, then pick the phone and press **Send test** |

**Using your Claude plan.** Cortex runs the Claude Code on your PC with the
sign-in it already has, so there is nothing to link. Setup check shows what it
is signed in with. If it says **API key (billed per use)** and you want your
plan instead, remove the key from **Settings → Providers** or from the
`ANTHROPIC_API_KEY` environment variable, then run `claude auth login`.

**Using Fable as Cortex.** Choose it in **Settings → Cortex → Engine**. Max and
Ultra plans include Fable for up to half of the weekly limit; on Pro it is
charged as usage credits from the first message. It needs a recent Claude Code:
run `claude update` if Cortex does not start on Fable. Commands sent from Home
Assistant use Opus while Cortex is on Fable.

Workers that are not installed are simply not offered to Cortex. In Setup
check, **Copy install command** puts the command on the clipboard; after
running it, press **Check again** (no restart needed). **Sign in** opens that
worker in a Cortex terminal, where its first run asks you to log in.

If **Copy install command** does nothing, the command is also in the table
above; paste it into Windows Terminal or PowerShell.

## Voice (optional)

All of this is in **Settings → Cortex → Voice**.

- **Talking:** the mic button in the title bar, Ctrl+Space in the window, or
  Ctrl+Shift+Space from any app. Press once to start and again to send (it
  stops by itself after 30 seconds). The words go to Cortex as your message.
  Speech becomes text through a local OpenAI-compatible speech server when its
  URL is set, otherwise through Groq's Whisper with the saved Groq key (the
  audio then leaves the PC). Windows must allow desktop apps to use the
  microphone (**Settings → Privacy & security → Microphone**).
- **Hearing:** with **Read Cortex's messages out loud** ticked, each message is
  read in the **Reading voice**. That list holds the Windows voices installed
  on this PC; add British ones (George, Hazel) under Windows **Settings → Time
  and language → Speech → Manage voices**. Esc stops it.
- **Sound pack:** **Choose folder…** takes any CESP / OpenPeon pack (a folder
  with `openpeon.json`). It does not appear in the Reading voice list: it plays
  a short clip for each event (start, acknowledged, done, error, needs you,
  limit) before the message is read. **Play a clip** checks it. Packs keep
  their own licences; Cortex does not ship one.

## Extra MCP servers for workers

Add a server to the project's `.mcp.json` (the same file that holds the Unreal
server), for example:

```json
{ "mcpServers": { "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] } } }
```

Cortex then sees `mcp:github` among Claude Sonnet's and Haiku's powers and can
give it to one job; no other job gets it. Secrets are never copied into a job:
environment entries named like keys or tokens and URL query strings are
dropped, so set tokens as Windows user environment variables instead (for
example `GITHUB_PERSONAL_ACCESS_TOKEN`), then restart Cortex Overlay.

## Run one copy at a time

Each project is claimed with `.cortex\project.lock`, containing the owning
process id and start time. If another copy — development or installed — already
owns the project, the newer copy refuses to start Cortex and shows:

> Another Cortex instance owns this project

Close the other copy, then load the project again. A lock left by a process that
has exited is detected as stale and replaced automatically. Do not delete a lock
while its owner is still running.

## Where data lives

- **Application:** `%LOCALAPPDATA%\Programs\Cortex Overlay`
- **Profile, projects and logs:** `%APPDATA%\Cortex Overlay`
  - `profile.json`, `projects.json`, `setup.json`, `cortex-engine.json`
  - `update-source.json`, `update.log`, `migration.json`
  - `usage-snapshots.json` and `cortex-logs\`
  - Encrypted credentials: `home-assistant.json`, `gemini.json`,
    `groq-key.json`, `zai-key.json`, `alibaba-key.json`
- **Per project:** the project's `.cortex` folder, including `CORTEX.md`,
  `plan.md` and `project.lock`

The installer never removes `%APPDATA%\Cortex Overlay`. To start completely
fresh, back it up first and then delete that folder after uninstalling.

## Phone decisions through Home Assistant

Cortex pushes each decision card to your phone with one button per option (the first three). Tapping a button answers the card.

1. Install the Home Assistant companion app on your phone and sign in.
2. In Cortex, Settings, Connections, Home Assistant: enter the URL and a long-lived access token, then Save.
3. Under Notifications pick your phone from the list (it shows every `notify.mobile_app_*` service), Save, then Send test.
4. The status line should read "Phone buttons: live". Cortex listens for the button taps over Home Assistant's WebSocket API, so no automation or helper is needed.

Answering on the desktop clears the phone notification. Only the question and the option labels go to the phone; never context, paths or task text.

Older setups that used the `input_text.cortex_command` automation keep working ("decide D-29 1" still answers a card), but it is no longer needed.

## Updates

The app checks the GitHub releases at startup and every 24 hours, then shows
the release notes. **Restart to update** verifies the download's SHA-256 and
refuses while a pane, job or Autopilot run is active. Nothing installs until you
click it. Change or clear the source in **Settings → Cortex → App updates**. Version 3.1.7 and
older had no default source: install 3.1.8 once by hand.

## Publish an update (maintainers)

1. Raise `version` in `package.json` and update the installer version.
2. From `installer`, run:

   ```bat
   build-installer.cmd
   ```

   With no arguments it builds the client bundle, stages the app, installs
   production dependencies and compiles the installer.
3. Publish the new installer and its `latest.json` to a folder, for example
   `D:\CortexReleases`:

   ```bat
   build-installer.cmd publish "D:\CortexReleases" "What changed"
   ```

   The publish step copies `CortexOverlay-Setup-<version>.exe` and writes
   `latest.json` with the version, filename, SHA-256, date and notes. Keep both
   files together and do not rename the installer.
4. Attach both files to a GitHub release that is not marked as a pre-release:
   the app reads `releases/latest/download`. For a private folder instead, set
   that folder as the update source in each installed app.
5. Check `%APPDATA%\Cortex Overlay\update.log` if a client does not see the
   release. Installed clients do not install a newer build automatically.

Because the installer is unsigned, SmartScreen can appear again when the
downloaded installer is launched directly. The in-app update runs the same
installer silently after the user chooses **Restart to update**.
