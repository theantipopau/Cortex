# Cortex Overlay installer

Standalone Windows build of the Overlay desktop app: the Electron runtime, the
built client, `electron/`, `server/`, `shared/` and production dependencies,
packaged by Inno Setup.

## Build

```
installer\build-installer.cmd
```

No arguments builds the client, stages the app and compiles the installer to
`installer\dist\CortexOverlay-Setup-<version>.exe`.

| Command | Effect |
| --- | --- |
| `installer\build-installer.cmd` | Build, stage and compile |
| `installer\build-installer.cmd stage` | Build and stage only |
| `installer\build-installer.cmd clean` | Remove `installer\build` first, then build |

Requirements: Node and npm, the project's `node_modules` (Electron's dist is
copied from it), and Inno Setup 6 (`ISCC.exe` in
`%LOCALAPPDATA%\Programs\Inno Setup 6` or on `PATH`).

## What the installer does

- Installs per user under `{localappdata}\Programs\Cortex Overlay`; no
  elevation, no all-users mode.
- Uses one stable `AppId`, so a new version replaces the previous install.
- Closes a running copy through the Restart Manager before replacing files.
- Offers optional desktop and startup shortcuts (both unchecked).
- Removes only `resources\app` on upgrade, so stale code cannot linger; it
  never wipes the install folder on uninstall and never touches app data.

App data lives in `%APPDATA%\Cortex Overlay`, outside the install folder. A
development checkout uses Electron's own `%APPDATA%\Electron` profile, so the
standalone app starts with its own settings.

## Layout

- `Overlay.iss` — installer script.
- `build-installer.ps1` — staging and compile.
- `build-installer.cmd` — one-command wrapper.
- `build\app` and `dist` are generated and git-ignored.
