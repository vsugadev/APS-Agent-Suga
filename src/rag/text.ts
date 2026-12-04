/**
 * v0.4.0 — words for keyword search (BM25) and query expansion. Shared by the index and the question side, so both agree.
 *  - lower case, NFC, Tamil kept (letters + combining marks);
 *  - light English stemming (plural / -ing / -ed, then the first 6 letters) so "classes" finds "class", "registering" finds "registration";
 *  - academic years in any spelling become ONE token: "AY26-27", "AY 26-27", "2026-27", "2026–2027", "2026/27" → "ay2026_27";
 *  - exact APS terms are kept whole: "nilai 5" → "nilai_5", "aps id" → "aps_id", "grade 3" → "grade_3".
 */
export const STOP = new Set(['the', 'and', 'for', 'how', 'what', 'when', 'where', 'can', 'does', 'did', 'with', 'from', 'this', 'that', 'are', 'you', 'your', 'have', 'has', 'who', 'why', 'not', 'into', 'about', 'which', 'will', 'there', 'their', 'them', 'they', 'is', 'to', 'of', 'in', 'on', 'my', 'it', 'or', 'be', 'by', 'at', 'as', 'me', 'do', 'an', 'a', 'i', 'we', 'our', 'us', 'please', 'tell', 'know', 'any', 'all', 'get', 'its', 'was', 'were', 'been', 'being', 'if', 'so', 'than', 'then', 'also', 'just', 'like', 'want', 'need', 'would', 'could', 'should', 'may', 'might', 'shall', 'here', 'some', 'more', 'most', 'very', 'much', 'many', 'such', 'only', 'other', 'same', 'too', 'yes', 'no', 'one', 'two']);

/** "2026-27" style for one academic year from a start year. */
export const ayKey = (startYear: number) => 'ay' + startYear + '_' + String((startYear + 1) % 100).padStart(2, '0');

/** All academic years mentioned in a text, as ay2026_27 keys. */
export function academicYears(text: string): string[] {
  const out = new Set<string>(); const s = String(text || '');
  for (const m of s.matchAll(/\bAY\s?-?\s?(\d{2})\s?[-–/]\s?(\d{2})\b/gi)) { const a = 2000 + Number(m[1]); if (Number(m[2]) === (a + 1) % 100) out.add(ayKey(a)); }
  for (const m of s.matchAll(/\b(20\d{2})\s?[-–/]\s?(20)?(\d{2})\b/g)) { const a = Number(m[1]); if (Number(m[3]) === (a + 1) % 100) out.add(ayKey(a)); }
  return Array.from(out);
}

function stem(w: string): string {
  if (!/^[a-z]+$/.test(w) || w.length < 4) return w;
  if (w.length === 4) return w.endsWith('s') && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w; // fees → fee, days → day
  let x = w;
  if (x.endsWith('ies')) x = x.slice(0, -3) + 'y';
  else if (x.endsWith('sses')) x = x.slice(0, -2);
  else if (x.endsWith('ing') && x.length > 6) x = x.slice(0, -3);
  else if (x.endsWith('ed') && x.length > 5) x = x.slice(0, -2);
  else if (/(x|z|ch|sh)es$/.test(x) && x.length > 5) x = x.slice(0, -2);
  else if (x.endsWith('s') && !x.endsWith('ss')) x = x.slice(0, -1);
  // long words share their first 6 letters: registration / register / registered -> "regist", enrollment / enrolled -> "enroll"
  return x.length > 6 ? x.slice(0, 6) : x;
}

/** Tokens for search (keeps duplicates — BM25 needs term counts). */
export function tokens(text: string): string[] {
  let s = String(text || '').normalize('NFC');
  const extra: string[] = academicYears(s);
  s = s.replace(/\bnilai\s*[-#]?\s*(\d{1,2})\b/gi, ' nilai_$1 nilai ').replace(/\bgrade\s*[-#]?\s*(\d{1,2})\b/gi, ' grade_$1 grade ')
    .replace(/\baps\s*id\b/gi, ' aps_id ').replace(/\bparent\s*portal\b/gi, ' parent_portal parent portal ')
    .replace(/\bgoogle\s*classroom\b/gi, ' google_classroom classroom ').replace(/\bpre[-\s]?k\b/gi, ' prek ');
  const out: string[] = [];
  for (const raw of s.toLowerCase().split(/[^\p{L}\p{N}\p{M}_$]+/u)) {
    if (!raw || raw.length < 2 && !/^\d$/.test(raw)) continue;
    if (STOP.has(raw)) continue;
    out.push(stem(raw.replace(/^\$/, '')));
  }
  return out.concat(extra);
}

/**
 * Query expansion: related words for common APS questions, added with a lower weight. Only groups whose trigger words appear in
 * the question are used, so unrelated questions are not widened.
 */
const GROUPS: { when: RegExp; add: string }[] = [
  { when: /\b(register|registration|enrol+|enrol+ment|admission|admit|sign\s?up|join|renew|re-?enrol+|again|returning|existing)\b|பதிவு|சேர்க்கை/i, add: 'registration enrollment enroll admission renew renewal returning existing student new student application' },
  { when: /\b(fee|fees|cost|price|pay|payment|tuition|charge|donation|how much)\b|கட்டணம்|பணம்/i, add: 'fee annual fee payment tuition cost' },
  { when: /\b(time|timing|timings|schedule|when|hours?|day|days|slot|class time|start|begin)\b|நேரம்|எப்போது/i, add: 'schedule timing time class friday saturday sunday pm am eastern est ist' },
  { when: /\b(grade|grades|level|levels|nilai|age|kindergarten|pre-?k)\b|நிலை|வகுப்பு/i, add: 'grade level nilai kindergarten prek' },
  { when: /\b(book|books|syllabus|curriculum|textbook)\b|புத்தக|பாடத்திட்ட/i, add: 'books syllabus curriculum american tamil academy' },
  { when: /\b(volunteer|teach|teacher|help out)\b|தன்னார்வ|ஆசிரியர்/i, add: 'volunteer teacher join' },
  { when: /\b(contact|email|phone|reach|support|help desk|helpdesk|ticket)\b|தொடர்பு/i, add: 'contact helpdesk support service request email' },
  { when: /\b(accredit\w*|wasc|recogni[sz]ed|certified)\b/i, add: 'accredited wasc accreditation' },
  { when: /\b(calendar|holiday|holidays|break|vacation|last day|first day)\b|விடுமுறை/i, add: 'calendar holiday schedule' },
  { when: /\b(live|zoom|meet|online|virtual)\b/i, add: 'live classes zoom online virtual' },
];
export function expandQuery(q: string): { terms: string[]; added: string[] } {
  const base = tokens(q), added = new Set<string>();
  for (const g of GROUPS) if (g.when.test(q)) for (const t of tokens(g.add)) if (!base.includes(t)) added.add(t);
  return { terms: base, added: Array.from(added) };
}
