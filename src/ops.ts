/**
 * v0.5.0 — Role-based operational answers ("How was today's class?", "students missing more than 4 classes", "this week's 13 classes" …)
 * for Super Admin, Admin, BOD, Head Master and Vice Principal, after the e-mail code check (gate.ts).
 *
 *   question → intent (classifyOps, fixed rules — never the model) → the Dashboard reads AS THAT PERSON (scope decided by the Dashboard:
 *   a limited HM / VP only gets their class groups) → facts → a structured answer built from the facts only.
 * The answer is built by code from the numbers the Dashboard returned (attendance: getAttendanceInsights v0.45.0; Google Classroom:
 * getAssignmentHealthCard); nothing is guessed — a source that could not be read is shown as "Data unavailable". The local model is not
 * used for these answers (it is not reliable with counts).
 */
import type { DashboardPort } from './dashboard';
import type { Lang } from './rag/settings';

export type OpsCategory = 'ABSENT_STREAK' | 'SHORT_CLASS' | 'GRADING_BACKLOG' | 'DAILY_REPORT' | 'STUDENT_LOOKUP' | 'CLASS_STATUS' | 'STUDENT_ATTENDANCE' | 'TEACHER_ATTENDANCE' | 'WEEKLY_STATUS' | 'PROBLEM_DETECTION' | 'IMPROVEMENT' | 'GOOGLE_CLASSROOM';

