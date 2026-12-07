# Icon credits

- UI icons: [Lucide](https://lucide.dev/) — ISC/MIT, via `lucide-react`.
- Fonts: Geist Sans, Geist Mono, Inter and JetBrains Mono, SIL Open Font License, via Fontsource. Geist Sans and Geist Mono are the desktop UI faces; JetBrains Mono remains the terminal face.

## Provider marks

Every mark below was downloaded from the owner's official site or brand page on
**2026-11-04**, stored unmodified under `client/src/assets/brand/`, and rendered
as an `<img>` inside the existing neutral circular badge. Nothing is hot-linked
and nothing was traced, recoloured or redrawn. These are trademarks of their
owners, used only to identify the service each worker talks to.

| Provider | File | Official source | Guidelines / licence |
| --- | --- | --- | --- |
| Anthropic / Claude | `claude.png` (192×192) | https://claude.com/icon.png | https://brand.anthropic.com |
| OpenAI | `openai.svg` (Blossom, white) | https://openai.com/brand/ → https://cdn.openai.com/brand/openai-logos.zip (`OAI_OpenAI-Blossom_White.svg`) | https://openai.com/brand/ |
| Groq | `groq.svg` | https://groq.com/favicon.svg | https://groq.com/trademark-policy |
| Z.AI | `zai.svg` (30×30) | https://z-cdn.chatglm.cn/z-ai/static/logo.svg (the shortcut icon served by https://z.ai/) | https://docs.z.ai/ |
| Alibaba Cloud | `alibaba.png` (32×32) | https://img.alicdn.com/tfs/TB1ugg7M9zqK1RjSZPxXXc4tVXa-32-32.png (the shortcut icon served by https://www.alibabacloud.com/) | https://www.alibabacloud.com/ |
| Freebuff | `freebuff.png` (512×512) | https://freebuff.com/brand/freebuff-mark.png | https://freebuff.com/ |
| Google Antigravity | `antigravity.png` (276×276) | https://antigravity.google/assets/image/antigravity-logo.png | https://about.google/brand-resources/ |
| llama.cpp | `llama.svg` | https://github.com/ggml-org/llama.cpp/blob/master/media/llama1-icon-transparent.svg | https://github.com/ggml-org/llama.cpp/blob/master/LICENSE (MIT) |
| GitHub / Copilot | `github-invertocat-white.svg` (98×96) | https://brand.github.com/GitHub_Logos.zip → `GitHub Logos/SVG/GitHub_Invertocat_White.svg` | https://brand.github.com/foundations/logo |

Claude, Claude Sonnet and Claude Haiku share the Claude mark. A 10 px `S` or
`H` tag inside the badge identifies the smaller models; Opus has no tag.

Each mark is scaled from its measured alpha/content bounds so the artwork, not
its transparent padding, fills the same 60% box. Groq, Freebuff, Codex and
llama.cpp therefore render at the same visual size even though their source
canvases differ.

## GitHub Copilot mark decision

Alex explicitly requested the official GitHub Invertocat for the Copilot worker
on 2026-11-04. The file is the unmodified white SVG from GitHub's official
`GitHub_Logos.zip` brand download, stored locally with the other provider marks.
It is rendered inside the same neutral provider badge and the worker/node label
remains **Copilot**, so the mark identifies the provider behind that worker and
does not present Cortex itself as GitHub software or a GitHub-endorsed product.
The white variant follows GitHub's logo-color guidance; it is not recoloured or
redrawn. GitHub and Invertocat are trademarks of GitHub, Inc. Source and usage
guidance: https://brand.github.com/foundations/logo (read 2026-11-04).

## Providers without an official mark

- Any provider without an entry above (and the fallback provider id) keeps the
  lettered badge.

The previous Simple Icons paths (`simple-icons`, CC0) are no longer used by the
dashboard; the package was removed from the client dependencies.
