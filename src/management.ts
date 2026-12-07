/**
 * v0.6.0 — management analysis questions (built by code from Dashboard numbers — never the model; read AS the person who asked):
 *   ABSENT_STREAK   "list the students who have not joined the Tamil class for more than 5 weeks continuously"
 *                   → getContinuousAbsence({ moreThan }) — the SAME rule as the Wednesday Continuous Student Absence check (r107)
 *   SHORT_CLASS     "Which teacher's class time is less than 1.5 hours?" → getAttendanceInsights({ shortMinutes }) teacherTime
 *   GRADING_BACKLOG "Which teacher is not able to grade the students' homework?" → getAssignmentMonitoring({}) teachers + homework items
 *   DAILY_REPORT    "Show yesterday's Daily Class Summary & Review / management report" → getDailySummaryReport({ date | month })
 *   IMPROVEMENT     "Analyse and tell me how to improve the Tamil classes, efficiently and interactively" → the weekly facts + absence +
 *                   teacher time + grading, turned into findings and concrete, practical suggestions
 */
import type { DashboardPort } from './dashboard';
import type { Lang } from './rag/settings';
import { gatherWeekly, type WeeklyFacts } from './weekly';

type Out = { text: string; sources: string[]; status: 'ANSWERED' | 'NO_DATA' | 'UNAVAILABLE' };
const short = (s: unknown) => String(s || '').split('|')[0].trim();
const n = (x: unknown) => Number(x) || 0;
const UNAVAILABLE = ['I could not read that data right now. Please try again in a few minutes.', 'அந்தத் தரவை இப்போது படிக்க முடியவில்லை. சில நிமிடங்களில் மீண்டும் முயற்சிக்கவும்.'];
const una = (l: Lang): Out => ({ text: UNAVAILABLE[l === 'ta' ? 1 : 0], sources: [], status: 'UNAVAILABLE' });
const head = (en: string, ta: string, l: Lang) => '**' + (l === 'ta' ? ta + ' · ' + en : en) + '**';

/* ---------------- question parsing ---------------- */
/** "more than 5 weeks" → 5, "5 weeks or more" / "5+ weeks" → 4, "5 weeks" → 4 (at least 5), default 4 (the school rule). */
export function weeksFrom(q: string): number {
  const m = /more\s+than\s+(\d{1,2})\s*weeks?/i.exec(q); if (m) return Number(m[1]);
  const k = /(\d{1,2})\s*(\+|or\s+more)?\s*(consecutive\s+)?weeks?/i.exec(q); if (k) return Math.max(0, Number(k[1]) - 1);
  return 4;
}
/** "1.5 hrs" → 90, "80 minutes" → 80, "an hour" → 60; default 90. */
export function minutesFrom(q: string): number {
  const m = /(\d+(?:\.\d+)?)\s*(hrs?|hours?|h\b|mins?|minutes?)/i.exec(q);
  if (m) return Math.round(/^h/i.test(m[2]) ? Number(m[1]) * 60 : Number(m[1]));
  return /\ban\s+hour\b/i.test(q) ? 60 : 90;
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ymd = (y: number, mo: number, d: number) => y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
/** The report asked for: { month } for a monthly report, { date } for a day ("yesterday", "December 6", "12/6", "2026-12-06"), {} = latest. */
export function reportWhen(q: string, today: string): { date?: string; month?: string } {
  const y = Number(today.slice(0, 4)), s = q.toLowerCase();
  const monthName = MONTHS.findIndex((m) => new RegExp('\\b' + m.slice(0, 3) + '[a-z]*\\b').test(s));
  if (/\bmonthly\b|\bmonth\b|மாதாந்திர/.test(s)) {
    if (monthName > -1) return { month: (monthName + 1 > Number(today.slice(5, 7)) ? y - 1 : y) + '-' + String(monthName + 1).padStart(2, '0') };
    const d = new Date(today + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return { month: d.toISOString().slice(0, 7) };
  }
  if (/\byesterday\b|நேற்று/.test(s)) { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return { date: d.toISOString().slice(0, 10) }; }
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s); if (iso) return { date: iso[0] };
  const us = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s); if (us) return { date: ymd(us[3] ? (us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3])) : y, Number(us[1]), Number(us[2])) };
  if (monthName > -1) { const d = new RegExp('\\b' + MONTHS[monthName].slice(0, 3) + '[a-z]*\\s+(\\d{1,2})\\b').exec(s); if (d) return { date: ymd(y, monthName + 1, Number(d[1])) }; }
  return {};
}

