'use strict';

// Phone push for a decision card (Home Assistant mobile app). Only the question
// and option labels leave the machine: never context, paths or task text.
// Buttons carry CORTEX_<id>_<optionId>; ha-actions.js answers the card when one is tapped.
// (An older HA automation writing "decide <id> <optionId>" to input_text still works.)
const MAX_ACTIONS = 3; // Android shows three notification buttons

const tagFor = (id) => `cortex-${id}`;

function decisionPush(d) {
  const rec = d.options.find((o) => o.id === d.recommended);
  const extra = d.options.slice(MAX_ACTIONS).map((o) => `${o.id}. ${o.label}`).join('; ');
  const message = [d.question, rec ? `Recommended: ${rec.label}` : '', extra ? `More: ${extra}` : ''].filter(Boolean).join('\n').slice(0, 500);
  return {
    title: `Cortex needs you (${d.id})`,
    message,
    data: {
      tag: tagFor(d.id), channel: 'cortex', importance: d.blocking ? 'high' : 'default',
      actions: d.options.slice(0, MAX_ACTIONS).map((o) => ({ action: `CORTEX_${d.id}_${o.id}`, title: o.label.slice(0, 40) })),
    },
  };
}

/** Removes the phone notification once the decision is answered anywhere. */
const clearPush = (id) => ({ title: 'Cortex', message: 'clear_notification', data: { tag: tagFor(id) } });

/** "decide D-29 1" from the HA remote helper. */
const DECIDE_RE = /^decide\s+(D-\d+)\s+(\d)$/i;

/** 3.1.6 (Alex, 2 Dec): once a phone has Cortex alerts on, Home Assistant decision pushes stop. */
const haDecisionPush = (d, phoneDevicesWithPush) => (phoneDevicesWithPush > 0 ? null : decisionPush(d));

module.exports = { decisionPush, haDecisionPush, clearPush, DECIDE_RE, MAX_ACTIONS };
