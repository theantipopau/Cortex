# Third-party notices

Cortex Overlay is released under the MIT licence (see `LICENSE`).

## Original project

Cortex Overlay began as a fork of Claude-Code-Agent-Monitor by Son Nguyen
(https://github.com/hoangsonww/Claude-Code-Agent-Monitor), MIT licence. Its
copyright notice is kept in `LICENSE`. Most of the original server, web pages and
tooling have since been removed; the usage collectors in `electron/collectors/`
and parts of the client styling come from it.

## Brand icons

Provider logos and their terms are listed in `NOTICE-icons.md`.

## Bundled packages

| Package | Licence | Used by |
|---|---|---|
| @modelcontextprotocol/sdk | MIT | app |
| @xterm/headless | MIT | app |
| node-pty | MIT | app |
| electron (with Chromium; its licences ship as `LICENSES.chromium.html`) | MIT | app |
| react, react-dom | MIT | UI |
| i18next, react-i18next, i18next-browser-languagedetector | MIT | UI |
| @xterm/xterm, @xterm/addon-fit, @xterm/addon-unicode11, @xterm/addon-webgl | MIT | UI |
| d3 | ISC | UI |
| d3-sankey | BSD-3-Clause | UI |
| lucide-react | ISC | UI |
| @fontsource/geist-mono, geist-sans, inter, jetbrains-mono | OFL-1.1 | UI |

Each package's full licence text is in its folder under `node_modules` and in the
installed app under `resources/app/node_modules`.