/* ---------------- ABSENT_STREAK ---------------- */
export async function answerAbsentStreak(dash: DashboardPort, email: string, q: string, lang: Lang): Promise<Out> {
  const r = await dash.call(email, 'getContinuousAbsence', [{ moreThan: weeksFrom(q) }]);
  if ('error' in r) return una(lang);
  const v: any = r.value || {}, L: string[] = [];
  L.push(head('Students not attending for more than ' + v.moreThan + ' consecutive class weeks', v.moreThan + ' வாரங்களுக்கு மேல் தொடர்ந்து வகுப்புக்கு வராத மாணவர்கள்', lang));
  L.push('Same rule as the Wednesday Continuous Student Absence check: only classes that were held count; approved leave and cancelled classes are skipped.' + (v.asked < v.schoolRule ? ' (The school rule starts at more than ' + v.schoolRule + ' weeks.)' : '') + (v.runDate ? ' Checked ' + v.runDate + '.' : ''));
  L.push('');
  if (!v.count) { L.push(lang === 'ta' ? 'உங்கள் வகுப்புகளில் அப்படிப்பட்ட மாணவர் இல்லை. 👍' : 'No student in your classes has missed more than ' + v.moreThan + ' consecutive weeks. 👍'); return { text: L.join('\n'), sources: ['continuous-absence'], status: 'ANSWERED' }; }
  L.push(v.count + ' student(s):');
  for (const s of (v.students || []).slice(0, 40)) L.push('• ' + s.name + (s.apsId ? ' (' + s.apsId + ')' : '') + ' — ' + s.classes + ' · ' + s.weeksAbsent + ' weeks · last attended ' + (s.lastAttended || 'not this year') + (s.teachers ? ' · teacher ' + s.teachers : '') + (s.hm ? ' · HM ' + s.hm : ''));
  if (v.count > 40) L.push('… and ' + (v.count - 40) + ' more (the Wednesday admin report has the full list).');
  L.push(''); L.push(head('Recommended actions', 'பரிந்துரைகள்', lang));
  L.push('1. Head Master / VP call each family this week (the class teacher joins); ask about timing, connection or interest problems.');
  L.push('2. If a student has left, record it (withdrawal) so the class list and the absence check stay accurate.');
  L.push('3. For twin / sibling shared accounts, ask the family to use each child\'s own APS account.');
  return { text: L.join('\n'), sources: ['continuous-absence'], status: 'ANSWERED' };
}

/* ---------------- SHORT_CLASS ---------------- */
export async function answerShortClass(dash: DashboardPort, email: string, q: string, lang: Lang): Promise<Out> {
  const mins = minutesFrom(q);
  const r = await dash.call(email, 'getAttendanceInsights', [{ shortMinutes: mins }]);
  if ('error' in r) return una(lang);
  const v: any = r.value || {}, L: string[] = [], hrs = (m: number) => (m % 60 ? (m / 60).toFixed(1).replace(/\.0$/, '') : String(m / 60)) + ' h';
  L.push(head('Teachers whose class time is less than ' + hrs(mins) + ' (' + mins + ' min)', hrs(mins) + '-க்குக் குறைவான வகுப்பு நேரம் உள்ள ஆசிரியர்கள்', lang));
  L.push('From each teacher\'s own minutes in Google Meet (attendance), this school year; the scheduled length comes from the class name.');
  L.push('');
  const list: any[] = v.teacherTime || [];
  const sched = list.filter((x) => (x.scheduledMinutes || []).some((m: number) => m < mins));
  if (sched.length) { L.push('**Scheduled shorter than ' + mins + ' min:**'); sched.forEach((x) => L.push('• ' + x.teacher + ' — ' + x.classes + ': scheduled ' + x.scheduledMinutes.join(' / ') + ' min')); L.push(''); }
  const t = list.filter((x) => n(x.shortSessions) > 0);
  if (!t.length && !sched.length) { L.push('No teacher had a class shorter than ' + mins + ' minutes in your scope. 👍'); return { text: L.join('\n'), sources: ['attendance'], status: 'ANSWERED' }; }
  if (t.length) {
    L.push('**In Meet less than ' + mins + ' min (' + t.length + ' teacher(s)):**');
    for (const x of t.slice(0, 30)) L.push('• ' + x.teacher + ' — ' + x.classes + ': ' + x.shortSessions + ' of ' + x.sessions + ' classes short · average ' + x.avgMinutes + ' min');
  }
  const wk: any[] = v.weekShortSessions || [];
  if (wk.length && v.week) { L.push(''); L.push('**This week (' + v.week.weekOf.slice(3) + '):**'); wk.slice(0, 15).forEach((s) => L.push('• ' + s.teacher + ' — ' + s.className + ' ' + String(s.date).slice(5) + ': ' + s.minutes + ' min' + (s.scheduled ? ' of ' + s.scheduled : ''))); }
  L.push(''); L.push('_Note: a teacher who rejoined Meet or used another device may show fewer minutes; check with the teacher before acting._');
  L.push(head('Recommended actions', 'பரிந்துரைகள்', lang));
  L.push('1. Head Master / VP discuss the timing with the teachers listed (start on time, run the full ' + mins + ' minutes).');
  L.push('2. Where the scheduled time itself is short, review the class timetable for the next term.');
  return { text: L.join('\n'), sources: ['attendance'], status: 'ANSWERED' };
}

