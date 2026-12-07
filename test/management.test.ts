/** v0.6.0 — management analysis questions (asked exactly as the user wrote them) + the Daily Class Summary & Review report. */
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
import { weeksFrom, minutesFrom, reportWhen } from '../src/management';
import { REVIEW_YES } from '../src/gate';

const D = '@avvaiyarpadasalai.org';
const Q1 = 'list the student who are not join to APS Tamil Class more than 5 weeks continuously?';
const Q2 = 'Which Teacher is class timing is less then 1.5 Hrs?';
const Q3 = 'Which Teacher is not able to grade the student Home Works?';
const Q4 = 'Analysis and let me know how to improve the Tamil Classes very efficiently and interactive?';

const ABS = { runDate: '2026-12-02', moreThan: 5, asked: 5, schoolRule: 4, count: 2, students: [
  { name: 'Aarav Jegan', apsId: 'APS3386', classes: 'NILAI 1 - EA', weeksAbsent: 8, lastAttended: '2026-10-10', teachers: 'Diya', hm: 'Karunambikai' },
  { name: 'Yusuf Mohideen', apsId: 'APS3020', classes: 'NILAI 1 - EA', weeksAbsent: 6, lastAttended: '', teachers: 'Diya', hm: '' }] };
const INS = { weeks: [{ weekOf: 'WK-2026-12-04', weekNo: 13 }], week: { weekOf: 'WK-2026-12-04', weekNo: 13, totals: { classes: 2, sessions: 2, conducted: 2, notConducted: 0, teacherAbsences: 0, studentAbsences: 4, studentRows: 14 }, sessions: [] },
  teacherTime: [{ teacher: 'Diya', classes: 'NILAI 1 - EA', scheduledMinutes: [90], sessions: 12, shortSessions: 5, avgMinutes: 71 }, { teacher: 'Ravi', classes: 'NILAI 9 - X', scheduledMinutes: [60], sessions: 10, shortSessions: 0, avgMinutes: 62 }],
  weekShortSessions: [{ teacher: 'Diya', className: 'NILAI 1 - EA', date: '2026-12-04', minutes: 58, scheduled: 90 }] };
const AM = { window: { from: '2026-11-07', to: '2026-12-07' }, thresholds: { gradingGraceDays: 7 },
  teachers: [{ name: 'Rajeswari Sethu', attention: 'RED', classes: [{ id: '2', name: 'NILAI 99 - LA | FRI' }], counts: { ungraded: 22, ungradedOverdue: 9, graded: 6, missing: 4 } },
    { name: 'Kiruthika Karthic', attention: 'YELLOW', classes: [{ id: '1', name: 'NILAI 3 - EF | FRI' }], counts: { ungraded: 2, ungradedOverdue: 0, graded: 30, missing: 0 } },
    { name: 'Pranitha', attention: 'GREEN', classes: [{ id: '3', name: 'NILAI 2' }], counts: { ungraded: 0, ungradedOverdue: 0, graded: 12 } }],
  items: [{ status: 'UNGRADED', type: 'HW', c: '2' }, { status: 'UNGRADED', type: 'HW', c: '2' }, { status: 'UNGRADED', type: 'QZ', c: '2' }],
  totals: { assigned: 60, submitted: 40, graded: 18, ungraded: 22, missing: 6, submissionRate: 67, gradingRate: 45 }, classes: [] };
const REPORT = { found: true, type: 'DAILY', key: '2026-12-06', available: ['2026-12-06', '2026-12-05'], report: { 'Report Date': '2026-12-06', 'Class Count': '3', 'Student Count': '8', 'Students Present': '5',
  'Students With Attendance Records': '8', 'Attendance %': '62.5', 'Teachers': '3', 'Available Teachers': '3', 'Not Available Teachers': '0', 'Availability Not Set': '0',
  'Positive Summary': 'பங்கேற்பு பதிவுள்ள அனைத்து வகுப்புகளிலும் ஆசிரியர் Google Meet-இல் இருந்தார். | தொழில்நுட்பப் பிழைகள் எதுவும் பதிவாகவில்லை.', 'Problem Summary': 'பங்கேற்பு 62.5%',
  'Full Tamil Report': 'APS தினசரி வகுப்பு சுருக்கம் – டிசம்பர் 6 ஞாயிற்றுக்கிழமை\nவணக்கம்,' } };

