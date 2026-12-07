/**
 * v0.6.0 — "How was this week's Tamil class?" — the weekly class review for Admin, Head Master / VP, BOD and teachers.
 *
 * Four Dashboard reads, each made AS THE PERSON WHO ASKED (the Dashboard decides the scope: Admin / BOD every class, a limited Head Master /
 * VP only their class groups, a teacher only their own classes and students):
 *   getAttendanceInsights({ weekOf })        classes held / not held per date, teachers present / absent + substitutes, student counts,
 *                                            students absent in the week (Dashboard v0.52.0)
 *   getAssignmentMonitoring({ from, to })    Google Classroom work due that week: per class assigned / submitted / graded / missing /
 *                                            awaiting grading, and the students with missing work
 *   getClassCoverageTracking({})             this class week's teacher availability (Available / Not Available + alternative) and coverage records
 *   getTempTeacherData()                     temporary teachers active in the week
 * The answer is built by code from those numbers only (the local model is not used: it is not reliable with counts). A source that could not
 * be read is shown as "Data unavailable" — never guessed. Student names are only ever shown to staff who may see them on the Dashboard.
 */
import type { DashboardPort } from './dashboard';
import type { Lang } from './rag/settings';
import { expectedClassesFrom } from './ops';

export interface WeeklyFacts {
  insights: any | null; insightsError?: string;
  gc: any | null; gcError?: string;
  coverage: any | null; coverageError?: string;
  temp: any | null; tempError?: string;
  period: string; from: string; to: string; lastWeek: boolean;
}

const MAX_CLASSES = 25, MAX_STUDENTS = 20;
const addDays = (ymd: string, n: number) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const wantsLastWeek = (q: string) => /\b(last|previous|past)\s+week\b|கடந்த\s+வாரம்/i.test(q);

/** The class week: from the attendance weeks (WK-YYYY-MM-DD = the first day of the class week) — 7 days. */
export function weekRange(insights: any, lastWeek: boolean, today: string): { weekOf: string; from: string; to: string } {
  const weeks: any[] = (insights && insights.weeks) || [];
  const w = lastWeek ? weeks[1] : weeks[0];
  const start = w && /^WK-(\d{4}-\d{2}-\d{2})$/.exec(String(w.weekOf)) ? /^WK-(\d{4}-\d{2}-\d{2})$/.exec(String(w.weekOf))![1] : addDays(today, lastWeek ? -13 : -6);
  return { weekOf: w ? String(w.weekOf) : '', from: start, to: addDays(start, 6) };
}

export async function gatherWeekly(dash: DashboardPort, email: string, q: string, today: string): Promise<WeeklyFacts> {
  const lastWeek = wantsLastWeek(q);
  // coverage and temp teachers do not depend on the week: start them together with the attendance read
  const covP = dash.call(email, 'getClassCoverageTracking', [{}]), tempP = dash.call(email, 'getTempTeacherData', []);
  let a: any = await dash.call(email, 'getAttendanceInsights', [{ threshold: 4 }]);
  if (lastWeek && !('error' in a)) {
    const prev = weekRange(a.value, true, today);
    if (prev.weekOf) a = await dash.call(email, 'getAttendanceInsights', [{ weekOf: prev.weekOf, threshold: 4 }]);
  }
  const ins: any = 'error' in a ? null : a.value;
  const w: any = ins && ins.week ? ins.week : null;
  const from = w && /^WK-\d{4}-\d{2}-\d{2}$/.test(String(w.weekOf)) ? String(w.weekOf).slice(3) : weekRange(null, lastWeek, today).from;
  const to = addDays(from, 6);
  const [g, c, t] = await Promise.all([dash.call(email, 'getAssignmentMonitoring', [{ from, to }]), covP, tempP]);
  const f: WeeklyFacts = { insights: ins, gc: null, coverage: null, temp: null, from, to, lastWeek, period: (w ? 'Week ' + w.weekNo + ' · ' : '') + from + ' – ' + to };
  if ('error' in a) f.insightsError = a.error;
  if ('error' in g) f.gcError = g.error; else f.gc = g.value;
  if ('error' in c) f.coverageError = c.error; else f.coverage = c.value;
  if ('error' in t) f.tempError = t.error; else f.temp = t.value;
  return f;
}

