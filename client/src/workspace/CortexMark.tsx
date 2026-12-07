import { useId } from "react";

/**
 * The Cortex mark, "Folds and team": two nested folds forming a C around a bright core (the mind),
 * with four points in the opening (its team). Geometry: folds-mark.html symbol m2, 48x48.
 * Below 24 px the inner fold is dropped so the mark stays legible (chat avatar, tray, favicon).
 */
export function CortexMark({ label = "Cortex", size = 24, className = "ws-mark" }: { label?: string; size?: number; className?: string }) {
  const id = `cortex-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const small = size < 24;
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return (
    <svg className={className} {...a11y} width={size} height={size} viewBox="0 0 48 48" fill="none" data-variant={small ? "small" : "full"}>
      <defs>
        <linearGradient id={id} x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse">
          <stop stopColor="#a78bfa" /><stop offset="1" stopColor="#5eead4" />
        </linearGradient>
      </defs>
      <g stroke={`url(#${id})`} strokeLinecap="round" strokeWidth={small ? 4.2 : 3.4}>
        <path data-part="fold" d="M34.5 12a16 16 0 1 0 0 24" />
        {!small && <path data-part="fold" d="M29.8 17a9.4 9.4 0 1 0 0 14" opacity=".75" />}
      </g>
      <circle data-part="core" cx="24" cy="24" r={small ? 5 : 3.6} fill={`url(#${id})`} />
      <circle data-part="team" cx="38.2" cy="9.6" r={small ? 3 : 2.3} fill="#a78bfa" />
      <circle data-part="team" cx="41.6" cy="18" r={small ? 2.8 : 2.1} fill="#8fb6ee" />
      <circle data-part="team" cx="41.6" cy="30" r={small ? 2.8 : 2.1} fill="#76d2dc" />
      <circle data-part="team" cx="38.2" cy="38.4" r={small ? 3 : 2.3} fill="#5eead4" />
    </svg>
  );
}

/** The mark plus CORTEX in Sora 700. */
export function CortexWordmark({ size = 24 }: { size?: number }) {
  return <span className="cortex-wordmark"><CortexMark size={size} label="" />CORTEX</span>;
}