function setup(over: Record<string, unknown> = {}) {
  const cfg = loadConfig({ SUGA_CHAT_LIMIT_STAFF: '30', AGENT_SUGA_SECRET: 'd1'.repeat(32), AGENT_SUGA_PORTAL_SECRET: 'p1'.repeat(32), KNOWLEDGE_BASE_PATH: '/nonexistent', ASK_SUGA_OTP_ENABLED: 'false' } as any);
  const settingsFile = new SettingsFile(null); const settings = () => settingsFile.get();
  const llm = new FakeLlm(() => 'website answer'); const knowledge = new KnowledgeStore(null), indexer = new Indexer(knowledge, llm, settings);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['hm' + D]: 'headmaster', ['priya' + D]: 'teacher' },
    { getContinuousAbsence: ABS, getAttendanceInsights: INS, getAssignmentMonitoring: AM, getDailySummaryReport: REPORT, getClassCoverageTracking: { rows: [] }, getTempTeacherData: { assignments: [] }, ...over });
  const now = () => new Date('2026-12-07T17:00:00Z');
  const d: AssistDeps = { cfg, dash, store: new MemoryStore(), llm, settings, knowledge, updates: new PriorityUpdates(indexer, null, now), now, log: () => {}, mail: new MemoryMailer(false) };
  return { d, dash };
}
const ask = async (x: ReturnType<typeof setup>, email: string, q: string, language = 'en') => {
  await assist(x.d, { source: 'dashboard', email, language, question: REVIEW_YES });
  return assist(x.d, { source: 'dashboard', email, language, question: q });
};

test('the four questions as written + report questions are recognised; numbers read from the question', () => {
  assert.equal(classifyOps(Q1), 'ABSENT_STREAK'); assert.equal(classifyOps(Q2), 'SHORT_CLASS'); assert.equal(classifyOps(Q3), 'GRADING_BACKLOG'); assert.equal(classifyOps(Q4), 'IMPROVEMENT');
  for (const q of ["Show yesterday's daily class summary", 'APS Daily Class Summary & Review - Management Report for December 6', 'monthly report for November', 'Show the management report'])
    assert.equal(classifyOps(q), 'DAILY_REPORT', q);
  assert.equal(classifyOps('Which students have missed more than 4 classes?'), 'STUDENT_ATTENDANCE', 'classes (not weeks) unchanged');
  assert.equal(weeksFrom(Q1), 5); assert.equal(weeksFrom('absent 6 weeks or more'), 5); assert.equal(weeksFrom('continuously absent'), 4);
  assert.equal(minutesFrom(Q2), 90); assert.equal(minutesFrom('less than 80 minutes'), 80); assert.equal(minutesFrom('under 1 hour'), 60);
  assert.deepEqual(reportWhen("yesterday's report", '2026-12-07'), { date: '2026-12-06' }); assert.deepEqual(reportWhen('report for December 6', '2026-12-07'), { date: '2026-12-06' });
  assert.deepEqual(reportWhen('report 12/5', '2026-12-07'), { date: '2026-12-05' }); assert.deepEqual(reportWhen('monthly report for November', '2026-12-07'), { month: '2026-11' });
  assert.deepEqual(reportWhen('last monthly report', '2026-12-07'), { month: '2026-11' }); assert.deepEqual(reportWhen('management report', '2026-12-07'), {});
});

test('Q1 students not attending more than 5 weeks in a row: same rule as the Wednesday check, the asker\'s classes', async () => {
  const x = setup(); const r = await ask(x, 'hm' + D, Q1);
  assert.equal(r.status, 'ANSWERED'); assert.deepEqual(x.dash.calls.find((c) => c.fn === 'getContinuousAbsence')!.args[0], { moreThan: 5 });
  assert.match(r.answer, /more than 5 consecutive class weeks/); assert.match(r.answer, /Same rule as the Wednesday Continuous Student Absence check/);
  assert.match(r.answer, /• Aarav Jegan \(APS3386\) — NILAI 1 - EA · 8 weeks · last attended 2026-10-10 · teacher Diya · HM Karunambikai/);
  assert.match(r.answer, /Yusuf Mohideen .* last attended not this year/); assert.match(r.answer, /call each family/);
  assert.equal((await ask(x, 'priya' + D, Q1)).status, 'ANSWERED', 'a teacher may ask (their own students)');
});

