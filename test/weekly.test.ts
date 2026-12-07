/**
 * v0.6.0 — the weekly class review ("How was this week's Tamil class?", "how did the week go") and one student's grades + attendance
 * ("what student ADHIRAN KARTHICK current grand and attdance %?" — the question exactly as typed in the recording), for Admin, HM / VP,
 * BOD and teachers (teachers: their own classes; only these two questions).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assist, type AssistDeps } from '../src/assist';
import { loadConfig } from '../src/config';
import { SettingsFile } from '../src/rag/settings';
import { KnowledgeStore } from '../src/rag/kstore';
import { Indexer } from '../src/rag/indexer';
import { PriorityUpdates } from '../src/rag/priority';
import { FakeLlm } from '../src/rag/llm';
import { FixtureDashboard } from '../src/dashboard';
import { MemoryStore } from '../src/store';
import { MemoryMailer } from '../src/mailer';
import { classifyOps } from '../src/ops';
import { buildWeeklyReview, weekRange, wantsLastWeek } from '../src/weekly';
import { studentQueryFrom, buildStudentAnswer } from '../src/student';
import { REVIEW_YES } from '../src/gate';

const D = '@avvaiyarpadasalai.org';
const INS = {
  weeks: [{ weekOf: 'WK-2026-12-04', weekNo: 13 }, { weekOf: 'WK-2026-11-27', weekNo: 12 }],
  week: { weekOf: 'WK-2026-12-04', weekNo: 13, totals: { classes: 3, sessions: 3, conducted: 2, notConducted: 1, teacherAbsences: 1, studentAbsences: 3, studentRows: 20 },
    sessions: [
      { date: '2026-12-04', courseId: '1', className: 'NILAI 3 - EF | FRI 6:30', conducted: true, teachersPresent: ['Kiruthika'], teachersAbsent: [], substitutes: [], studentsPresent: 7, studentsPartial: 0, studentsAbsent: 0, studentsTotal: 7 },
      { date: '2026-12-04', courseId: '2', className: 'NILAI 99 - LA | FRI 7:30', conducted: true, teachersPresent: ['Rajeswari'], teachersAbsent: [], substitutes: [], studentsPresent: 5, studentsPartial: 1, studentsAbsent: 1, studentsTotal: 7 },
      { date: '2026-12-05', courseId: '3', className: 'NILAI 1 - EA | SAT 10:00', conducted: false, teachersPresent: [], teachersAbsent: ['Diya'], substitutes: [], studentsPresent: 0, studentsPartial: 0, studentsAbsent: 6, studentsTotal: 6 }] },
  weekAbsentStudents: [{ name: 'ADHIRAN KARTHICK', email: 'adhiran_aps3133' + D, className: 'NILAI 99 - LA | FRI', courseId: '2', date: '2026-12-04' }],
  teacherConcerns: [{ teacher: 'Diya', className: 'NILAI 1 - EA | SAT', date: '2026-12-05', status: 'ABSENT', reason: '', substitute: '', classConducted: false }],
};
const GC = { totals: { assigned: 40, submitted: 34, graded: 10, ungraded: 24, ungradedOverdue: 5, missing: 6, submissionRate: 85, gradingRate: 29 },
  classes: [{ id: '1', name: 'NILAI 3 - EF | FRI', health: 'GREEN', counts: { assigned: 14, missing: 0, ungraded: 3, ungradedOverdue: 0 }, assignments: [{}, {}] },
    { id: '2', name: 'NILAI 99 - LA | FRI', health: 'RED', counts: { assigned: 14, missing: 4, ungraded: 10, ungradedOverdue: 5 }, assignments: [{}, {}] }],
  items: [{ status: 'MISSING', email: 'adhiran_aps3133' + D, name: 'ADHIRAN KARTHICK', cls: 'NILAI 99 - LA | FRI' }, { status: 'MISSING', email: 'adhiran_aps3133' + D, name: 'ADHIRAN KARTHICK', cls: 'NILAI 99 - LA | FRI' },
    { status: 'MISSING', email: 'janav_aps3187' + D, name: 'Janav Karthick', cls: 'NILAI 99 - LA | FRI' }, { status: 'UNGRADED', email: 'x' + D, name: 'X', cls: 'NILAI 3 - EF' }] };
const COV = { weekLabel: 'Week of Dec 10 - Dec 12, 2026', rows: [{ courseId: '3', className: 'NILAI 1 - EA | SAT', teacherName: 'Diya', availability: { code: 'not_available', alternative: 'Temp teacher' }, record: null },
  { courseId: '1', className: 'NILAI 3 - EF', availability: { code: 'pending' } }] };
const TEMP = { assignments: [{ teacherName: 'On Call Meena', classroom: 'NILAI 1 - EA | SAT', start: '2026-12-05', removal: '2026-12-06', startLabel: 'Dec 5', removalLabel: 'Dec 6', status: 'ACTIVE' }] };
const SUMMARY = { found: 1, student: { name: 'ADHIRAN KARTHICK', apsId: 'APS3133', className: 'NILAI 99 - LA | FRI 7:30 PM EST | AY26-27' },
  attendance: { scheduled: 12, attended: 11, partial: 1, missed: 1, pct: 92, official: true },
  performance: { rows: [{ area: 'Homework', graded: 6, avgPct: 88 }, { area: 'Quizzes', graded: 2, avgPct: 75 }], overallPct: 84, graded: 8 }, tamilThadam: { points: 120, level: 'Silver', badges: 3 }, unavailable: [] };

function setup() {
  const cfg = loadConfig({ SUGA_CHAT_LIMIT_STAFF: '20', AGENT_SUGA_SECRET: 'd1'.repeat(32), AGENT_SUGA_PORTAL_SECRET: 'p1'.repeat(32), KNOWLEDGE_BASE_PATH: '/nonexistent', ASK_SUGA_OTP_ENABLED: 'false' } as any);
  const settingsFile = new SettingsFile(null); const settings = () => settingsFile.get();
  const llm = new FakeLlm(() => 'From the website: the school calendar…'); const knowledge = new KnowledgeStore(null), indexer = new Indexer(knowledge, llm, settings);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['priya' + D]: 'teacher', ['bod' + D]: 'vcfo_amchsts_bod' },
    { getAttendanceInsights: INS, getAssignmentMonitoring: GC, getClassCoverageTracking: COV, getTempTeacherData: TEMP, getStudentSummary: SUMMARY, getAssignmentHealthCard: { completed: 1 } });
  const now = () => new Date('2026-12-07T16:00:00Z');
  const d: AssistDeps = { cfg, dash, store: new MemoryStore(), llm, settings, knowledge, updates: new PriorityUpdates(indexer, null, now), now, log: () => {}, mail: new MemoryMailer(false) };
  return { d, dash };
}
const ask = async (x: ReturnType<typeof setup>, email: string, q: string, language = 'en') => {
  await assist(x.d, { source: 'dashboard', email, language, question: REVIEW_YES });
  return assist(x.d, { source: 'dashboard', email, language, question: q });
};

test('the recorded questions are recognised (typos included); other questions unchanged', () => {
  for (const q of ['how did the week go', "How was this week's Tamil class?", 'How was this week Tamil Class went?', "How did last week's classes go?", 'How was the week?', 'இந்த வாரம் வகுப்பு எப்படி நடந்தது?'])
    assert.equal(classifyOps(q), 'WEEKLY_STATUS', q);
  for (const q of ['what student ADHIRAN KARTHICK current grand and attdance %?', "What is student Janav Karthick's grade?", 'attendance of APS3133 and grades?', 'Show grades and attendance for student Vivan Arun Mohan'])
    assert.equal(classifyOps(q), 'STUDENT_LOOKUP', q);
  assert.equal(classifyOps('Which students have missed more than 4 classes?'), 'STUDENT_ATTENDANCE');
  assert.equal(classifyOps("How was today's class?"), 'CLASS_STATUS'); assert.equal(classifyOps('When does enrollment start?'), null);
  assert.equal(studentQueryFrom('what student ADHIRAN KARTHICK current grand and attdance %?'), 'ADHIRAN KARTHICK');
  assert.equal(studentQueryFrom("What is student Janav Karthick's grade?"), 'Janav Karthick');
  assert.equal(studentQueryFrom('attendance of APS 3133?'), 'APS3133');
  assert.equal(studentQueryFrom('Show grades and attendance for student Vivan Arun Mohan'), 'Vivan Arun Mohan');
  assert.equal(wantsLastWeek("last week's classes"), true); assert.equal(weekRange(INS, true, '2026-12-07').weekOf, 'WK-2026-11-27');
});

test('weekly review: per class (problems first), students needing attention, Google Classroom detail, coverage, summary — every read made AS the asker', async () => {
  const x = setup();
  const r = await ask(x, 'admin' + D, 'how did the week go');
  assert.equal(r.status, 'ANSWERED'); const a = r.answer;
  assert.match(a, /Weekly class review — Week 13 · 2026-12-04 – 2026-12-10/);
  assert.match(a, /Classes: 3 · held 2 · 1 with nobody joining/); assert.match(a, /Students: 85% present \(17 of 20\)/);
  assert.match(a, /Class by class \(3\)\*\*\n• NILAI 1 - EA \(12-05\): ⚠️ 1 not held · teacher absent — no substitute/, 'the class that did not run first');
  assert.match(a, /NILAI 99 - LA \(12-04\): ✅ held · teacher Rajeswari · students 6\/7 \(86%\) · 14 work item\(s\): 4 missing, 10 to grade/);
  assert.match(a, /• ADHIRAN KARTHICK — NILAI 99 - LA: absent 12-04 · 2 missing assignment\(s\)/); assert.ok(!/Janav Karthick — /.test(a), 'one missing item is not "needing attention"');
  assert.match(a, /4 assignment\(s\) due · 40 student submissions expected/); assert.match(a, /Submitted 34 \(85%\) · graded 10 \(29%\) · missing 6 · awaiting grading 24 \(5 overdue\)/);
  assert.match(a, /Diya absent — NILAI 1 - EA 12-05 · no substitute recorded/); assert.match(a, /NILAI 1 - EA: Diya not available .*→ Temp teacher · no coverage record/);
  assert.match(a, /Temp teacher On Call Meena → NILAI 1 - EA \(Dec 5 – Dec 6, active\)/); assert.match(a, /1 class\(es\) have no availability set yet/);
  assert.match(a, /What went well\*\*\n(• .*\n)*• Google Classroom submission rate 85%/); assert.match(a, /What went wrong/); assert.match(a, /Recommended actions/);
  const reads = x.dash.calls.filter((c) => ['getAttendanceInsights', 'getAssignmentMonitoring', 'getClassCoverageTracking', 'getTempTeacherData'].includes(c.fn));
  assert.equal(new Set(reads.map((c) => c.fn)).size, 4); assert.ok(reads.every((c) => c.email === 'admin' + D), 'every read as the asker');
  assert.deepEqual(x.dash.calls.find((c) => c.fn === 'getAssignmentMonitoring')!.args[0], { from: '2026-12-04', to: '2026-12-10' }, 'Google Classroom for that class week');
});

test('teachers: weekly review and student summary for their own classes; other operational questions still leadership-only', async () => {
  const x = setup(), p = 'priya' + D;
  const w = await ask(x, p, "How was this week's Tamil class?"); assert.equal(w.status, 'ANSWERED'); assert.match(w.answer, /your classes/);
  const s = await ask(x, p, 'what student ADHIRAN KARTHICK current grand and attdance %?'); assert.equal(s.status, 'ANSWERED');
  assert.deepEqual(x.dash.calls.find((c) => c.fn === 'getStudentSummary' && c.email === p)!.args[0], { query: 'ADHIRAN KARTHICK' });
  const no = await ask(x, p, 'Is there any major problem?'); assert.equal(no.status, 'REFUSED');
});

test('student answer: the recorded question → grades + attendance; not found, several matches, no name; never the website answer', async () => {
  const x = setup();
  const r = await ask(x, 'admin' + D, 'what student ADHIRAN KARTHICK current grand and attdance %?');
  assert.match(r.answer, /ADHIRAN KARTHICK — APS3133/); assert.match(r.answer, /Attendance\*\*: 92% \(official\) — attended 11 of 12 classes \(1 partly\), missed 1/);
  assert.match(r.answer, /84% overall · 8 graded/); assert.match(r.answer, /• Homework: 88% \(6\)/); assert.match(r.answer, /Tamil Thadam\*\*: 120 points · Silver · 3 badge/);
  assert.ok(!/calendar/i.test(r.answer), 'not the website search answer from the recording');
  const ta = await ask(x, 'bod' + D, 'what student ADHIRAN KARTHICK current grand and attdance %?', 'ta'); assert.match(ta.answer, /வருகை\*\*: 92%/);
  assert.match(buildStudentAnswer({ query: 'Nobody', summary: { found: 0 } }, 'en').text, /could not find a student named "Nobody"/);
  const many = buildStudentAnswer({ query: 'karthick', summary: { found: 2, matches: [{ name: 'ADHIRAN KARTHICK', apsId: 'APS3133', className: 'NILAI 99 - LA | FRI' }, { name: 'Janav Karthick', apsId: 'APS3187', className: 'NILAI 99 - LA | FRI' }] } }, 'en').text;
  assert.match(many, /Several students match "karthick"/); assert.match(many, /• Janav Karthick — APS3187 — NILAI 99 - LA/); assert.ok(!/%/.test(many), 'no numbers until one student is chosen');
  assert.match(buildStudentAnswer({ query: '', summary: null, error: 'NO_NAME' }, 'en').text, /Which student\?/);
  assert.match(buildStudentAnswer({ query: 'x', summary: null, error: 'HTTP_502' }, 'en').text, /could not read this student/);
});

test('weekly review with sources down: shown as unavailable, never guessed', () => {
  const r = buildWeeklyReview({ insights: INS, gc: null, coverage: null, temp: null, period: 'Week 13', from: '2026-12-04', to: '2026-12-10', lastWeek: false }, 'en', { scope: 'all', role: 'admin' });
  assert.match(r.text, /Google Classroom: Data unavailable/); assert.match(r.text, /Coverage tracking: Data unavailable/); assert.match(r.text, /Temp teachers: Data unavailable/);
  assert.equal(buildWeeklyReview({ insights: null, gc: null, coverage: null, temp: null, period: '', from: '', to: '', lastWeek: false }, 'en', { scope: 'all', role: 'admin' }).status, 'UNAVAILABLE');
});
