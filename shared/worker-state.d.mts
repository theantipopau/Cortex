export interface AvailabilityInput {
  id: string;
  enabled?: boolean;
  connected?: boolean;
  adapted?: boolean;
  coolingUntil?: number;
  quota?: { leftPct?: number | null; resetsAt?: string | null } | null;
  activeEngine?: string | null;
  running?: boolean;
  coreBusy?: boolean;
  authFailed?: boolean;
  now?: number;
  probeReason?: string;
  /** Shown instead of "auth failed: replace key", e.g. an API key out of credit. */
  authReason?: string;
}

export interface Availability {
  status: "idle" | "busy" | "cooldown" | "exhausted" | "off";
  isCortex: boolean;
  available: boolean;
  exhausted: boolean;
  authFailed: boolean;
  reason?: string;
}

export function workerAvailability(input: AvailabilityInput): Availability;