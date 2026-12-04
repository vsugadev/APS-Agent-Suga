/**
 * v0.3.0 — question classification: PUBLIC_KNOWLEDGE | STUDENT_SPECIFIC | ADMIN_UPDATE | UNKNOWN.
 * Deterministic rules first (English and Tamil); a question the rules cannot settle is asked to the local model with a one-word
 * answer. If the model is not available, an unclear question is treated as STUDENT_SPECIFIC — the safe side (it only asks for
 * verification; it never reveals anything).
 */
import type { LocalLlm } from './llm';
import { UPDATE_PREFIX } from './priority';

export type Category = 'PUBLIC_KNOWLEDGE' | 'STUDENT_SPECIFIC' | 'ADMIN_UPDATE' | 'UNKNOWN';

const CHILD = /\b(my|our)\s+(child|children|kid|kids|son|sons|daughter|daughters|student|students|boy|girl)\b|\b(his|her)\s+(grade|grades|marks?|scores?|attendance|homework|assignments?|class|classes|teacher|nilai|progress|report)\b|என்\s*(மகன்|மகள்|குழந்தை|பிள்ளை|மாணவ)|என்னுடைய\s*(மகன்|மகள்|குழந்தை|பிள்ளை)|(மகனின்|மகளின்|குழந்தையின்|பிள்ளையின்)/iu;
const DATA = /\b(class|classes|grades?|marks?|scores?|attendance|absent|absences|present|late|homework|assignments?|missing|submitted|turned in|classroom|report card|progress|teacher|nilai|level|class time|class link|meet link|doing)\b|வருகை|மதிப்பெண்|வீட்டுப்பாட|பணி|வகுப்பு|ஆசிரியர்|நிலை|தரம்|முன்னேற்ற/iu;
const PROCESS = /\b(register|registration|re-?register|enrol+|re-?enrol+|enrol+ment|admission|admit|sign\s?up|join|renew|renewal|fee|fees|pay|payment|cost|tuition|books?|syllabus|curriculum|calendar|holidays?|volunteer|age limit|eligib\w*)\b|பதிவு|சேர்க்கை|சேர்க்க|கட்டணம்/iu;
const PERSONAL_DATA = /\b(grades?|marks?|scores?|attendance|absent|absences|late|homework|assignments?|missing|submitted|report card|progress|teacher|doing|result|results)\b|வருகை|மதிப்பெண்|வீட்டுப்பாட|முன்னேற்ற|ஆசிரியர்/iu;
const STUDENT_EMAIL = /\b[\w.+-]+@avvaiyarpadasalai\.org\b/i; // any APS address in a question (staff addresses included: never answered from public knowledge)
const APS_ID = /\bAPS[-\s]?\d{3,}\b|\b\d{10,13}\b/i;
const NAME_POSSESSIVE = /\b[A-Z][a-z]{1,30}'s\s+(current\s+)?(grade|grades|marks?|scores?|attendance|homework|assignments?|class|classes|teacher|nilai|progress|report)\b/;

const KNOWN = new Set(['APS', 'AY', 'Nilai', 'Tamil', 'English', 'Google', 'Classroom', 'Meet', 'Parent', 'Portal', 'Dashboard', 'Avvaiyar', 'Padasalai', 'American', 'Charitable', 'Society', 'ACTS', 'Zoom', 'PayPal', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'I', 'EST', 'PST', 'Suga', 'Ask']);
function properName(s: string): boolean {
  const w = s.split(/\s+/).slice(1).map((x) => x.replace(/[^A-Za-z']/g, '').replace(/'s$/, ''));
  return w.some((x) => /^[A-Z][a-z]{2,}$/.test(x) && !KNOWN.has(x));
}

export interface ClassifyContext { source: 'dashboard' | 'portal' }

export function classifyByRules(q: string, ctx: ClassifyContext): Category | 'MAYBE_STUDENT' {
  const s = String(q || '').trim();
  if (!s) return 'UNKNOWN';
  if (UPDATE_PREFIX.test(s)) return 'ADMIN_UPDATE';
  if (STUDENT_EMAIL.test(s) || APS_ID.test(s)) return 'STUDENT_SPECIFIC';
  if (NAME_POSSESSIVE.test(s)) return 'STUDENT_SPECIFIC';
  const child = CHILD.test(s), data = DATA.test(s);
  // v0.4.0: "how do I register my child again?", "what is the fee for my kids?" are public questions about APS processes
  if (child && PROCESS.test(s) && !PERSONAL_DATA.test(s)) return 'PUBLIC_KNOWLEDGE';
  if (child && data) return 'STUDENT_SPECIFIC';
  if (child) return 'MAYBE_STUDENT';
  if (/\b[Hh]ow\s+is\s+[A-Z][a-z]+\s+doing\b/.test(s)) return 'STUDENT_SPECIFIC';
  // student data + a person's name somewhere after the first word ("What grade is Raja in?") — let the model decide
  if (data && properName(s)) return 'MAYBE_STUDENT';
  // a parent's "my" + student data ("what is my attendance?", "my homework") — on the Portal that is about a child
  if (ctx.source === 'portal' && data && /\b(my|mine)\b|என்|எனது/iu.test(s)) return 'MAYBE_STUDENT';
  return 'PUBLIC_KNOWLEDGE';
}

export async function classify(q: string, ctx: ClassifyContext, llm: LocalLlm, model: string): Promise<Category> {
  const r = classifyByRules(q, ctx);
  if (r !== 'MAYBE_STUDENT') return r;
  try {
    const out = await llm.generate(model, {
      system: 'You sort questions sent to a school assistant. Answer with exactly one word: STUDENT if the question asks about a particular student (a grade, attendance, homework, class, teacher or progress of a specific child), otherwise PUBLIC.',
      prompt: String(q).slice(0, 800), temperature: 0, maxTokens: 5,
    });
    return /PUBLIC/i.test(out) && !/STUDENT/i.test(out) ? 'PUBLIC_KNOWLEDGE' : 'STUDENT_SPECIFIC';
  } catch { return 'STUDENT_SPECIFIC'; }
}
