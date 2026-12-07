/**
 * v0.5.0 — Google review step (every user), e-mail code for privileged roles, role-based operational answers from Dashboard data.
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
import { classifyOps, thresholdFrom, expectedClassesFrom, buildOpsAnswer } from '../src/ops';
import { apsRoleOf, REVIEW_YES, REVIEW_NOT_YET, REVIEW_CONTINUE, OTP_TTL_MS } from '../src/gate';
import { handleChat, signChat, Nonces } from '../src/chatApi';

const D = '@avvaiyarpadasalai.org';
const INSIGHTS = {
  threshold: 5, weeks: [{ weekOf: 'WK-2026-12-04', weekNo: 13, from: '2026-12-04', to: '2026-12-05' }], schoolYear: {},
  week: { weekOf: 'WK-2026-12-04', weekNo: 13, from: '2026-12-04', to: '2026-12-05', totals: { classes: 12, sessions: 12, conducted: 11, notConducted: 1, teacherAbsences: 2, studentAbsences: 9, studentRows: 120 },
    sessions: [{ date: '2026-12-05', className: 'NILAI 3 - B', conducted: false, teachersPresent: [], teachersAbsent: ['Ravi'], substitutes: [], studentsPresent: 0, studentsPartial: 0, studentsAbsent: 9, studentsTotal: 9 }] },
  day: { date: '2026-12-05', totals: { classes: 6, sessions: 6, conducted: 5, notConducted: 1, teacherAbsences: 1, studentAbsences: 9, studentRows: 60 }, sessions: [{ date: '2026-12-05', className: 'NILAI 3 - B', conducted: false, teachersPresent: [], teachersAbsent: ['Ravi'], substitutes: [], studentsPresent: 0, studentsPartial: 0, studentsAbsent: 9, studentsTotal: 9 }] },
  students: [{ name: 'Meena', email: 'meena_aps2' + D, className: 'NILAI 2 - A', classes: 13, absent: 6, partial: 0, attendancePct: 54, lastAttended: '2026-11-14' }], studentsAtRisk: 1,
  teacherConcerns: [{ teacher: 'Priya', email: 'priya' + D, className: 'NILAI 2 - A', date: '2026-12-05', status: 'ABSENT', reason: 'Sick leave', substitute: 'On Call', classConducted: true },
    { teacher: 'Ravi', email: 'ravi' + D, className: 'NILAI 3 - B', date: '2026-12-05', status: 'ABSENT', reason: '', substitute: '', classConducted: false }], teacherConcernCount: 2,
};
const CARD = { completed: 40, awaitingGrading: 7, missing: 12, requireAttention: 2, needAttention: 3, onTrack: 8, submissionRate: 76, gradingRate: 85, student: false };

function setup(over: Record<string, string> = {}, mailFail = false) {
  const cfg = loadConfig({ SUGA_CHAT_LIMIT_STAFF: '20', SUGA_CHAT_LIMIT_PARENT: '5', AGENT_SUGA_SECRET: 'd1'.repeat(32), AGENT_SUGA_PORTAL_SECRET: 'p1'.repeat(32), KNOWLEDGE_BASE_PATH: '/nonexistent', ...over } as any);
  const settingsFile = new SettingsFile(null); const settings = () => settingsFile.get();
  const llm = new FakeLlm(() => 'Enrollment starts June 15, 2027.');
  const knowledge = new KnowledgeStore(null), indexer = new Indexer(knowledge, llm, settings);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['hm' + D]: 'headmaster', ['vp' + D]: 'headmaster', ['bod' + D]: 'vcfo_amchsts_bod', ['priya' + D]: 'teacher' },
    { getAttendanceInsights: (e: string) => (e === 'hm' + D ? { ...INSIGHTS, students: [], studentsAtRisk: 0 } : INSIGHTS), getAssignmentHealthCard: CARD });
  dash.labels['vp' + D] = { label: 'Vice Principal', scope: 'assigned' }; dash.labels['hm' + D] = { label: 'Head Master', scope: 'assigned' };
  const store = new MemoryStore(), mail = new MemoryMailer(mailFail), logs: string[] = [];
  let t = new Date('2026-12-05T20:00:00Z').getTime();
  const now = () => new Date(t);
  const d: AssistDeps = { cfg, dash, store, llm, settings, knowledge, updates: new PriorityUpdates(indexer, null, now), now, log: (m) => logs.push(m), mail };
  return { d, dash, store, mail, logs, advance: (ms: number) => { t += ms; } };
}
const codeOf = (m: MemoryMailer) => (/code is (\d{6})/.exec(m.sent[m.sent.length - 1].text) || [])[1];

test('review: language → review required (link + Yes / Not yet); blocked until confirmed; Not yet keeps the gate; preserved; every role and the Portal', async () => {
  const x = setup();
  for (const [source, email] of [['portal', 'parent@gmail.com'], ['dashboard', 'priya' + D], ['dashboard', 'admin' + D]] as const) {
    const l = await assist(x.d, { source, email, question: 'English' });
    assert.equal(l.status, 'REVIEW_REQUIRED', source + ' ' + email); assert.equal(l.gate!.url, 'https://g.page/r/CUwNOLbnb2InEAE/review');
    assert.deepEqual(l.choices!.map((c) => c.send), [REVIEW_YES, REVIEW_NOT_YET]); assert.match(l.answer, /https:\/\/g\.page\/r\/CUwNOLbnb2InEAE\/review/); assert.equal(l.gate!.send, REVIEW_YES, 'clicking the review button confirms');
    const q = await assist(x.d, { source, email, language: 'en', question: 'When does enrollment start?' });
    assert.equal(q.status, 'REVIEW_REQUIRED', 'a question is blocked (also a direct call with the language set)');
    const n = await assist(x.d, { source, email, language: 'en', question: REVIEW_NOT_YET });
    assert.equal(n.status, 'REVIEW_REQUIRED'); assert.match(n.answer, /Please submit your Google Review to continue/);
    assert.equal((await assist(x.d, { source, email, language: 'en', question: REVIEW_CONTINUE })).status, 'REVIEW_REQUIRED', 'Skip / Continue is not a way round');
  }
  // v0.5.1: a typed "Yes" (older chat windows without buttons) also confirms; a real question never does
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'priya' + D, language: 'en', question: 'Yes' })).status, 'READY');
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'priya' + D, language: 'en', question: 'When does enrollment start?' })).status !== 'REVIEW_REQUIRED', true);
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'admin' + D, language: 'en', question: 'yes what is the fee?' })).status, 'REVIEW_REQUIRED');
  const y = await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: REVIEW_YES });
  assert.equal(y.status, 'READY'); assert.match(y.answer, /Thank you for supporting Avvaiyar Padasalai/);
  // a new chat window (refresh / another tab / browser): the language step now offers Continue / Skip, questions go through
  const again = await assist(x.d, { source: 'portal', email: 'parent@gmail.com', question: 'தமிழ்' });
  assert.equal(again.status, 'LANGUAGE_SET'); assert.equal(again.language, 'ta'); assert.match(again.answer, /நன்றி/);
  assert.deepEqual(again.choices!.map((c) => c.id), ['review_continue', 'review_skip']);
  assert.equal((await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: REVIEW_CONTINUE })).status, 'READY');
  assert.notEqual((await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: 'When does enrollment start?' })).status, 'REVIEW_REQUIRED');
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'hm' + D, language: 'en', question: 'When does enrollment start?' })).status, 'REVIEW_REQUIRED', 'another person still blocked');
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'admin' + D, question: '/debug x' })).status, 'REVIEW_REQUIRED', 'admin commands too');
});

test('review: a new gate version asks again; turned off → the normal flow; the signed API path enforces it', async () => {
  const x = setup();
  await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: REVIEW_YES });
  const v2 = setup({ GOOGLE_REVIEW_GATE_VERSION: '2027-01' }); v2.d.store = x.d.store;
  assert.equal((await assist(v2.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: 'Fees?' })).status, 'REVIEW_REQUIRED');
  const off = setup({ ASK_SUGA_GOOGLE_REVIEW_ENABLED: 'false' });
  assert.equal((await assist(off.d, { source: 'portal', email: 'p2@gmail.com', question: 'English' })).status, 'LANGUAGE_SET');
  // direct server-to-server call (signed like the Portal) without confirmation → blocked
  const p = JSON.stringify({ v: 1, source: 'portal', email: 'p3@gmail.com', question: 'Fees?', language: 'en' }), ts = String(Date.now()), nonce = 'n0nce-12345678';
  const r: any = await handleChat(x.d, new Nonces(), { chat: 1, p, ts, nonce, sig: signChat('p1'.repeat(32), ts, nonce, p) });
  assert.equal(r.body.result.status, 'REVIEW_REQUIRED');
});

async function confirmed(x: ReturnType<typeof setup>, email: string) { await assist(x.d, { source: 'dashboard', email, language: 'en', question: REVIEW_YES }); }

test('code: privileged question → code to the session e-mail (masked); right code → role confirmed + the pending question answered; wrong / expired / locked / too many; never logged', async () => {
  const x = setup(); const a = 'admin' + D; await confirmed(x, a);
  const r1 = await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: 'Which students missed more than 4 classes?' });
  assert.equal(r1.status, 'OTP_SENT'); assert.match(r1.answer, /\*\*admin@avvaiyarpadasalai\.org\*\*/, 'v0.6.0: the full address'); assert.match(r1.answer, /Not received\? Look in Spam/); assert.ok(x.logs.some((l) => /verification code e-mailed \(ADMIN, Gmail message m1\)/.test(l)) && !x.logs.some((l) => /\d{6}/.test(l)), 'message id logged, never the code'); assert.equal(x.mail.sent[0].to, a);
  const code = codeOf(x.mail)!;
  assert.equal((await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: code === '000000' ? '111111' : '000000' })).status, 'REFUSED', 'wrong code');
  const ok = await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: code });
  assert.equal(ok.status, 'ANSWERED'); assert.match(ok.answer, /Identity verified successfully/); assert.match(ok.answer, /APS Role: Admin/); assert.match(ok.answer, /Meena/);
  assert.ok(!JSON.stringify(x.store.audits).includes(code) && !x.logs.join(' ').includes(code) && !JSON.stringify(x.store.chats).includes(code), 'the code is never stored or logged');
  assert.ok(!Array.from(x.store.kv.values()).join(' ').includes('"' + code + '"'), 'only a hash is kept');
  assert.ok(x.store.audits.some((r) => r.status === 'VERIFIED') && x.store.audits.some((r) => r.category === 'STUDENT_ATTENDANCE' && r.sources === 'attendance'));
  // verified for 8 hours: the next privileged question needs no code
  assert.equal((await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: 'Is any teacher not attending classes this week?' })).status, 'ANSWERED');
  // expired code
  const b = 'bod' + D, y = setup(); await confirmed(y, b);
  await assist(y.d, { source: 'dashboard', email: b, language: 'en', question: 'Any major problems?' });
  y.advance(OTP_TTL_MS + 1000);
  assert.match((await assist(y.d, { source: 'dashboard', email: b, language: 'en', question: codeOf(y.mail)! })).answer, /expired/);
  // 5 wrong → locked; 3 codes per 15 minutes
  const z = setup(); await confirmed(z, b);
  await assist(z.d, { source: 'dashboard', email: b, language: 'en', question: 'Any major problems?' });
  const good = codeOf(z.mail)!, bad = good === '123456' ? '654321' : '123456';
  for (let n = 0; n < 5; n++) await assist(z.d, { source: 'dashboard', email: b, language: 'en', question: bad });
  assert.match((await assist(z.d, { source: 'dashboard', email: b, language: 'en', question: 'Any major problems?' })).answer, /blocked for 15 minutes/);
  const w = setup(); await confirmed(w, b);
  for (let n = 0; n < 3; n++) await assist(w.d, { source: 'dashboard', email: b, language: 'en', question: 'Any major problems?' });
  assert.match((await assist(w.d, { source: 'dashboard', email: b, language: 'en', question: 'Any major problems?' })).answer, /Too many codes/);
  // e-mail cannot be sent → no access
  const m = setup({}, true); await confirmed(m, a);
  assert.equal((await assist(m.d, { source: 'dashboard', email: a, language: 'en', question: 'Any major problems?' })).status, 'UNAVAILABLE');
});

