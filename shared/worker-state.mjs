/** The one availability decision shared by the MCP worker list and the dashboard. */
export function workerAvailability({
  id, enabled = true, connected = true, adapted = true, coolingUntil = 0, quota = null,
  activeEngine = null, running = false, coreBusy = false, authFailed = false, now = Date.now(), probeReason = '', authReason = '',
}) {
  const leftPct = quota && typeof quota.leftPct === 'number' && Number.isFinite(quota.leftPct) ? quota.leftPct : null;
  const isCortex = !!activeEngine && activeEngine === id;
  const exhausted = leftPct !== null && leftPct <= 0;
  let status = 'idle';
  // The active engine is not exempt from executable or quota health. A probe
  // failure must be visible even when Cortex has that engine selected, otherwise
  // the dashboard shows IDLE while every delegate is rejected.
  // Freebuff's plan-hour meter is not a hard provider quota; the existing
  // engine can keep working at its cap. Claude's weekly window is a hard quota.
  const activeFreebuff = isCortex && id === 'freebuff';
  if (exhausted && !activeFreebuff) status = 'exhausted';
  else if (authFailed || !enabled || !connected || !adapted) status = 'off';
  else if (running || coreBusy) status = 'busy';
  else if (coolingUntil > now) status = 'cooldown';
  const available = enabled && connected && adapted && !authFailed && (!exhausted || activeFreebuff) && coolingUntil <= now;
  const reason = available ? ''
    : authFailed ? (authReason || 'auth failed: replace key')
      : !enabled ? 'worker disabled'
        : !connected ? `probe failure: ${probeReason || 'worker executable unavailable'}`
          : !adapted ? 'probe failure: no headless adapter'
            : exhausted ? 'quota exhausted: 0% left'
              : coolingUntil > now ? `cooling down until ${new Date(coolingUntil).toISOString()}` : 'worker unavailable';
  return {
    status,
    isCortex,
    available,
    exhausted,
    authFailed: !!authFailed,
    ...(reason ? { reason } : {}),
  };
}