/* ---------------- GRADING_BACKLOG ---------------- */
export async function answerGrading(dash: DashboardPort, email: string, lang: Lang): Promise<Out> {
  const r = await dash.call(email, 'getAssignmentMonitoring', [{}]);
  if ('error' in r) return una(lang);
  const v: any = r.value || {}, L: string[] = [];
  const hwByClass = new Map<string, number>();
  for (const it of v.items || []) if (it.status === 'UNGRADED' && /^HW$/i.test(String(it.type))) hwByClass.set(String(it.c), (hwByClass.get(String(it.c)) || 0) + 1);
  const teachers = ((v.teachers || []) as any[]).map((t) => ({ ...t, hw: (t.classes || []).reduce((s: number, c: any) => s + (hwByClass.get(String(c.id)) || 0), 0) }))
    .filter((t) => n(t.counts && t.counts.ungraded) > 0).sort((a, b) => n(b.counts.ungradedOverdue) - n(a.counts.ungradedOverdue) || b.hw - a.hw);
  L.push(head('Teachers with homework / work not graded', 'மதிப்பிடப்படாத வீட்டுப்பாடம் உள்ள ஆசிரியர்கள்', lang));
  L.push('Assignment Monitoring, ' + (v.window ? v.window.from + ' – ' + v.window.to : 'current window') + ' · overdue = past the grading grace period' + (v.thresholds ? ' (' + v.thresholds.gradingGraceDays + ' days)' : '') + '.');
  L.push('');
  if (!teachers.length) { L.push('Every teacher in your scope has graded the submitted work. 👍'); return { text: L.join('\n'), sources: ['google-classroom'], status: 'ANSWERED' }; }
  for (const t of teachers.slice(0, 30)) {
    const c = t.counts;
    L.push('• ' + (t.attention === 'RED' ? '🔴 ' : '🟡 ') + t.name + ' — ' + (t.classes || []).map((x: any) => short(x.name)).join(', ') + ': ' + n(c.ungraded) + ' to grade (' + n(c.ungradedOverdue) + ' overdue' + (t.hw ? ', ' + t.hw + ' homework' : '') + ') · graded ' + n(c.graded) + ' of ' + (n(c.graded) + n(c.ungraded)) + ' submitted');
  }
  L.push(''); L.push(head('Recommended actions', 'பரிந்துரைகள்', lang));
  L.push('1. Ask the 🔴 teachers to clear the overdue grading this week (Google Classroom → To review).');
  L.push('2. Offer help: a 15-minute screen share on grading with a rubric / private comment in Tamil, or a co-teacher for large classes.');
  L.push('3. Keep homework short and grade it within ' + ((v.thresholds && v.thresholds.gradingGraceDays) || 7) + ' days so students see their feedback before the next class.');
  return { text: L.join('\n'), sources: ['google-classroom'], status: 'ANSWERED' };
}

