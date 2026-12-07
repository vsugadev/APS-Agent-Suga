/**
 * v0.6.0 — "what is student ADHIRAN KARTHICK's current grade and attendance %?" for staff (Admin, BOD, Head Master / VP, teacher).
 * One Dashboard read AS THE PERSON WHO ASKED: getStudentSummary({ query }) (Dashboard v0.52.0, the Student Transcript's numbers): only
 * students of the classes that person may see; several matches → names to choose from, no numbers. Built by code — never guessed.
 */
import type { DashboardPort } from './dashboard';
import type { Lang } from './rag/settings';

/** The student the question names: an APS ID, an APS e-mail, or the words after "student" (up to the grade / attendance words). */
export function studentQueryFrom(q: string): string {
  const s = String(q || '');
  const id = /\baps\s*-?\s*(\d{3,6})\b/i.exec(s); if (id) return 'APS' + id[1];
  const em = /\b[a-z0-9._%+-]+@(?:avvaiyarpadasalai|amchats)\.org\b/i.exec(s); if (em) return em[0].toLowerCase();
  const STOP = '(?:\'s|current|grades?|grand|marks?|scores?|attend\\w*|attdance|atendance|atten\\w*|progress|performance|report|and|&|%|details?|status|in|of|for|\\?|$)';
  const m = new RegExp('\\b(?:student|மாணவர்|மாணவி)\\s+(?:named\\s+|called\\s+)?([^?%,]+?)\\s*' + STOP, 'i').exec(s)
    || new RegExp('\\b(?:grades?|grand|marks?|attendance|attdance)\\s+(?:and\\s+\\w+\\s+)?(?:%\\s*)?(?:of|for)\\s+([^?%,]+?)\\s*(?:\\?|$)', 'i').exec(s);
  return m ? m[1].replace(/\b(the|a|an|is|what|whats|what's)\b/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

export interface StudentFacts { query: string; summary: any | null; error?: string }
export async function gatherStudent(dash: DashboardPort, email: string, q: string): Promise<StudentFacts> {
  const query = studentQueryFrom(q);
  if (!query) return { query, summary: null, error: 'NO_NAME' };
  const r = await dash.call(email, 'getStudentSummary', [{ query }]);
  return 'error' in r ? { query, summary: null, error: r.error } : { query, summary: r.value };
}

const T: Record<string, [string, string]> = {
  noName: ['Which student? Please give the student\'s full name or APS ID, for example: "What is student ADHIRAN KARTHICK\'s current grade and attendance?"', 'எந்த மாணவர்? மாணவரின் முழுப் பெயர் அல்லது APS ID-ஐக் கொடுக்கவும் (எ.கா. "மாணவர் ADHIRAN KARTHICK-இன் தற்போதைய மதிப்பெண் மற்றும் வருகை?").'],
  notFound: ['I could not find a student named "{q}" in the classes you can see. Check the spelling or use the APS ID (for example APS3133).', '"{q}" என்ற மாணவர் உங்களுக்குத் தெரியும் வகுப்புகளில் இல்லை. எழுத்துக்கூட்டலைச் சரிபார்க்கவும் அல்லது APS ID-ஐப் பயன்படுத்தவும் (எ.கா. APS3133).'],
  many: ['Several students match "{q}". Which one do you mean? Ask again with the full name or APS ID:', '"{q}" என்பதற்கு பல மாணவர்கள் பொருந்துகிறார்கள். முழுப் பெயர் அல்லது APS ID-உடன் மீண்டும் கேளுங்கள்:'],
  cannot: ['I could not read this student\'s data right now. Please try again in a few minutes.', 'இந்த மாணவரின் தரவை இப்போது படிக்க முடியவில்லை. சில நிமிடங்களில் மீண்டும் முயற்சிக்கவும்.'],
  att: ['Attendance', 'வருகை'], grades: ['Google Classroom grades', 'Google Classroom மதிப்பெண்கள்'], td: ['Tamil Thadam', 'தமிழ்த் தடம்'],
  basedOn: ['Based on APS Dashboard data (same numbers as the Student Transcript)', 'APS Dashboard தரவின் அடிப்படையில் (Student Transcript-இன் அதே எண்கள்)'],
  unavailable: ['Data unavailable', 'தரவு கிடைக்கவில்லை'],
};
const t = (k: string, l: Lang, q = '') => (T[k] ? T[k][l === 'ta' ? 1 : 0] : k).replace('{q}', q);

export function buildStudentAnswer(f: StudentFacts, lang: Lang): { text: string; sources: string[]; status: 'ANSWERED' | 'NO_DATA' | 'UNAVAILABLE' } {
  if (f.error === 'NO_NAME') return { text: t('noName', lang), sources: [], status: 'NO_DATA' };
  if (!f.summary) return { text: t('cannot', lang), sources: [], status: 'UNAVAILABLE' };
  const s = f.summary;
  if (!s.found) return { text: t('notFound', lang, f.query), sources: ['student-summary'], status: 'NO_DATA' };
  if (s.found > 1) return { text: t('many', lang, f.query) + '\n' + (s.matches || []).map((m: any) => '• ' + m.name + ' — ' + m.apsId + ' — ' + String(m.className || '').split('|')[0].trim()).join('\n') + (s.found > 8 ? '\n… ' + (s.found - 8) + ' more' : ''), sources: ['student-summary'], status: 'NO_DATA' };
  const st = s.student || {}, a = s.attendance, p = s.performance, td = s.tamilThadam, L: string[] = [];
  L.push('**' + st.name + ' — ' + st.apsId + '**');
  L.push(String(st.className || '').split('|')[0].trim() + (st.section ? '' : ''));
  L.push('');
  L.push('**' + t('att', lang) + '**: ' + (a ? a.pct + '%' + (a.official ? ' (official)' : '') + ' — attended ' + a.attended + ' of ' + a.scheduled + ' classes' + (a.partial ? ' (' + a.partial + ' partly)' : '') + ', missed ' + a.missed : t('unavailable', lang)));
  if (p && p.graded) {
    L.push('**' + t('grades', lang) + '**: ' + (p.overallPct !== null && p.overallPct !== undefined ? p.overallPct + '% overall' : '-') + ' · ' + p.graded + ' graded item(s)');
    for (const r of p.rows || []) if (r.graded) L.push('• ' + r.area + ': ' + r.avgPct + '% (' + r.graded + ')');
  } else L.push('**' + t('grades', lang) + '**: ' + (p ? 'no graded work yet' : t('unavailable', lang)));
  if (td) L.push('**' + t('td', lang) + '**: ' + td.points + ' points' + (td.level ? ' · ' + td.level : '') + (td.badges ? ' · ' + td.badges + ' badge(s)' : ''));
  L.push('');
  L.push('_' + t('basedOn', lang) + (s.unavailable && s.unavailable.length ? ' · unavailable: ' + s.unavailable.join(', ') : '') + '_');
  return { text: L.join('\n'), sources: ['student-summary'], status: 'ANSWERED' };
}