const T: Record<string, [string, string]> = {
  title: ['Weekly class review', 'வாராந்திர வகுப்பு ஆய்வு'],
  basedOn: ['Based on APS Dashboard data', 'APS Dashboard தரவின் அடிப்படையில்'],
  overall: ['Overall', 'மொத்தம்'], perClass: ['Class by class', 'வகுப்பு வாரியாக'],
  students: ['Students needing attention', 'கவனிக்க வேண்டிய மாணவர்கள்'], gc: ['Google Classroom this week', 'இந்த வார Google Classroom'],
  coverage: ['Teacher coverage', 'ஆசிரியர் மாற்று ஏற்பாடு'], well: ['What went well', 'நன்றாக நடந்தவை'], attention: ['What went wrong / needs attention', 'சரியாக நடக்காதவை / கவனிக்க வேண்டியவை'],
  actions: ['Recommended actions', 'பரிந்துரைக்கப்படும் நடவடிக்கைகள்'], unavailable: ['Data unavailable', 'தரவு கிடைக்கவில்லை'],
  scopeAll: ['all classes', 'அனைத்து வகுப்புகளும்'], scopeAssigned: ['your classes', 'உங்கள் வகுப்புகள்'],
  noClasses: ['No class records were found for this week in your scope yet (attendance is filled in after each class).', 'உங்கள் அணுகலில் இந்த வாரத்திற்கான வகுப்புப் பதிவுகள் இன்னும் இல்லை (ஒவ்வொரு வகுப்புக்குப் பிறகு வருகை பதிவாகும்).'],
  noStudents: ['No student was absent and none has 2 or more missing assignments this week.', 'இந்த வாரம் எந்த மாணவரும் வராமல் இல்லை; 2 அல்லது அதற்கு மேல் சமர்ப்பிக்காதவர் இல்லை.'],
  noCover: ['No teacher absence, unavailability or temporary teacher this week.', 'இந்த வாரம் ஆசிரியர் விடுப்பு / மாற்று ஆசிரியர் இல்லை.'],
  noIssue: ['No major issue was found in the available APS data.', 'கிடைக்கும் APS தரவில் பெரிய பிரச்சினை இல்லை.'],
  cannot: ['I could not read the class data right now. Please try again in a few minutes.', 'வகுப்புத் தரவை இப்போது படிக்க முடியவில்லை. சில நிமிடங்களில் மீண்டும் முயற்சிக்கவும்.'],
};
const t = (k: string, l: Lang) => (T[k] ? T[k][l === 'ta' ? 1 : 0] : k);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const short = (name: string) => String(name || '').split('|')[0].trim() || String(name || '');
const n = (x: unknown) => Number(x) || 0;