/* ---------------- DAILY_REPORT ---------------- */
export async function answerDailyReport(dash: DashboardPort, email: string, q: string, lang: Lang, today: string): Promise<Out> {
  const when = reportWhen(q, today);
  const r = await dash.call(email, 'getDailySummaryReport', [when]);
  if ('error' in r) return una(lang);
  const v: any = r.value || {};
  if (v.unavailable) return { text: (lang === 'ta' ? 'Daily Class Summary அறிக்கையைப் படிக்க முடியவில்லை. ' : 'I could not read the Daily Class Summary report. ') + (v.reason || ''), sources: [], status: 'UNAVAILABLE' };
  if (!v.found) return { text: (v.type === 'MONTHLY' ? 'No monthly report for ' : 'No Daily Class Summary report for ') + (v.asked || 'that day') + '. Reports available: ' + ((v.available || []).join(', ') || 'none yet') + '.', sources: ['daily-summary'], status: 'NO_DATA' };
  const x = v.report, L: string[] = [];
  L.push('**APS ' + (v.type === 'MONTHLY' ? 'Monthly' : 'Daily') + ' Class Summary & Review — ' + v.key + ' — Management Report**');
  const nums = [['Classes', x['Class Count'] || x['Class Sessions']], ['Class days', x['Class Days']], ['Students', x['Student Count']], ['Joined Meet', x['Students Present'] && x['Students With Attendance Records'] ? x['Students Present'] + ' / ' + x['Students With Attendance Records'] : ''],
    ['Attendance', x['Attendance %'] ? x['Attendance %'] + '%' : ''], ['Teachers', x['Teachers']], ['Available / Not available / Not set', [x['Available Teachers'], x['Not Available Teachers'], x['Availability Not Set']].every((y) => y !== undefined) ? x['Available Teachers'] + ' / ' + x['Not Available Teachers'] + ' / ' + x['Availability Not Set'] : ''],
    ['Temporary teachers', x['Temporary Teacher Assignments']], ['Classes without coverage', x['Classes Without Coverage']]].filter((p) => p[1] !== undefined && p[1] !== '');
  L.push(nums.map((p) => p[0] + ': ' + p[1]).join(' · '));
  const sec = (en: string, ta: string, f: string) => { if (x[f]) { L.push(''); L.push(head(en, ta, lang)); L.push(String(x[f]).split(/\s+\|\s+/).map((p) => '• ' + p).join('\n')); } };
  sec('What went well', 'நன்றாக நடந்தவை', 'Positive Summary'); sec('Problems', 'பிரச்சினைகள்', 'Problem Summary'); sec('Management actions', 'நிர்வாக நடவடிக்கைகள்', 'Management Action Summary');
  sec('Repeated issues', 'மீண்டும் மீண்டும் ஏற்பட்ட பிரச்சினைகள்', 'Repeated Issues'); sec('Unresolved', 'தீர்க்கப்படாதவை', 'Unresolved Issues');
  sec('Technical / Dashboard issues', 'தொழில்நுட்பப் பிரச்சினைகள்', 'Technical Issues'); sec('Student issues', 'மாணவர் பிரச்சினைகள்', 'Student Issues');
  sec('Teacher issues', 'ஆசிரியர் பிரச்சினைகள்', 'Teacher Issues'); sec('Class issues', 'வகுப்புப் பிரச்சினைகள்', 'Class Issues');
  sec('Improvement', 'மேம்பாடு', 'Improvement Summary'); sec('Classes needing attention', 'கவனிக்க வேண்டிய வகுப்புகள்', 'Attention Classes'); sec('Availability not set', 'கிடைக்கும் நிலை அமைக்கப்படாதவை', 'Availability Not Set Classes');
  if (lang === 'ta' && x['Full Tamil Report']) { L.push(''); L.push('**முழு அறிக்கை**'); L.push(String(x['Full Tamil Report']).slice(0, 6000)); }
  else if (x['Full Tamil Report']) { L.push(''); L.push('_The full Tamil report is in the board / admin e-mail (ask in Tamil to see it here)._'); }
  if (v.available && v.available.length > 1) { L.push(''); L.push('Other reports: ' + v.available.filter((k: string) => k !== v.key).slice(0, 6).join(', ')); }
  return { text: L.join('\n'), sources: ['daily-summary'], status: 'ANSWERED' };
}

