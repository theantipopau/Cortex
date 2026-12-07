'use strict';

const MAX_BODY = 800;

function header(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const found = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return found ? headers[found] : null;
}

/** Retry-After is either delta-seconds or an HTTP date. Keep the raw value for the log. */
function retryAfter(headers, at = Date.now()) {
  const raw = header(headers, 'retry-after');
  if (raw === null || raw === undefined || String(raw).trim() === '') return { raw: null, ms: null };
  const text = String(raw).trim();
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds >= 0) return { raw: text, ms: Math.round(seconds * 1000) };
  const date = Date.parse(text);
  return { raw: text, ms: Number.isFinite(date) ? Math.max(0, date - at) : null };
}

function redact(text) {
  return String(text == null ? '' : text)
    .replace(/("(?:api[_-]?key|authorization|token|secret|password)"\s*:\s*")[^"]*"/gi, '$1[redacted]"')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/\b(?:sk|gsk|key)-[A-Za-z0-9_-]{8,}\b/gi, '[redacted]')
    .replace(/([?&](?:key|token|api_key|access_token)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .slice(0, MAX_BODY);
}

/** Read a 429 response once and retain only the fields the job log and cooldown need. */
async function rateLimitInfo(response, at = Date.now()) {
  let text = '';
  try { text = await response.text(); } catch { /* a body is optional */ }
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* raw text is still useful */ }
  const retry = retryAfter(response.headers, at);
  return {
    status: response.status,
    retryAfter: retry.raw,
    retryAfterMs: retry.ms,
    requestId: header(response.headers, 'x-request-id') || header(response.headers, 'request-id')
      || header(response.headers, 'x-amzn-requestid') || (body && (body.request_id || body.id)) || null,
    body: redact(text),
  };
}

module.exports = { rateLimitInfo, retryAfter, redact };