export function buildWeeklyReview(f: WeeklyFacts, lang: Lang, who: { scope: string; role: string }, q = ''): { text: string; sources: string[]; status: 'ANSWERED' | 'NO_DATA' | 'UNAVAILABLE' } {
  const i = f.insights, g = f.gc, cov = f.coverage, tmp = f.temp, L: string[] = [], sources: string[] = [];
  if (i) sources.push('attendance'); if (g) sources.push('google-classroom'); if (cov) sources.push('coverage'); if (tmp) sources.push('temp-teacher');
  if (!i && !g) return { text: t('cannot', lang), sources, status: 'UNAVAILABLE' };
  const week = i && i.week ? i.week : null, tot = week ? week.totals : null;
  const well: string[] = [], bad: string[] = [], actions: string[] = [];

  L.push('**' + t('title', lang) + ' — ' + f.period + '**');
  L.push(t('basedOn', lang) + ' · ' + (who.scope === 'assigned' || who.role === 'teacher' ? t('scopeAssigned', lang) : t('scopeAll', lang)) + ' · ' + sources.join(' + '));
  L.push('');

  // ---- overall
  L.push('**' + t('overall', lang) + '**');
  if (!i) L.push('• Attendance: ' + t('unavailable', lang));
  else if (!tot || !tot.sessions) L.push('• ' + t('noClasses', lang));
  else {
    const present = tot.studentRows - tot.studentAbsences;
    const exp = expectedClassesFrom(q);
    L.push('• Classes: ' + tot.sessions + (exp ? ' (expected ' + exp + (exp !== tot.sessions ? ', difference ' + (tot.sessions - exp) : '') + ')' : '') + ' · held ' + tot.conducted + (tot.notConducted ? ' · ' + tot.notConducted + ' with nobody joining' : ''));
    L.push('• Teachers: ' + (tot.teacherAbsences ? tot.teacherAbsences + ' absence(s)' : 'all present'));
    L.push('• Students: ' + pct(present, tot.studentRows) + '% present (' + present + ' of ' + tot.studentRows + ')');
    if (tot.conducted === tot.sessions) well.push('every class session ran (' + tot.sessions + ')'); else bad.push(tot.notConducted + ' class session(s) did not run');
    if (!tot.teacherAbsences) well.push('every teacher attended');
    if (pct(present, tot.studentRows) >= 85) well.push('student attendance ' + pct(present, tot.studentRows) + '%'); else if (tot.studentRows) bad.push('student attendance only ' + pct(present, tot.studentRows) + '%');
  }
  const gt = g && g.totals ? g.totals : null;
  if (!g) L.push('• Google Classroom: ' + t('unavailable', lang));
  else if (gt) L.push('• Google Classroom: ' + n(gt.submissionRate) + '% submitted, ' + n(gt.gradingRate) + '% graded · ' + n(gt.missing) + ' missing · ' + n(gt.ungraded) + ' awaiting grading');
  L.push('');

  // ---- class by class (attendance joined with Google Classroom and coverage by course id)
  const byId = new Map<string, any>();
  const row = (id: string, name: string) => { const k = id || name; let r = byId.get(k); if (!r) { r = { id, name: short(name), dates: [] as any[], gc: null as any, cov: null as any }; byId.set(k, r); } return r; };
  for (const s of (week ? week.sessions : []) || []) row(String(s.courseId || ''), s.className).dates.push(s);
  for (const c of (g && g.classes) || []) if (c.counts && n(c.counts.assigned)) row(String(c.id || ''), c.name).gc = c;
  for (const c of (cov && cov.rows) || []) { const k = String(c.courseId || ''); if (byId.has(k)) byId.get(k).cov = c; }
  const rows = Array.from(byId.values()).map((r) => {
    const held = r.dates.filter((s: any) => s.conducted).length, tAbs = r.dates.some((s: any) => (s.teachersAbsent || []).length);
    const st = r.dates.reduce((a: any, s: any) => ({ p: a.p + n(s.studentsPresent) + n(s.studentsPartial), t: a.t + n(s.studentsTotal) }), { p: 0, t: 0 });
    const c = r.gc ? r.gc.counts : null;
    const problem = (r.dates.length && held < r.dates.length ? 3 : 0) + (tAbs ? 2 : 0) + (st.t && pct(st.p, st.t) < 75 ? 1 : 0) + (c && n(c.missing) ? 1 : 0) + (c && n(c.ungradedOverdue) ? 1 : 0);
    const parts: string[] = [];
    if (r.dates.length) parts.push(held === r.dates.length ? '✅ held' : '⚠️ ' + (r.dates.length - held) + ' not held');
    if (r.dates.length) { const s0 = r.dates[r.dates.length - 1]; parts.push(tAbs ? 'teacher absent' + ((s0.substitutes || []).length ? ' (covered by ' + s0.substitutes.join(', ') + ')' : ' — no substitute') : 'teacher ' + ((s0.teachersPresent || [])[0] || 'present')); }
    if (st.t) parts.push('students ' + st.p + '/' + st.t + ' (' + pct(st.p, st.t) + '%)');
    if (c) parts.push(n(c.assigned) + ' work item(s): ' + n(c.missing) + ' missing, ' + n(c.ungraded) + ' to grade');
    if (r.cov && r.cov.availability && r.cov.availability.code === 'not_available') parts.push('teacher not available' + (r.cov.availability.alternative ? ' → ' + r.cov.availability.alternative : ''));
    return { name: r.name, problem, line: '• ' + r.name + (r.dates[0] ? ' (' + r.dates.map((s: any) => s.date.slice(5)).join(', ') + ')' : '') + ': ' + (parts.join(' · ') || 'no records yet') };
  }).sort((a, b) => b.problem - a.problem || a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (rows.length) {
    L.push('**' + t('perClass', lang) + ' (' + rows.length + ')**');
    rows.slice(0, MAX_CLASSES).forEach((r) => L.push(r.line));
    if (rows.length > MAX_CLASSES) L.push('… ' + (rows.length - MAX_CLASSES) + ' more class(es) with no issue — see Attendance / Assignment Monitoring.');
    L.push('');
  }

  // ---- students needing attention: absent this week and / or 2+ missing assignments this week
  const st = new Map<string, { name: string; cls: string; absent: string[]; missing: number }>(); // students needing attention
  const key = (e: string, nm: string) => (e || nm).toLowerCase();
  for (const s of (i && i.weekAbsentStudents) || []) { const k = key(s.email, s.name); const x = st.get(k) || { name: s.name, cls: short(s.className), absent: [] as string[], missing: 0 }; x.absent.push(String(s.date).slice(5)); st.set(k, x); }
  for (const it of (g && g.items) || []) { if (it.status !== 'MISSING') continue; const k = key(it.email, it.name); const x = st.get(k) || { name: it.name, cls: short(it.cls), absent: [] as string[], missing: 0 }; x.missing++; st.set(k, x); }
  const need = Array.from(st.values()).filter((x) => x.absent.length || x.missing >= 2).sort((a, b) => (b.absent.length * 2 + b.missing) - (a.absent.length * 2 + a.missing) || a.name.localeCompare(b.name));
  L.push('**' + t('students', lang) + (need.length ? ' (' + need.length + ')' : '') + '**');
  if (!i && !g) L.push('• ' + t('unavailable', lang));
  else if (!need.length) L.push('• ' + t('noStudents', lang));
  else {
    need.slice(0, MAX_STUDENTS).forEach((x) => L.push('• ' + x.name + ' — ' + x.cls + ': ' + [x.absent.length ? 'absent ' + x.absent.join(', ') : '', x.missing ? x.missing + ' missing assignment(s)' : ''].filter(Boolean).join(' · ')));
    if (need.length > MAX_STUDENTS) L.push('… and ' + (need.length - MAX_STUDENTS) + ' more (Attendance / Assignment Monitoring).');
    const both = need.filter((x) => x.absent.length && x.missing).length;
    bad.push(need.length + ' student(s) need follow-up' + (both ? ' (' + both + ' both absent and with missing work)' : ''));
    actions.push('Contact the parents of the students listed above (absent and / or missing work); check whether a leave was applied.');
  }
  L.push('');

  // ---- Google Classroom detail
  L.push('**' + t('gc', lang) + '**');
  if (!g) L.push('• ' + t('unavailable', lang) + (f.gcError ? ' (' + String(f.gcError).slice(0, 80) + ')' : ''));
  else if (!gt || !n(gt.assigned)) L.push('• No Google Classroom work was due between ' + f.from + ' and ' + f.to + '.');
  else {
    const assignments = ((g.classes || []) as any[]).reduce((s, c) => s + ((c.assignments || []).length), 0);
    L.push('• ' + assignments + ' assignment(s) due · ' + n(gt.assigned) + ' student submissions expected');
    L.push('• Submitted ' + n(gt.submitted) + ' (' + n(gt.submissionRate) + '%) · graded ' + n(gt.graded) + ' (' + n(gt.gradingRate) + '%) · missing ' + n(gt.missing) + ' · awaiting grading ' + n(gt.ungraded) + (n(gt.ungradedOverdue) ? ' (' + n(gt.ungradedOverdue) + ' overdue)' : ''));
    const red = ((g.classes || []) as any[]).filter((c) => c.health === 'RED').map((c) => short(c.name));
    if (red.length) { bad.push(red.length + ' class(es) need attention in Google Classroom: ' + red.slice(0, 6).join(', ')); actions.push('Ask the teachers of ' + red.slice(0, 6).join(', ') + ' to grade the pending work and remind students with missing work.'); }
    if (n(gt.submissionRate) >= 80) well.push('Google Classroom submission rate ' + n(gt.submissionRate) + '%');
    else if (n(gt.ungraded) && !red.length) actions.push('Ask teachers to grade the ' + n(gt.ungraded) + ' submission(s) awaiting grading.');
  }
  L.push('');

  // ---- teacher coverage
  L.push('**' + t('coverage', lang) + '**');
  const cl: string[] = [];
  for (const x of (i && i.teacherConcerns) || []) cl.push('• ' + x.teacher + ' absent — ' + short(x.className) + ' ' + String(x.date).slice(5) + (x.reason ? ' (' + x.reason + ')' : '') + (x.substitute ? ' · substitute: ' + x.substitute : ' · no substitute recorded'));
  const uncovered = ((i && i.teacherConcerns) || []).filter((x: any) => !x.substitute && !x.reason).length;
  if (uncovered) { bad.push(uncovered + ' teacher absence(s) with no reason and no substitute'); actions.push('Arrange coverage (Coverage / Temp Teacher) for the classes whose teacher was absent without a substitute.'); }
  for (const r of (cov && cov.rows) || []) if (r.availability && r.availability.code === 'not_available') cl.push('• ' + short(r.className) + ': ' + (r.teacherName || 'teacher') + ' not available ' + (cov.weekLabel ? '(' + cov.weekLabel + ')' : '') + (r.availability.alternative ? ' → ' + r.availability.alternative : '') + (r.record ? ' · ' + r.record.statusLabel : ' · no coverage record'));
  const pend = ((cov && cov.rows) || []).filter((r: any) => r.availability && r.availability.code === 'pending').length;
  const active = ((tmp && tmp.assignments) || []).filter((a: any) => /ACTIVE|SCHEDULED/i.test(String(a.status)) && String(a.start || '').slice(0, 10) <= f.to && (!a.removal || String(a.removal).slice(0, 10) >= f.from));
  for (const a of active.slice(0, 10)) cl.push('• Temp teacher ' + a.teacherName + ' → ' + short(a.classroom) + ' (' + (a.startLabel || a.start) + ' – ' + (a.removalLabel || a.removal || '…') + ', ' + String(a.status).toLowerCase() + ')');
  if (!i && !cov && !tmp) cl.push('• ' + t('unavailable', lang));
  if (!cl.length) cl.push('• ' + t('noCover', lang));
  L.push(...cl);
  if (cov && pend) { L.push('• ' + pend + ' class(es) have no availability set yet for ' + (cov.weekLabel || 'this week') + '.'); actions.push('Remind the teachers to set their availability for ' + (cov.weekLabel || 'this week') + ' (Teacher Availability).'); }
  if (!cov) L.push('• Coverage tracking: ' + t('unavailable', lang)); if (!tmp) L.push('• Temp teachers: ' + t('unavailable', lang));
  L.push('');

  // ---- summary
  L.push('**' + t('well', lang) + '**'); L.push(well.length ? well.map((w) => '• ' + w).join('\n') : '• —');
  L.push(''); L.push('**' + t('attention', lang) + '**'); L.push(bad.length ? bad.map((b) => '• ' + b).join('\n') : '• ' + t('noIssue', lang));
  if (actions.length) { L.push(''); L.push('**' + t('actions', lang) + '**'); actions.forEach((a, k) => L.push((k + 1) + '. ' + a)); }
  const noData = (!tot || !tot.sessions) && (!gt || !n(gt.assigned));
  return { text: L.join('\n').replace(/\n{3,}/g, '\n\n').trim(), sources, status: noData ? 'NO_DATA' : 'ANSWERED' };
}