/* ---------------- IMPROVEMENT ---------------- */
export async function answerImprovement(dash: DashboardPort, email: string, q: string, lang: Lang, today: string, who: { role: string }): Promise<Out> {
  const leader = who.role !== 'teacher';
  const [w, abs, grading] = await Promise.all([
    gatherWeekly(dash, email, q, today),
    dash.call(email, 'getContinuousAbsence', [{ moreThan: 4 }]),
    leader ? dash.call(email, 'getAssignmentMonitoring', [{}]) : Promise.resolve(null),
  ]);
  const ins: any = w.insights, gc: any = w.gc, tt: any[] = (ins && ins.teacherTime) || [];
  if (!ins && !gc) return una(lang);
  const findings: string[] = [], ideas: string[] = [], sources = ['attendance', 'google-classroom'];
  const tot = ins && ins.week ? ins.week.totals : null;
  const attPct = tot && tot.studentRows ? Math.round(((tot.studentRows - tot.studentAbsences) / tot.studentRows) * 100) : null;
  if (attPct !== null) findings.push('Student attendance this week: ' + attPct + '%' + (attPct < 85 ? ' (below the 85% goal)' : ''));
  const streak: any = abs && !('error' in abs) ? abs.value : null; if (streak) sources.push('continuous-absence');
  if (streak && streak.count) findings.push(streak.count + ' student(s) have not attended for 5+ consecutive weeks');
  const gt = gc && gc.totals; if (gt && n(gt.assigned)) findings.push('Google Classroom: ' + n(gt.submissionRate) + '% of homework submitted, ' + n(gt.gradingRate) + '% graded');
  const shortT = tt.filter((x) => n(x.shortSessions) > 0); if (shortT.length) findings.push(shortT.length + ' teacher(s) often in Meet for less than 1.5 h');
  const g: any = grading && !('error' in grading) ? grading.value : null;
  const backlog = g ? ((g.teachers || []) as any[]).filter((t) => n(t.counts && t.counts.ungradedOverdue) > 0) : [];
  if (backlog.length) findings.push(backlog.length + ' teacher(s) with overdue grading');
  if (tot && tot.notConducted) findings.push(tot.notConducted + ' class session(s) this week with nobody joining');

  // data-driven suggestions first
  if (attPct !== null && attPct < 85) ideas.push('**Attendance:** send the class reminder (WhatsApp / e-mail) 1 hour before class; call families of students absent twice in a row the same week; open the Meet 10 minutes early with a short Tamil song or riddle so arriving early is fun.');
  if (streak && streak.count) ideas.push('**Students away 5+ weeks:** Head Master / VP call each family this week; offer a "welcome back" catch-up slot with the teacher; record withdrawals so the lists stay accurate.');
  if (gt && n(gt.assigned) && n(gt.submissionRate) < 80) ideas.push('**Homework:** keep it short (10–15 minutes), one clear task, due before the next class; open each class by showing 2–3 good submissions (with permission) — students submit more when their work is seen.');
  if (backlog.length || (gt && n(gt.gradingRate) < 60)) ideas.push('**Grading:** grade within 7 days with a one-line private comment in Tamil; use a simple 3-level rubric (Good / Getting there / Try again) so grading takes seconds; HM / VP check the overdue list weekly.');
  if (shortT.length) ideas.push('**Class time:** start on time and use the full 1.5 hours — a fixed plan (10 min warm-up · 40 min lesson · 25 min speaking practice · 10 min quiz · 5 min recap) keeps the class on time.');
  // interactive teaching — always useful
  ideas.push('**Make every class interactive:** students speak Tamil for at least half of the class — call each student by name at least twice; use breakout rooms of 3–4 for reading aloud and role-play (shop, family, greetings); picture description and story-telling ("what happens next?").');
  ideas.push('**Short games and quizzes:** a 5-minute quiz each class (Google Forms / Classroom quiz) with Tamil Thadam points for the winners; word-building races, "find the letter", Thirukkural of the day (the dashboard\'s Community & Culture card) to discuss in one sentence.');
  ideas.push('**Camera on and chat use:** ask students to type answers in Tamil in the chat — everyone answers, not only the fastest; praise effort in Tamil (நன்று! அருமை!).');
  ideas.push('**Parents as partners:** a monthly 3-line update per class (what we learnt, homework rhythm, how to practise 10 minutes at home); invite parents to one open class a term.');
  if (leader) ideas.push('**Teachers:** a monthly 30-minute teacher circle to share one activity that worked; pair new teachers with experienced ones; the Knowledge Base videos for Meet / Classroom skills.');

  const L: string[] = [];
  L.push(head('How to improve the Tamil classes — analysis', 'தமிழ் வகுப்புகளை மேம்படுத்துவது — ஆய்வு', lang));
  L.push('Based on APS Dashboard data (' + w.period + ', your ' + (leader ? 'scope' : 'classes') + ').');
  L.push(''); L.push(head('What the data shows', 'தரவு காட்டுவது', lang));
  L.push(findings.length ? findings.map((f) => '• [Confirmed] ' + f).join('\n') : '• No major issue found in the available data.');
  L.push(''); L.push(head('Areas to improve — suggestions (most important first)', 'மேம்படுத்த வேண்டியவை — பரிந்துரைகள்', lang));
  ideas.forEach((x, k) => L.push((k + 1) + '. ' + x));
  L.push(''); L.push('_Ask "How was this week\'s class?" for the class-by-class view, or "students not attending for more than 5 weeks" for the list._');
  return { text: L.join('\n'), sources, status: 'ANSWERED' };
}
export type { WeeklyFacts };