test('roles: teacher and parent refused for operational data; HM / VP confirmed with their scope; Dashboard reads run as that person', async () => {
  const x = setup({ ASK_SUGA_OTP_ENABLED: 'false' });
  for (const e of ['priya' + D, 'hm' + D, 'vp' + D]) await confirmed(x, e);
  assert.equal((await assist(x.d, { source: 'dashboard', email: 'priya' + D, language: 'en', question: 'Which students missed more than 4 classes?' })).status, 'REFUSED');
  await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: REVIEW_YES });
  const parent = await assist(x.d, { source: 'portal', email: 'parent@gmail.com', language: 'en', question: 'Which students missed more than 4 classes?' });
  assert.notEqual(parent.status, 'ANSWERED'); assert.ok(!/Meena/.test(parent.answer), 'the Portal never gets operational data');
  const hm = await assist(x.d, { source: 'dashboard', email: 'hm' + D, language: 'en', question: 'Which students missed more than 4 classes?' });
  assert.equal(hm.status, 'ANSWERED'); assert.match(hm.answer, /your assigned classes/); assert.ok(!/Meena/.test(hm.answer), 'the HM sees only what the Dashboard gives them');
  assert.ok(x.dash.calls.filter((c) => c.fn === 'getAttendanceInsights').every((c) => c.email === 'hm' + D), 'read as the HM, never as someone else');
  assert.equal(apsRoleOf('headmaster', 'Vice Principal'), 'VP'); assert.equal(apsRoleOf('headmaster', ''), 'HM'); assert.equal(apsRoleOf('vcfo_amchsts_bod', ''), 'BOD');
});