/** v0.6.0: questions a teacher may ask too (for their own classes / students); the rest stay leadership-only. */
export const TEACHER_CATEGORIES: OpsCategory[] = ['WEEKLY_STATUS', 'STUDENT_LOOKUP', 'ABSENT_STREAK', 'IMPROVEMENT'];
const RULES: [OpsCategory, RegExp][] = [
  // v0.6.0 management analysis (typos such as "less then", "Home Works" understood)
  ['DAILY_REPORT', /\b(daily|monthly)\s+(class\s+)?(summary|report|review)\b|\bmanagement\s+report\b|\b(yesterday'?s?|today'?s?)\s+(class\s+)?(summary|report)\b|தினசரி\s+அறிக்கை|மாதாந்திர\s+அறிக்கை/i],
  ['ABSENT_STREAK', /\b(not\s+(join|attend)\w*|absent|miss(ed|ing)?|away)\b[^?]{0,80}\b\d{1,2}\s*(\+\s*)?weeks?\b|\b\d{1,2}\s*(\+\s*)?weeks?\b[^?]{0,40}\b(continuous\w*|consecutive\w*|in\s+a\s+row|absent|not\s+(join|attend)\w*)|\bcontinuous(ly)?\s+(absen\w*|not\s+(join|attend))|தொடர்ந்து[^?]{0,30}(வரவில்லை|வராத)/i],
  ['SHORT_CLASS', /\b(class|session|teach\w*)\b[^?]{0,60}\b(less|shorter|under|below|lower)\s+(than\s+|then\s+)?\d+(\.\d+)?\s*(hrs?|hours?|h\b|mins?|minutes?)|\bshort(er)?\s+class(es)?\b|\bclass\s+(timing|duration|length)\b/i],
  ['GRADING_BACKLOG', /\b(not\s+(been\s+)?(able\s+to\s+)?grad\w*|ungraded|grading\s+(backlog|pending|delay\w*|overdue)|pending\s+grad\w*|(haven'?t|have\s+not|did\s+not|didn'?t|not)\s+(yet\s+)?grad\w*|overdue\s+grad\w*)\b|மதிப்பிட(வில்லை|ாத)/i],
  // v0.6.0 one named student's grades / attendance ("what student ADHIRAN KARTHICK current grand and attdance %?") — typos allowed
  ['STUDENT_LOOKUP', /\b(student|மாணவர்|மாணவி)\s+(named\s+|called\s+)?[A-Za-z\u0B80-\u0BFF][^?]{1,60}?\b(current|grades?|grand|marks?|scores?|attend\w*|attdance|atendance|progress|performance)\b|\baps\s*-?\s*\d{3,6}\b.*\b(grades?|grand|marks?|attend\w*|attdance|progress|performance)\b|\b(grades?|grand|marks?|attendance|attdance)\b[^?]{0,30}\b(of|for)\s+(student\s+)?[A-Z][A-Za-z]+\s+[A-Z]/i],
  // v0.6.0 also "how did the week go", "how was this week's Tamil class", "last week's classes", இந்த வாரம் …
  ['WEEKLY_STATUS', /\bhow\s+(did|was|is|has)\s+(the|this|last)\s+week\b|\bhow\s+did\s+(the\s+)?week\s+go\b|\b(this|last|previous)\s+week'?s?\b[^?]{0,40}\bclass(es)?\b|(இந்த|கடந்த)\s+வார|\b(this|last|the)\s+week'?s?\s+(\d+\s+)?class(es)?\b|\bweekly\s+(class\s+)?(status|report|review)\b|\bwhat\s+went\s+(well|wrong)\b|\bstatus\s+(on|of)\s+(this\s+week|the\s+week)/i],
  ['STUDENT_ATTENDANCE', /\bstudents?\b.*\b(miss(ed|ing)?|absent|absences?)\b|\bmiss(ed|ing)\s+more\s+than\s+\d+\s+class|\battendance\s+concerns?\b|மாணவர்.*(வருகை|வரவில்லை)/i],
  ['TEACHER_ATTENDANCE', /\bteachers?\b.*\b(not\s+attend\w*|miss(ed|ing)?|absent|absences?|attendance)\b|ஆசிரியர்.*(வருகை|வரவில்லை)/i],
  ['GOOGLE_CLASSROOM', /\bgoogle\s+classroom\b|\bclassroom\s+activity\b|\b(missing|pending)\s+(work|assignments?|homework)\b|\bcoursework\b|\bsubmissions?\b/i],
  ['PROBLEM_DETECTION', /\b(major|any|big|serious)\s+(problems?|issues?|concerns?)\b|\bissues?\s+i\s+should\s+know\b|பிரச்சினை/i],
  ['IMPROVEMENT', /\bimprov(e|ing|ement)\b|\bareas?\s+(to|of|for)\s+improv|\breport\s+an\s+area\b|மேம்படுத்த/i],
  ['CLASS_STATUS', /\b(how|what)\b.*\bclass(es)?\b.*\b(today|go|went|happen\w*)\b|\btoday'?s\s+class(es)?\b|\bclass(es)?\s+today\b|இன்றைய\s+வகுப்பு/i],
];
export function classifyOps(q: string): OpsCategory | null {
  const s = String(q || '');
  for (const [c, re] of RULES) if (re.test(s)) return c;
  return null;
}
/** "more than 4" → 5, "4 or more" / "4+" → 4, default 4 or more. */
export function thresholdFrom(q: string): number {
  const m = /more\s+than\s+(\d{1,2})/i.exec(q); if (m) return Number(m[1]) + 1;
  const n = /(\d{1,2})\s*(\+|or\s+more|and\s+more)/i.exec(q); if (n) return Number(n[1]);
  return 4;
}
/** "13 classes" → 13 (the person's expected weekly count, compared with the real one; never assumed). */
export function expectedClassesFrom(q: string): number | null { const m = /\b(\d{1,3})\s+class(es)?\b/i.exec(q); return m ? Number(m[1]) : null; }

export interface Identity { role: string; label: string; scope: string }
export interface OpsFacts { insights: any | null; insightsError?: string; classroom: any | null; classroomError?: string; period: string }

const T: Record<string, [string, string]> = {
  basedOn: ['Based on APS Dashboard data', 'APS Dashboard தரவின் அடிப்படையில்'],
  period: ['Data period', 'தரவுக் காலம்'], source: ['Data source', 'தரவு மூலம்'], scope: ['Your scope', 'உங்கள் அணுகல்'],
  scopeAll: ['all classes', 'அனைத்து வகுப்புகளும்'], scopeAssigned: ['your assigned classes', 'உங்களுக்கு ஒதுக்கப்பட்ட வகுப்புகள்'],
  classes: ['Classes', 'வகுப்புகள்'], conducted: ['conducted', 'நடந்தவை'], notConducted: ['not conducted (nobody joined)', 'நடைபெறாதவை (யாரும் சேரவில்லை)'],
  teacherAtt: ['Teacher attendance', 'ஆசிரியர் வருகை'], studentAtt: ['Student attendance', 'மாணவர் வருகை'], gc: ['Google Classroom (last 7 days and next 7)', 'Google Classroom (கடந்த 7 நாட்கள் / அடுத்த 7)'],
  wentWell: ['What went well', 'நன்றாக நடந்தவை'], wentWrong: ['What went wrong', 'சரியாக நடக்காதவை'], improve: ['Areas to improve', 'மேம்படுத்த வேண்டியவை'], actions: ['Recommended actions', 'பரிந்துரைக்கப்படும் நடவடிக்கைகள்'],
  confirmed: ['Confirmed', 'உறுதி'], possible: ['Possible concern', 'கவனிக்க வேண்டியது'], noEvidence: ['No evidence', 'ஆதாரம் இல்லை'], unavailable: ['Data unavailable', 'தரவு கிடைக்கவில்லை'],
  noMajor: ['No major issue was identified from the available APS data.', 'கிடைக்கும் APS தரவில் பெரிய பிரச்சினை எதுவும் கண்டறியப்படவில்லை.'],
  noData: ['No attendance records were found for this period in your scope.', 'உங்கள் அணுகலில் இந்தக் காலத்திற்கு வருகைப் பதிவுகள் இல்லை.'],
  cannot: ['I could not retrieve the required data at this time. Please try again later.', 'தேவையான தரவை இப்போது பெற முடியவில்லை. பிறகு முயற்சிக்கவும்.'],
};
const t = (k: string, l: Lang) => (T[k] ? T[k][l === 'ta' ? 1 : 0] : k);

export async function gatherFacts(dash: DashboardPort, email: string, cat: OpsCategory, q: string, today: string): Promise<OpsFacts> {
  const needAtt = cat !== 'GOOGLE_CLASSROOM', needGc = ['GOOGLE_CLASSROOM', 'IMPROVEMENT', 'WEEKLY_STATUS', 'PROBLEM_DETECTION'].indexOf(cat) > -1;
  const filters: Record<string, unknown> = { threshold: thresholdFrom(q) };
  if (cat === 'CLASS_STATUS' && /\btoday\b|இன்று/i.test(q)) filters.date = today;
  const [a, c] = await Promise.all([
    needAtt ? dash.call(email, 'getAttendanceInsights', [filters]) : Promise.resolve(null),
    needGc ? dash.call(email, 'getAssignmentHealthCard', []) : Promise.resolve(null),
  ]);
  const facts: OpsFacts = { insights: null, classroom: null, period: '' };
  if (a) { if ('error' in a) facts.insightsError = a.error; else facts.insights = a.value; }
  if (c) { if ('error' in c) facts.classroomError = c.error; else facts.classroom = c.value; }
  const i = facts.insights;
  facts.period = filters.date ? String(filters.date) : i && i.week ? 'Week ' + i.week.weekNo + ' (' + i.week.from + ' – ' + i.week.to + ')' : '';
  return facts;
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

/** The answer, built from the facts only. Returns the text and the data sources used (for the audit). */
export function buildOpsAnswer(cat: OpsCategory, f: OpsFacts, lang: Lang, who: Identity, q: string): { text: string; sources: string[]; status: 'ANSWERED' | 'NO_DATA' | 'UNAVAILABLE' } {
  const i = f.insights, g = f.classroom, L: string[] = [], sources: string[] = [];
  if (i) sources.push('attendance'); if (g) sources.push('google-classroom');
  const needAtt = cat !== 'GOOGLE_CLASSROOM';
  if ((needAtt && !i) && !(cat === 'IMPROVEMENT' && g)) return { text: t('cannot', lang), sources, status: 'UNAVAILABLE' };
  if (cat === 'GOOGLE_CLASSROOM' && !g) return { text: t('cannot', lang), sources, status: 'UNAVAILABLE' };
  const scope = who.scope === 'assigned' ? t('scopeAssigned', lang) : t('scopeAll', lang);
  const focus = i ? (cat === 'CLASS_STATUS' && i.day ? i.day : i.week) : null;
  const tot = focus ? focus.totals : null;
  L.push('**' + t('basedOn', lang) + '**');
  L.push(t('period', lang) + ': ' + (f.period || '-') + ' · ' + t('scope', lang) + ': ' + scope + ' · ' + t('source', lang) + ': ' + (sources.join(' + ') || '-'));
  L.push('');
  const issues: { level: 'confirmed' | 'possible'; text: string; action: string }[] = [];
  const att = () => {
    if (!tot || !tot.sessions) { L.push(t('noData', lang)); return; }
    const expected = expectedClassesFrom(q);
    L.push(t('classes', lang) + ': ' + tot.sessions + (expected ? ' (expected ' + expected + (expected !== tot.sessions ? ', difference ' + (tot.sessions - expected) : '') + ')' : '') + ' · ' + t('conducted', lang) + ': ' + tot.conducted + ' · ' + t('notConducted', lang) + ': ' + tot.notConducted);
    const nc = (focus.sessions || []).filter((s: any) => !s.conducted);
    if (nc.length) { issues.push({ level: 'confirmed', text: nc.length + ' class session(s) had nobody join: ' + nc.slice(0, 8).map((s: any) => s.className + ' ' + s.date).join('; '), action: 'Check with the class teachers why these classes did not run and record the reason (cancelled / rescheduled / Meet link problem).' }); }
    L.push(t('teacherAtt', lang) + ': ' + (tot.teacherAbsences ? tot.teacherAbsences + ' teacher absence(s)' : 'no teacher absence recorded'));
    L.push(t('studentAtt', lang) + ': ' + (tot.studentRows ? pct(tot.studentRows - tot.studentAbsences, tot.studentRows) + '% present (' + tot.studentAbsences + ' absent of ' + tot.studentRows + ')' : '-'));
  };
  const teachers = () => {
    const list = (i.teacherConcerns || []) as any[];
    if (!list.length) { L.push(t('teacherAtt', lang) + ': ' + t('noEvidence', lang) + ' — no teacher was marked absent in ' + (f.period || 'this period') + '.'); return; }
    L.push(t('teacherAtt', lang) + ' (' + list.length + '):');
    for (const x of list.slice(0, 15)) L.push('• ' + x.teacher + ' — ' + x.className + ', ' + x.date + ': ' + x.status + (x.reason ? ' (reason: ' + x.reason + ')' : '') + (x.substitute ? ' · substitute: ' + x.substitute : ' · no substitute recorded'));
    const uncovered = list.filter((x) => !x.substitute && !x.reason);
    if (uncovered.length) issues.push({ level: 'confirmed', text: uncovered.length + ' teacher absence(s) with no reason and no substitute', action: 'Contact these teachers and arrange coverage (Coverage / Temp Teacher) for the next class.' });
    else issues.push({ level: 'possible', text: list.length + ' teacher absence(s), each with a reason or a substitute', action: 'No action needed beyond the usual follow-up.' });
  };
  const students = () => {
    const list = (i.students || []) as any[];
    const th = i.threshold;
    if (!list.length) { L.push(t('studentAtt', lang) + ': ' + t('noEvidence', lang) + ' — no student has missed ' + th + ' or more classes this school year.'); return; }
    L.push('Students who missed ' + th + ' or more classes this school year (' + i.studentsAtRisk + '):');
    for (const x of list.slice(0, 20)) L.push('• ' + x.name + ' (' + x.email + ') — ' + x.className + ': missed ' + x.absent + ' of ' + x.classes + ' (' + x.attendancePct + '% attendance), last attended ' + (x.lastAttended || 'never'));
    if (i.studentsAtRisk > 20) L.push('… and ' + (i.studentsAtRisk - 20) + ' more (Attendance tab, filter by student).');
    issues.push({ level: 'confirmed', text: i.studentsAtRisk + ' student(s) have missed ' + th + '+ classes', action: 'Follow up with these students\' parents and class teachers; check whether a leave was applied.' });
  };
  const classroom = () => {
    if (!g) { L.push(t('gc', lang) + ': ' + t('unavailable', lang) + (f.classroomError ? ' (' + f.classroomError.slice(0, 80) + ')' : '')); return; }
    L.push(t('gc', lang) + ': completed ' + g.completed + ', awaiting grading ' + g.awaitingGrading + ', missing ' + g.missing + ' · submission rate ' + g.submissionRate + '%, grading rate ' + g.gradingRate + '% · classes requiring attention ' + g.requireAttention + ', needing attention ' + g.needAttention + ', on track ' + g.onTrack);
    if (Number(g.missing) > 0) issues.push({ level: Number(g.requireAttention) > 0 ? 'confirmed' : 'possible', text: g.missing + ' missing submission(s); ' + g.requireAttention + ' class(es) require attention', action: 'Remind students with missing work (Assignment Monitoring) and ask teachers to grade pending work.' });
    if (Number(g.awaitingGrading) > 0) issues.push({ level: 'possible', text: g.awaitingGrading + ' submission(s) awaiting grading', action: 'Ask the class teachers to grade the pending submissions this week.' });
  };
  const close = (withWell: boolean) => {
    if (withWell && tot && tot.sessions) {
      L.push(''); L.push('**' + t('wentWell', lang) + '**');
      const well: string[] = [];
      if (tot.conducted) well.push(tot.conducted + ' of ' + tot.sessions + ' class sessions ran');
      if (tot.sessions && !tot.teacherAbsences) well.push('every teacher attended');
      if (tot.studentRows && pct(tot.studentRows - tot.studentAbsences, tot.studentRows) >= 85) well.push('student attendance ' + pct(tot.studentRows - tot.studentAbsences, tot.studentRows) + '%');
      if (g && Number(g.submissionRate) >= 80) well.push('Google Classroom submission rate ' + g.submissionRate + '%');
      L.push(well.length ? well.map((w) => '• ' + w).join('\n') : '• ' + t('noEvidence', lang));
      L.push(''); L.push('**' + t('wentWrong', lang) + '**');
      const bad = issues.filter((x) => x.level === 'confirmed');
      L.push(bad.length ? bad.map((x) => '• ' + x.text).join('\n') : '• ' + t('noMajor', lang));
    }
    if (issues.length) {
      L.push(''); L.push('**' + t(cat === 'IMPROVEMENT' ? 'improve' : 'actions', lang) + '**');
      issues.forEach((x, n) => L.push((n + 1) + '. [' + t(x.level, lang) + '] ' + x.text + ' → ' + x.action));
    }
  };
  switch (cat) {
    case 'CLASS_STATUS': att(); if (i.teacherConcerns && i.teacherConcerns.length) teachers(); close(false); break;
    case 'TEACHER_ATTENDANCE': teachers(); close(false); break;
    case 'STUDENT_ATTENDANCE': students(); close(false); break;
    case 'GOOGLE_CLASSROOM': classroom(); close(false); break;
    case 'WEEKLY_STATUS': att(); teachers(); L.push(''); students(); L.push(''); classroom(); close(true); break;
    case 'PROBLEM_DETECTION': case 'IMPROVEMENT':
      if (i) { att(); teachers(); students(); } classroom();
      if (!issues.length) { L.push(''); L.push(t('noMajor', lang)); }
      close(false); break;
  }
  return { text: L.join('\n').replace(/\n{3,}/g, '\n\n').trim(), sources, status: tot && !tot.sessions && cat !== 'GOOGLE_CLASSROOM' && !g ? 'NO_DATA' : 'ANSWERED' };
}
