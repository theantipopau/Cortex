# Changelog

Newest first. Installers are on the [releases page](https://github.com/theantipopau/Cortex/releases).

## 3.2.2 (22 December 2026)

This is the first download since 3.2.0, so it includes the 3.2.1 changes below.

### Added

- Cortex shows the model its session is really using, and **Attention** warns when your Claude Code is too old for the newest Claude models.
- With nothing running, the Brain shows each agent's last job and how it ended.
- The skill list in the chat is grouped by where each skill comes from, with your recent ones first.
- **Load earlier messages** in the chat.

### Changed

- The dashboard's top row is shorter, so the Brain has more room.
- The bottom panels start closed and stay the way you leave them. Their figures are in the bar at the bottom.
- Chat and Attention show worker names, such as "Claude Sonnet", instead of ids.
- Slimmer scrollbars, matching text sizes in Settings and the side drawers, and buttons that react when pressed.
- Chat refreshes send only what changed.
- After a restart, the usage log scan continues from a cache instead of starting again.

### Fixed

- The chat and context meter could read another Claude session in the same folder. They now find Cortex's own session.
- A chat draft is kept when you switch tabs.
- The chat opens at the newest message, and the **Latest** button no longer covers the decision card.
- Menus and pop-ups close with Escape or a click outside them.
- The "+N" list of plan limits is no longer cut off.

### Security

- Updated `qs`, `body-parser` and `semver`. `npm audit` reports no known problems.

## 3.2.1 (not released on its own)

- **Chat:** long Cortex sessions open again instead of failing as too large.
- **Chat:** a **Skills** button, a full skill list when you type `/`, and a **Find** button.
- **Brain view:** agents that are offline or not set up are hidden until you choose **Show all**.
- **Brain view:** each agent shows up to five of its jobs as branches. Click one to open the job.

## 3.2.0 (19 December 2026)

- **Skills from other tools:** Cortex reads the skills that Codex, Copilot and other tools install, as well as Claude's, and can hand any of them to any worker.
- Cortex can search its skill list instead of reading all of it.
- **Skills & Tools** has an *Other tools* group.
- The context meter fills toward the point where Cortex compacts.

## 3.1.9 (13 December 2026)

- A worker that keeps hitting a rate limit pauses for longer each time, up to 2 hours.
- Cortex can run from source on macOS and Linux (early).
- Tidier chat box, and clearer labels in the Brain view.

## 3.1.8 (7 December 2026)

- First public download.
- Claude Fable can run Cortex.
- Setup shows which Claude plan you are signed in with.
- Updates come from this repository's releases.
