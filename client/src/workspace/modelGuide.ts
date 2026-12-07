import guide from "../../../shared/model-guide.json";

export type ModelCost = "low" | "standard" | "premium";
export type ModelEditReliability = "strong" | "standard" | "unverified";

export interface ModelGuideEntry {
  name: string;
  short: string;
  bestFor: string[];
  avoidFor: string[];
  edit: ModelEditReliability;
  cost: ModelCost;
  dailyLimit: number | null;
  selectable: boolean;
  paidPlan?: boolean;
  defaultFor: string[];
  note: string;
}

export const MODEL_GUIDE = guide.models as ModelGuideEntry[];
export const MODEL_GUIDE_NOTE = guide.note;

export function guideFor(name?: string | null): ModelGuideEntry | undefined {
  if (!name) return undefined;
  return MODEL_GUIDE.find((m) => m.name === name);
}

/** Compact text for the composer under the selected model. */
export function guideSummary(name?: string | null): string {
  const m = guideFor(name);
  if (!m) return "";
  const limits = m.paidPlan ? "paid plan required" : m.dailyLimit ? `${m.dailyLimit} session/day` : "";
  return [m.bestFor.slice(0, 2).join(", "), m.cost, limits].filter(Boolean).join(" · ");
}
