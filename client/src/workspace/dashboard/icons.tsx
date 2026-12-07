import claudeUrl from "../../assets/brand/claude.png";
import openaiUrl from "../../assets/brand/openai.svg";
import groqUrl from "../../assets/brand/groq.svg";
import zaiUrl from "../../assets/brand/zai.svg";
import alibabaUrl from "../../assets/brand/alibaba.png";
import freebuffUrl from "../../assets/brand/freebuff.png";
import antigravityUrl from "../../assets/brand/antigravity.png";
import llamaUrl from "../../assets/brand/llama.svg";
import githubUrl from "../../assets/brand/github-invertocat-white.svg";
import { providerOf } from "./model";

/**
 * Official provider marks, stored unmodified in client/src/assets/brand and
 * credited in NOTICE-icons.md. The content bounds are measured from each
 * asset's real alpha channel at build-review time, then every mark is scaled
 * so its longest content edge fills the same 60% box inside the badge.
 * Alex requested the official white GitHub Invertocat for the Copilot worker;
 * the node stays labelled Copilot inside the neutral provider badge.
 */
interface Mark {
  src: string;
  width: number;
  height: number;
  left: number;
  top: number;
  contentWidth: number;
  contentHeight: number;
}

const MARKS: Record<string, Mark> = {
  claude: { src: claudeUrl, width: 192, height: 192, left: 4, top: 4, contentWidth: 184, contentHeight: 184 },
  openai: { src: openaiUrl, width: 716, height: 716, left: 180, top: 180, contentWidth: 356, contentHeight: 356 },
  groq: { src: groqUrl, width: 33, height: 33, left: 0, top: 0, contentWidth: 33, contentHeight: 33 },
  zai: { src: zaiUrl, width: 30, height: 30, left: 0, top: 0, contentWidth: 30, contentHeight: 30 },
  alibaba: { src: alibabaUrl, width: 32, height: 32, left: 0, top: 0, contentWidth: 32, contentHeight: 32 },
  freebuff: { src: freebuffUrl, width: 512, height: 512, left: 0, top: 0, contentWidth: 512, contentHeight: 512 },
  google: { src: antigravityUrl, width: 276, height: 276, left: 38, top: 46, contentWidth: 200, contentHeight: 184 },
  local: { src: llamaUrl, width: 250, height: 250, left: 44, top: 14, contentWidth: 164, contentHeight: 211 },
  copilot: { src: githubUrl, width: 98, height: 96, left: 0, top: 0, contentWidth: 98, contentHeight: 95 },
};

export function ProviderLogo({ id, size = 20 }: { id: string; size?: number }) {
  const meta = providerOf(id);
  const mark = meta.logo ? MARKS[meta.logo] : undefined;
  if (!mark) {
    return (
      <span className="dash-provider-logo" title={`${meta.provider} · lettered badge`} aria-label={`${meta.provider} logo`} role="img">
        <span className="dash-provider-letter" aria-hidden="true">{meta.initials}</span>
      </span>
    );
  }
  // The image is object-fit contained first, then scaled by the inverse of its
  // measured content fraction so the artwork, not the transparent padding,
  // occupies the box. The translation recentres off-centre artwork.
  const longest = Math.max(mark.contentWidth, mark.contentHeight);
  const scale = Math.max(mark.width, mark.height) / longest;
  const unit = size / longest;
  const translateX = -((mark.left + mark.contentWidth / 2) - mark.width / 2) * unit;
  const translateY = -((mark.top + mark.contentHeight / 2) - mark.height / 2) * unit;
  return (
    <span
      className="dash-provider-logo"
      style={{ width: size, height: size }}
      title={`${meta.provider} · official mark`}
      aria-label={`${meta.provider} logo`}
      role="img"
    >
      <img
        src={mark.src} alt="" draggable={false}
        style={{
          width: size, height: size, objectFit: "contain", display: "block",
          transform: `translate(${translateX}px, ${translateY}px) scale(${scale})`,
          transformOrigin: "50% 50%",
        }}
      />
    </span>
  );
}

export function ProviderBadge({ id, size = 34 }: { id: string; size?: number }) {
  const meta = providerOf(id);
  const marked = !!(meta.logo && MARKS[meta.logo]);
  // No bundled mark (a provider added from the registry): a letter tile tinted with its accent.
  // A bundled logo goes in assets/brand and MARKS, and the provider's meta names it.
  const tile = !marked && /^#[0-9a-f]{6}$/i.test(meta.accent) ? { backgroundColor: `${meta.accent}26`, borderColor: `${meta.accent}66` } : {};
  return (
    <span
      className="dash-provider-badge"
      style={{ width: size, height: size, color: meta.accent, ...tile }}
      title={`${meta.provider}${marked ? " · official mark" : " · lettered badge"}`}
    >
      <ProviderLogo id={id} size={size * 0.6} />
    </span>
  );
}