test('operational questions: intents, numbers parsed, evidence-based answers (today, problems, students 4+, teachers, improve, weekly 13, Classroom)', async () => {
  const cases: [string, string][] = [["How was today's class?", 'CLASS_STATUS'], ['How did today\'s classes go?', 'CLASS_STATUS'], ['What happened in class today?', 'CLASS_STATUS'],
    ['Is there any major problem?', 'PROBLEM_DETECTION'], ['Which students have missed more than 4 classes?', 'STUDENT_ATTENDANCE'], ['Show attendance concerns.', 'STUDENT_ATTENDANCE'],
    ['Is any teacher not attending classes this week?', 'TEACHER_ATTENDANCE'], ['How can I improve my class?', 'IMPROVEMENT'], ['What areas should we improve?', 'IMPROVEMENT'],
    ["Give status on this week's 13 classes.", 'WEEKLY_STATUS'], ['What went well?', 'WEEKLY_STATUS'], ['What went wrong?', 'WEEKLY_STATUS'], ['Show Google Classroom activity.', 'GOOGLE_CLASSROOM'],
    ['When does enrollment start?', '']];
  for (const [q, c] of cases) assert.equal(classifyOps(q) || '', c, q);
  assert.equal(thresholdFrom('more than 4 classes'), 5); assert.equal(thresholdFrom('4+ classes'), 4); assert.equal(expectedClassesFrom("this week's 13 classes"), 13);
  const x = setup({ ASK_SUGA_OTP_ENABLED: 'false' }); const a = 'admin' + D; await confirmed(x, a);
  const ask = async (q: string) => (await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: q })).answer;
  const today = await ask("How was today's class?");
  assert.match(today, /Data period: 2026-12-05/); assert.match(today, /Classes: 6/); assert.match(today, /NILAI 3 - B 2026-12-05/);
  assert.equal(x.dash.calls.find((c) => c.fn === 'getAttendanceInsights')!.args[0] && (x.dash.calls.find((c) => c.fn === 'getAttendanceInsights')!.args[0] as any).date, '2026-12-05', 'today in New York');
  const weekly = await ask("Give status on this week's 13 classes.");
  assert.match(weekly, /Classes: 12 \(expected 13, difference -1\)/); assert.match(weekly, /What went well/); assert.match(weekly, /What went wrong/); assert.match(weekly, /Recommended actions/);
  assert.match(weekly, /Ravi.*no substitute recorded/); assert.match(weekly, /Priya.*Sick leave.*substitute: On Call/);
  const gc = await ask('Show Google Classroom activity.'); assert.match(gc, /missing 12/); assert.match(gc, /submission rate 76%/);
  const imp = await ask('How can I improve my class?'); assert.match(imp, /Areas to improve/); assert.match(imp, /\[Confirmed\]/);
  // nothing invented: no data → says so
  const none = buildOpsAnswer('STUDENT_ATTENDANCE', { insights: null, classroom: null, period: '', insightsError: 'DASHBOARD_HTTP_500' }, 'en', { role: 'admin', label: '', scope: 'all' }, 'q');
  assert.equal(none.status, 'UNAVAILABLE'); assert.match(none.text, /could not retrieve/);
  const quiet = buildOpsAnswer('PROBLEM_DETECTION', { insights: { ...INSIGHTS, week: { ...INSIGHTS.week, totals: { classes: 2, sessions: 2, conducted: 2, notConducted: 0, teacherAbsences: 0, studentAbsences: 0, studentRows: 20 }, sessions: [] }, students: [], studentsAtRisk: 0, teacherConcerns: [] }, classroom: { ...CARD, missing: 0, awaitingGrading: 0 }, period: 'Week 13' }, 'en', { role: 'admin', label: '', scope: 'all' }, 'q');
  assert.match(quiet.text, /No major issue was identified from the available APS data/);
  const ta = await ask("Give status on this week's 13 classes.".replace('Give', 'Give'));
  assert.ok(ta.length > 0);
});

test('v0.6.0: without GOOGLE_SERVICE_ACCOUNT_JSON no code is "sent" — the person is told it could not be sent, and the start-up log warns', async () => {
  const { NoMailer } = await import('../src/mailer');
  const { configWarnings } = await import('../src/config');
  assert.deepEqual(await new NoMailer().send(), { ok: false, error: 'MAIL_NOT_CONFIGURED' });
  const x = setup(); (x.d as any).mail = new NoMailer(); const a = 'admin' + D; await confirmed(x, a);
  const r = await assist(x.d, { source: 'dashboard', email: a, language: 'en', question: 'Is there any major problem?' });
  assert.equal(r.status, 'UNAVAILABLE'); assert.match(r.answer, /could not be sent/); assert.ok(!/I sent a 6-digit code/.test(r.answer));
  assert.match(configWarnings(loadConfig({} as any), {} as any).join('\n'), /cannot e-mail verification codes/);
  assert.ok(!configWarnings(loadConfig({ ASK_SUGA_OTP_ENABLED: 'false' } as any), {} as any).join('\n').includes('verification codes'));
});
