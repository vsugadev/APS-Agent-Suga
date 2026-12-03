/**
 * The data rule (decided 3 Dec 2026): class data may go to the model — grades, attendance, Google Meet sign-in and
 * activity, homework submissions, Google Classroom details. Contact details, addresses and payment data never do.
 * Everything sent to the model passes through redact(): fields with a contact / address / payment name are dropped,
 * phone numbers and street-like text in any value are masked, links are dropped (not needed, and they can carry tokens),
 * and long lists / texts are cut so one job's prompt stays small.
 */
const DROP_WORDS = new Set(['phone', 'phones', 'mobile', 'cell', 'whatsapp', 'address', 'addresses', 'street', 'city', 'zip', 'zipcode', 'postal', 'postcode',
  'parent', 'parents', 'guardian', 'guardians', 'mother', 'father', 'contact', 'contacts', 'payment', 'payments', 'paypal', 'card', 'amount', 'fee', 'fees',
  'invoice', 'receipt', 'dob', 'birth', 'birthday', 'secret', 'token', 'password', 'cookie', 'url', 'urls', 'link', 'links', 'href', 'photo', 'avatar']);
/** A field is dropped when one WORD of its name (camelCase / snake_case split) is on the list — "feedback" is kept, "parentEmail" is not. */
export function dropKey(k: string): boolean {
  return String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).some((w) => DROP_WORDS.has(w));
}
const PHONE_RE = /(?:\+?\d[\d\s().-]{8,}\d)/g;
const STREET_RE = /\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,4}\s+(?:st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|ct|court|way|pl|place)\b\.?/gi;
const URL_RE = /\bhttps?:\/\/\S+/gi;

export interface RedactLimits { maxArray: number; maxString: number; maxDepth: number }
export const DEFAULT_LIMITS: RedactLimits = { maxArray: 60, maxString: 400, maxDepth: 6 };

export function redactText(s: string, max = DEFAULT_LIMITS.maxString): string {
  let t = String(s).replace(URL_RE, '[link]').replace(PHONE_RE, (m) => (m.replace(/\D/g, '').length >= 9 ? '[phone]' : m)).replace(STREET_RE, '[address]');
  if (t.length > max) t = t.slice(0, max) + '…';
  return t;
}

export function redact(v: unknown, lim: RedactLimits = DEFAULT_LIMITS, depth = 0): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === 'string') return redactText(v, lim.maxString);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (depth >= lim.maxDepth) return '[…]';
  if (Array.isArray(v)) {
    const out = v.slice(0, lim.maxArray).map((x) => redact(x, lim, depth + 1));
    if (v.length > lim.maxArray) out.push('[+' + (v.length - lim.maxArray) + ' more]');
    return out;
  }
  if (typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!dropKey(k)) o[k] = redact(x, lim, depth + 1);
    return o;
  }
  return undefined;
}

/** JSON of `v` after redact(), cut to `maxChars` (whole JSON stays valid: the cut is reported in a field). */
export function compactJson(v: unknown, maxChars: number, lim: RedactLimits = DEFAULT_LIMITS): string {
  let l = { ...lim }, s = JSON.stringify(redact(v, l));
  for (let i = 0; s.length > maxChars && i < 6; i++) { l = { maxArray: Math.max(3, Math.floor(l.maxArray / 2)), maxString: Math.max(60, Math.floor(l.maxString / 1.5)), maxDepth: l.maxDepth }; s = JSON.stringify(redact(v, l)); }
  return s.length > maxChars ? JSON.stringify({ truncated: true, part: s.slice(0, maxChars - 40) }) : s;
}
