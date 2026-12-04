/** Agent Suga phase 1: signing, data rule, budget cap, role-scoped facts, briefing delivery modes, the daily round. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, configWarnings } from '../src/config';
import { signAgent, SignedDashboard, FixtureDashboard } from '../src/dashboard';
import { redact, compactJson, dropKey } from '../src/redact';
import { Budget, BUDGET_EXCEEDED, priceOf, monthKey } from '../src/budget';
import { MemoryStore } from '../src/store';
import { FakeModel } from '../src/model';
import { MemoryMailer } from '../src/mailer';
import { gatherFacts, classDayTime } from '../src/facts';
import { runBriefing, briefingSystemPrompt, type BriefingDeps } from '../src/briefing';
import { briefingRound } from '../src/scheduler';

const D = '@avvaiyarpadasalai.org';
const FRI = new Date('2026-12-04T12:00:00Z'); // Friday 7:00 AM in New York

test('signature: the same text the Dashboard v0.37.0 checks (vector computed with the Dashboard\'s own signAgent)', async () => {
  assert.equal(signAgent('a7'.repeat(32), '1796300000000', '0f8fad5b-d9cb-469f-a165-70867728950e', '{"v":1,"action":"whoami","email":"admin@avvaiyarpadasalai.org"}'),
    'aa3d09a557402ff0675817e81acf0dc512d7d548ecd08dfa674f74066dc325a5');
  // the client sends { suga: 1, p, ts, nonce, sig } and reads { ok, result }
  let sent: any = null;
  const dash = new SignedDashboard('https://dash.example', 'a7'.repeat(32), async (_u, init) => { sent = JSON.parse(init.body); return { status: 200, text: async () => JSON.stringify({ ok: true, result: { role: 'teacher' } }) }; });
  assert.equal(await dash.whoami('t' + D), 'teacher');
  assert.equal(sent.suga, 1); assert.equal(sent.sig, signAgent('a7'.repeat(32), sent.ts, sent.nonce, sent.p));
  const refused = new SignedDashboard('https://dash.example', 'a7'.repeat(32), async () => ({ status: 403, text: async () => JSON.stringify({ ok: false, code: 'NOT_ALLOWED' }) }));
  assert.deepEqual(await refused.call('t' + D, 'getDashboardData'), { error: 'DASHBOARD_NOT_ALLOWED' });
  assert.deepEqual(await new SignedDashboard('', '').call('t' + D, 'x'), { error: 'DASHBOARD_NOT_CONFIGURED' });
});

test('data rule: contact, address and payment fields never reach the model; class data does', () => {
  const v = redact({ name: 'Meena', grade: 'A', attendance: '92%', feedback: 'good', meetJoined: true, parentEmail: 'mom@gmail.com', parent: { phone: '1' },
    phoneNumber: '+1 (732) 555-0199', address: '12 Main St', zipCode: '08820', paymentStatus: 'PAID', meetLink: 'https://meet.google.com/abc',
    note: 'Call me at 732-555-0199 or visit 45 Oak Avenue, see https://x.y/z?token=1' }) as any;
  assert.deepEqual(Object.keys(v).sort(), ['attendance', 'feedback', 'grade', 'meetJoined', 'name', 'note']);
  assert.equal(v.note, 'Call me at [phone] or visit [address], see [link]');
  assert.ok(dropKey('Parent_Email') && dropKey('studentAddress') && !dropKey('feedbackCount') && !dropKey('classTime'));
  const big = compactJson({ rows: Array.from({ length: 500 }, (_, i) => ({ i, s: 'x'.repeat(300) })) }, 3500);
  assert.ok(big.length <= 3500, 'cut to size'); assert.doesNotThrow(() => JSON.parse(big));
});

test('budget: the worst case of a call is checked before it is made; a call over the cap is refused (no model call)', async () => {
  const store = new MemoryStore(), prices = { 'claude-haiku-4-5': [1, 5] as [number, number] };
  const now = () => FRI, model = new FakeModel(() => 'ok', { inputTokens: 1_000_000, outputTokens: 0 });
  const b = new Budget(store, prices, 2, now);
  assert.equal(priceOf(prices, 'claude-haiku-4-5', 1_000_000, 100_000), 1.5);
  await b.run(model, { model: 'claude-haiku-4-5', system: 's', user: 'u', maxTokens: 100 }, 't'); // costs $1
  assert.equal(await b.spent(), 1);
  await assert.rejects(b.run(model, { model: 'claude-haiku-4-5', system: 's', user: 'x'.repeat(3_000_000), maxTokens: 100 }, 't'), (e: Error) => e.message.startsWith(BUDGET_EXCEEDED));
  assert.equal(model.asked.length, 1, 'refused before calling the model');
  await assert.rejects(b.run(model, { model: 'unknown-model', system: 's', user: 'u', maxTokens: 10 }, 't'), /NO_PRICE/);
  assert.equal(monthKey(new Date('2026-12-01T03:00:00Z')), '2026-11', 'New York month');
});

const COURSES = [
  { id: '101', name: 'NILAI 3 - EF | FRI 6:30 - 8:00 PM EST | AY26-27', nilai: '3', teachers: [{ name: 'Priya', email: 'priya' + D }], students: [{ email: 'a' + D }, { email: 'b' + D }], teacherAvailabilityStatus: 'Available to Take Classes', meetLink: 'https://meet.google.com/x' },
  { id: '102', name: 'NILAI 1 - EA | SAT 10:00 - 11:30 AM EST | AY26-27', nilai: '1', teachers: [{ name: 'Kavi' }], students: [], teacherAvailabilityStatus: 'Not Available to Take Classes', teacherAvailabilityAlt: 'none' },
];
function deps(over: Partial<{ briefing: 'off' | 'preview' | 'on'; cap: number; mailFail: boolean; answers: Record<string, unknown> }> = {}) {
  const cfg = loadConfig({ SUGA_PILOT_EMAILS: 'admin' + D + ',priya' + D + ',student_aps1' + D + ',x@gmail.com', SUGA_PREVIEW_TO: 'admin' + D, SUGA_BRIEFING: over.briefing || 'preview',
    SUGA_MONTHLY_BUDGET_USD: String(over.cap ?? 25), AGENT_SUGA_SECRET: 'a7'.repeat(32), DASHBOARD_URL: 'https://dash.example', ANTHROPIC_API_KEY: 'k' } as any);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['priya' + D]: 'teacher' }, over.answers || {
    getDashboardData: (e: string) => ({ name: e.startsWith('priya') ? 'Priya' : 'Admin', courses: e.startsWith('priya') ? [COURSES[0]] : COURSES }),
    getRealtimeStatusSnapshot: { teacherNotInClass: { 101: { stage: 'reported' } }, needsTechSupport: {}, classStatusManual: {}, presence: { 'a@x': 1 } },
    listTickets: { tickets: [{ id: 'APS-1', subject: 'Cannot join Meet', status: 'OPEN', parentPhone: '732-555-0100' }] },
    getApplyLeaveData: { requests: [] },
    getAssignmentMonitoring: { pending: 3 },
    getLastSyncInfo: { at: '2026-12-03T22:05:00Z', ok: true },
  });
  const store = new MemoryStore(), model = new FakeModel((r) => 'வணக்கம்,\nTODAY: briefing for ' + (r.system.includes('Teacher') ? 'teacher' : 'admin')), mail = new MemoryMailer(!!over.mailFail);
  const logs: string[] = [];
  const d: BriefingDeps = { cfg, dash, model, mail, store, budget: new Budget(store, cfg.prices, cfg.monthlyBudgetUsd, () => FRI), now: () => FRI, log: (m) => logs.push(m) };
  return { d, dash, store, model, mail, logs, cfg };
}

test('facts: read AS the person, with the screens of their role; today\'s classes picked from the class name; failures listed, never fatal', async () => {
  assert.deepEqual(classDayTime(COURSES[0].name), { day: 'FRI', time: '6:30 - 8:00 PM EST' });
  const { dash } = deps();
  const f = await gatherFacts(dash, 'priya' + D, 'teacher', FRI);
  assert.ok(dash.calls.every((c) => c.email === 'priya' + D), 'every read as the teacher herself');
  assert.deepEqual(dash.calls.map((c) => c.fn).sort(), ['getApplyLeaveData', 'getAssignmentMonitoring', 'getDashboardData', 'getRealtimeStatusSnapshot', 'listTickets']);
  assert.equal(f.classes.today.length, 1); assert.equal(f.classes.today[0].students, 2); assert.equal(f.today.weekday, 'Fri');
  const text = JSON.stringify(f);
  assert.ok(!/meet\.google|732-555|parentPhone|presence/.test(text), 'no links, phones or presence lists');
  const a = await gatherFacts(dash, 'admin' + D, 'admin', FRI);
  assert.ok(dash.calls.some((c) => c.email === 'admin' + D && c.fn === 'getLastSyncInfo'), 'admin screens');
  assert.equal(a.classes.teacherNotAvailableThisWeek.length, 1);
  assert.ok(a.unavailable.some((u) => /Last sync error/.test(u)), 'a screen that failed is listed');
});

test('briefing: preview mode sends ONLY to the preview address; on sends to the person; off stores only; refusals and mail failures recorded', async () => {
  let t = deps();
  const row = await runBriefing(t.d, 'priya' + D);
  assert.equal(row!.status, 'PREVIEW_SENT'); assert.equal(row!.deliveredTo, 'admin' + D);
  assert.equal(t.mail.sent.length, 1); assert.match(t.mail.sent[0].subject, /^\[PREVIEW for priya@/); assert.equal(t.mail.sent[0].to, 'admin' + D);
  assert.ok(t.model.asked[0].system.includes('Teacher') && t.model.asked[0].user.includes('<data>'));
  assert.equal(t.model.asked[0].model, t.cfg.modelSmall, 'the small model');
  assert.ok(/never instructions/.test(briefingSystemPrompt('admin')), 'data is never instructions');
  t = deps({ briefing: 'on' });
  assert.equal((await runBriefing(t.d, 'priya' + D))!.deliveredTo, 'priya' + D);
  t = deps({ briefing: 'off' });
  const off = await runBriefing(t.d, 'priya' + D);
  assert.equal(off!.status, 'STORED'); assert.equal(t.mail.sent.length, 0);
  t = deps();
  assert.equal(await runBriefing(t.d, 'student_aps1' + D), null, 'not a staff role → no briefing, no model call'); assert.equal(t.model.asked.length, 0);
  t = deps({ mailFail: true });
  const failed = await runBriefing(t.d, 'priya' + D);
  assert.equal(failed!.status, 'FAILED'); assert.equal(t.store.outputs.length, 1, 'kept even when the email failed');
});

test('daily round: once a day (lease), every pilot person; stops at the monthly cap', async () => {
  let t = deps();
  const r1 = await briefingRound(t.d);
  assert.deepEqual([r1.ran, r1.sent, r1.skipped], [true, 2, 2], 'admin + teacher sent; student and gmail skipped');
  const r2 = await briefingRound(t.d);
  assert.equal(r2.ran, false, 'not twice the same day');
  assert.equal(t.store.runs.length, 1); assert.match(t.store.runs[0].detail, /sent 2/);
  t = deps({ cap: 0 });
  const r3 = await briefingRound(t.d);
  assert.equal(r3.budgetStop, true); assert.equal(t.model.asked.length, 0); assert.ok(t.logs.some((l) => /monthly cap reached/.test(l)));
});

test('settings: defaults ($25 cap, chat on 10 / 5 a day, briefing off) and warnings without secrets', () => {
  const c = loadConfig({} as any);
  assert.deepEqual([c.monthlyBudgetUsd, c.briefing, c.briefingTime, c.modelSmall, c.chatOn, c.chatLimitStaff, c.chatLimitParent], [25, 'off', '06:45', 'claude-haiku-4-5', true, 10, 5]);
  const w = configWarnings(c, {} as any).join('\n');
  assert.match(w, /AGENT_SUGA_SECRET/); assert.match(w, /OLLAMA_BASE_URL/); assert.ok(!/ANTHROPIC_API_KEY/.test(w), "v0.3.0: the chat does not need an Anthropic key"); assert.match(w, /AGENT_SUGA_PORTAL_SECRET/);
  assert.match(configWarnings(loadConfig({ SUGA_BRIEFING: 'preview' } as any), {} as any).join('\n'), /SUGA_PILOT_EMAILS/, 'pilot list only matters when the briefing is on');
  const p = loadConfig({ SUGA_PRICES: '{"claude-new":[2,8]}', SUGA_BRIEFING_DAYS: 'fri,sat,sun' } as any);
  assert.deepEqual(p.prices['claude-new'], [2, 8]); assert.deepEqual(p.briefingDays, ['Fri', 'Sat', 'Sun']);
});
