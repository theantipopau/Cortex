'use strict';

// What a spoken reply on the phone means (3.1.6). Voice only answers the item in focus (the one
// JARVIS is reading or that is open on screen): an attention matter can be acknowledged at once;
// a decision answer is read back and applies only on a later yes. Anything else, or no focus,
// goes to Cortex as the user's own chat message. Never an "always" rule.
const NUMBERS = { one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4 };
const ACK = /^(?:please )?(?:acknowledge(?:d)?|ok(?:ay)?|done|got it|seen(?: it)?|noted)(?: it| that)?(?: thanks| thank you)?$/;
const YES = /^(?:yes|yeah|yep|yup|sure|go ahead|do it|please do|confirm(?:ed)?|sounds good)(?: please| thanks| thank you)?$/;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
// Lead-ins and tails that do not change the choice: "go with X, please" is "X".
const core = (s) => norm(s)
  .replace(/^(?:ok(?:ay)? |so |um |uh )+/, '')
  .replace(/^(?:let s |lets |please |i ll |i will |we ll )?(?:go with |pick |choose |take |do )?(?:the )?/, '')
  .replace(/(?: please| thanks| thank you)+$/, '')
  .trim();

const isYes = (text) => YES.test(norm(text));

function voiceIntent(text, focus, { options = [], recommended = null } = {}) {
  const message = { kind: 'message', text: String(text || '').trim() };
  const t = norm(text);
  if (!t || !focus || !focus.id) return message;
  if (focus.kind === 'attention') return ACK.test(t) ? { kind: 'ack', id: focus.id } : message;
  if (focus.kind !== 'decision' || !Array.isArray(options) || !options.length) return message;
  const confirm = (o) => ({ kind: 'confirm', id: focus.id, optionId: o.id, say: `${o.label}, shall I?` });
  if (YES.test(t)) { const rec = options.find((o) => o.id === recommended); return rec ? confirm(rec) : message; }
  const c = core(t);
  const n = /^option (\d|one|two|three|four)$/.exec(c) || /^(first|second|third|fourth)(?: one| option)?$/.exec(c);
  if (n) { const o = options[(NUMBERS[n[1]] || Number(n[1])) - 1]; return o ? confirm(o) : message; }
  const hit = options.find((o) => norm(o.label) && core(o.label) === c);
  return hit ? confirm(hit) : message;
}

module.exports = { voiceIntent, isYes };