test('Q2 teachers under 1.5 h: Meet minutes this school year + this week + scheduled length; leadership only', async () => {
  const x = setup(); const r = await ask(x, 'admin' + D, Q2);
  assert.deepEqual(x.dash.calls.find((c) => c.fn === 'getAttendanceInsights')!.args[0], { shortMinutes: 90 });
  assert.match(r.answer, /less than 1\.5 h \(90 min\)/); assert.match(r.answer, /Scheduled shorter than 90 min:\*\*\n• Ravi — NILAI 9 - X: scheduled 60 min/);
  assert.match(r.answer, /• Diya — NILAI 1 - EA: 5 of 12 classes short · average 71 min/); assert.match(r.answer, /• Diya — NILAI 1 - EA 12-04: 58 min of 90/);
  assert.equal((await ask(x, 'priya' + D, Q2)).status, 'REFUSED');
});

test('Q3 teachers not grading homework: overdue first, homework counted separately, actions; leadership only', async () => {
  const x = setup(); const r = await ask(x, 'admin' + D, Q3);
  assert.match(r.answer, /• 🔴 Rajeswari Sethu — NILAI 99 - LA: 22 to grade \(9 overdue, 2 homework\) · graded 6 of 28 submitted/);
  assert.match(r.answer, /🟡 Kiruthika Karthic/); assert.ok(!/Pranitha/.test(r.answer), 'nothing to grade → not listed');
  assert.match(r.answer, /grade it within 7 days/); assert.equal((await ask(x, 'priya' + D, Q3)).status, 'REFUSED');
});

test('Q4 improvement analysis: findings from the data + practical, interactive suggestions (teachers too)', async () => {
  const x = setup(); const r = await ask(x, 'admin' + D, Q4);
  assert.match(r.answer, /How to improve the Tamil classes — analysis/); assert.match(r.answer, /\[Confirmed\] Student attendance this week: 71% \(below the 85% goal\)/);
  assert.match(r.answer, /\[Confirmed\] 2 student\(s\) have not attended for 5\+ consecutive weeks/); assert.match(r.answer, /1 teacher\(s\) often in Meet for less than 1\.5 h/);
  assert.match(r.answer, /1 teacher\(s\) with overdue grading/); assert.match(r.answer, /\*\*Attendance:\*\*/); assert.match(r.answer, /breakout rooms/); assert.match(r.answer, /Tamil Thadam points/);
  const t = await ask(x, 'priya' + D, Q4); assert.equal(t.status, 'ANSWERED'); assert.ok(!/Teachers:\*\* a monthly/.test(t.answer), 'teacher-circle advice is for leaders');
});

test('Daily Class Summary & Review report: the saved report (numbers, summaries as bullets), the full Tamil text when asked in Tamil, not found, not set up', async () => {
  const x = setup(); const r = await ask(x, 'admin' + D, "Show yesterday's daily class summary");
  assert.deepEqual(x.dash.calls.find((c) => c.fn === 'getDailySummaryReport')!.args[0], { date: '2026-12-06' });
  assert.match(r.answer, /APS Daily Class Summary & Review — 2026-12-06 — Management Report/); assert.match(r.answer, /Classes: 3 · Students: 8 · Joined Meet: 5 \/ 8 · Attendance: 62\.5%/);
  assert.match(r.answer, /What went well\*\*\n• பங்கேற்பு பதிவுள்ள .*\n• தொழில்நுட்பப் பிழைகள்/); assert.match(r.answer, /ask in Tamil to see it here/);
  const ta = await ask(x, 'hm' + D, 'தினசரி அறிக்கை', 'ta'); assert.match(ta.answer, /முழு அறிக்கை\*\*\nAPS தினசரி வகுப்பு சுருக்கம்/);
  assert.equal((await ask(x, 'priya' + D, 'Show the management report')).status, 'REFUSED', 'management only');
  const nf = setup({ getDailySummaryReport: { found: false, type: 'DAILY', asked: '2026-12-01', available: ['2026-12-06'] } });
  assert.match((await ask(nf, 'admin' + D, 'daily report 12/1')).answer, /No Daily Class Summary report for 2026-12-01\. Reports available: 2026-12-06/);
  const off = setup({ getDailySummaryReport: { found: false, unavailable: true, reason: 'Set the Script Property DAILY_SUMMARY_SPREADSHEET_ID (the Daily Summary spreadsheet ID) so Azure may read it.' } });
  assert.match((await ask(off, 'admin' + D, 'daily report')).answer, /DAILY_SUMMARY_SPREADSHEET_ID/);
});
