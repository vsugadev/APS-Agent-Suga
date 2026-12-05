/** Agent Suga v0.3.0 — local RAG chat: settings, language, classifier, crawler, sync, priority updates, student safety, no Anthropic. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import crypto from 'crypto';
import { loadConfig } from '../src/config';
import { FixtureDashboard } from '../src/dashboard';
import { MemoryStore } from '../src/store';
import { FakeLlm } from '../src/rag/llm';
import { SettingsFile, normalizeSettings, DEFAULT_SETTINGS, type SourceConfig } from '../src/rag/settings';
import { KnowledgeStore, chunkText } from '../src/rag/kstore';
import { Indexer } from '../src/rag/indexer';
import { PriorityUpdates } from '../src/rag/priority';
import { KnowledgeSync } from '../src/rag/sync';
import { crawlSite, extractPage, type HttpGet } from '../src/rag/crawler';
import { classifyByRules, classify } from '../src/rag/classify';
import { assist, type AssistDeps } from '../src/assist';
import { handleChat, signChat, Nonces } from '../src/chatApi';
import { KNOWLEDGE_DIR } from '../src/knowledge';

const D = '@avvaiyarpadasalai.org';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suga-kb-'));

function setup(reply: (sys: string, prompt: string) => string = () => 'Enrollment starts June 15, 2027.', over: Record<string, string> = {}, dir: string | null = null) {
  const cfg = loadConfig({ SUGA_CHAT_LIMIT_STAFF: '10', SUGA_CHAT_LIMIT_PARENT: '5', AGENT_SUGA_SECRET: 'd1'.repeat(32), AGENT_SUGA_PORTAL_SECRET: 'p1'.repeat(32), KNOWLEDGE_BASE_PATH: dir || '/nonexistent', ASK_SUGA_GOOGLE_REVIEW_ENABLED: 'false', ...over } as any);
  const settingsFile = new SettingsFile(dir ? path.join(dir, 'metadata', 'agent-settings.json') : null);
  const settings = () => settingsFile.get();
  const llm = new FakeLlm((r) => reply(r.system, r.prompt));
  const knowledge = new KnowledgeStore(dir), indexer = new Indexer(knowledge, llm, settings);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['super' + D]: 'superadmin', ['priya' + D]: 'teacher' }, {});
  const store = new MemoryStore(), logs: string[] = [];
  const now = () => new Date('2026-12-04T15:00:00Z');
  const d: AssistDeps = { cfg, dash, store, llm, settings, knowledge, updates: new PriorityUpdates(indexer, dir, now), now, log: (m) => logs.push(m) };
  return { d, llm, knowledge, indexer, dash, store, settingsFile, logs };
}
const doc = (id: string, title: string, url = 'https://avvaiyarpadasalai.org/' + id, sourceId = 'aps-site') => ({ id, sourceId, kind: 'website' as const, url, title, hash: id, audience: 'all' as const, updatedAt: '2026-11-01T00:00:00Z' });

/** No test may reach Anthropic: every fetch to api.anthropic.com is counted (and refused). */
let anthropicCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => { if (String(url).includes('anthropic.com')) { anthropicCalls++; throw new Error('blocked in tests'); } return realFetch(url, init); }) as any;

test('agent name and texts: default "Ask Suga", configurable, {name} filled in; unsafe sources dropped', async () => {
  assert.equal(DEFAULT_SETTINGS.agentName, 'Ask Suga');
  const dir = tmp();
  const f = new SettingsFile(path.join(dir, 'metadata', 'agent-settings.json'));
  assert.equal(f.get().agentName, 'Ask Suga');
  f.save({ agentName: 'Ask Avvai', sources: [{ id: 'x', type: 'website', url: 'http://insecure.example/' }, { id: 'y', type: 'website', url: 'https://amchats.org/' }, { id: 'z', type: 'local', url: '../../etc/passwd' }] });
  const again = new SettingsFile(path.join(dir, 'metadata', 'agent-settings.json')).get();
  assert.equal(again.agentName, 'Ask Avvai');
  assert.deepEqual(again.sources.map((s) => s.id), ['y'], 'http and path-escaping sources refused');
  const t = setup(undefined, {}, dir);
  const h = await assist(t.d, { source: 'portal', email: 'p@gmail.com', hello: true });
  assert.equal(h.status, 'HELLO'); assert.equal(h.agentName, 'Ask Avvai');
  assert.deepEqual(t.llm.warmed, ['gemma3:4b', 'bge-m3'], 'opening the chat wakes the local model'); assert.match(h.answer, /Welcome to Ask Avvai/); assert.ok(!/Ask Suga/.test(h.answer));
  assert.deepEqual(h.choices!.map((c) => c.label), ['English', 'தமிழ்']);
  assert.equal(normalizeSettings({ llm: { topK: 999, temperature: -1 } }).llm.topK, 8, 'out-of-range values fall back to defaults');
});

test('language: asked first; the chosen language wins over the question\'s language (both ways)', async () => {
  const t = setup((sys) => (/ONLY in Tamil/.test(sys) ? 'சேர்க்கை ஜூன் 15, 2027 முதல்.' : 'Enrollment starts June 15, 2027.'));
  t.indexer.store.put(doc('enroll', 'Enrollment'), [{ id: 'enroll#0', docId: 'enroll', heading: 'Enrollment', text: 'AY27-28 enrollment starts June 15, 2027. Enrollment fee details.' }]);
  await t.indexer.embedPending();
  assert.equal((await assist(t.d, { source: 'portal', email: 'p@gmail.com', question: 'When does enrollment start?' })).status, 'CHOOSE_LANGUAGE');
  const set = await assist(t.d, { source: 'portal', email: 'p@gmail.com', question: 'தமிழ்' });
  assert.equal(set.status, 'LANGUAGE_SET'); assert.equal(set.language, 'ta');
  // Tamil chosen, English question → Tamil answer
  const ta = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'ta', question: 'When does AY27-28 enrollment start?' });
  assert.equal(ta.status, 'ANSWERED', JSON.stringify(ta)); assert.match(ta.answer, /சேர்க்கை/); assert.match(ta.answer, /ஆதாரம்: Avvaiyar Padasalai/);
  assert.match(t.llm.prompts.at(-1)!.system, /Respond ONLY in Tamil/);
  // English chosen, Tamil question → English answer
  const en = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'AY27-28 enrollment எப்போது தொடங்குகிறது?' });
  assert.match(t.llm.prompts.at(-1)!.system, /Respond ONLY in English/); assert.match(en.answer, /June 15, 2027/);
  // the choice made earlier in the conversation is remembered from the history
  const h = await assist(t.d, { source: 'portal', email: 'p@gmail.com', question: 'enrollment start?', history: [{ role: 'user', text: 'English' }, { role: 'assistant', text: 'ok' }] });
  assert.equal(h.language, 'en');
});

test('classifier: public vs student vs admin update (English and Tamil); unclear + model down → student (safe side)', async () => {
  const P = { source: 'portal' as const };
  for (const q of ['When does AY27-28 enrollment start?', 'What is the APS enrollment fee?', 'How do I register?', 'What is the APS Parent Portal?', 'What classes does APS offer?'])
    assert.equal(classifyByRules(q, P), 'PUBLIC_KNOWLEDGE', q);
  for (const q of ["What is my kid Raja's current grade?", "What are Raja's grades?", "What is Raja's attendance?", 'How is Raja doing in Google Classroom?', 'What classes does my child have?', "What is my kid's attendance?", 'raja_aps1234@avvaiyarpadasalai.org', 'raja@avvaiyarpadasalai.org', 'APS12345', 'என் மகளின் வருகை என்ன?'])
    assert.equal(classifyByRules(q, P), 'STUDENT_SPECIFIC', q);
  assert.equal(classifyByRules('--Update--Prompt-Ask-Sugadev: APS is now accepting AY27-28 Enrollment from Jun-15,2027.', P), 'ADMIN_UPDATE');
  assert.equal(classifyByRules('What grade is Raja in?', P), 'MAYBE_STUDENT');
  const llm = new FakeLlm(() => 'STUDENT');
  assert.equal(await classify('What grade is Raja in?', P, llm, 'm'), 'STUDENT_SPECIFIC');
  llm.down = true;
  assert.equal(await classify('What grade is Raja in?', P, llm, 'm'), 'STUDENT_SPECIFIC', 'model down → safe side');
  assert.equal(await classify('What is APS?', P, llm, 'm'), 'PUBLIC_KNOWLEDGE', 'rules alone, no model needed');
});

test('student questions: no data, no model answer — only "verify the student first"; a name alone never unlocks anything', async () => {
  const t = setup(() => 'Raja is in Nilai 5');
  for (const q of ["What is my kid Raja's current grade?", "What is Raja's attendance?", 'raja@avvaiyarpadasalai.org']) {
    const r = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: q });
    assert.equal(r.status, 'VERIFY_STUDENT', q); assert.match(r.answer, /verify the student first/); assert.ok(!/Nilai 5/.test(r.answer));
  }
  const ta = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'ta', question: "What is Raja's attendance?" });
  assert.match(ta.answer, /சரிபார்க்க/);
  assert.equal(t.dash.calls.length, 0, 'no student data read'); assert.equal(t.llm.prompts.length, 0, 'no model answer');
  assert.equal((await assist(t.d, { source: 'dashboard', email: 'priya' + D, language: 'en', question: "What is Raja's attendance?" })).status, 'VERIFY_STUDENT');
  assert.ok(t.store.chats.every((c) => c.question === '' && c.answer === ''), 'no question / answer text stored');
});

test('admin priority update: Admin / Super Admin only; indexed at once; wins over older website text; audited', async () => {
  const dir = tmp();
  const t = setup((_s, prompt) => (/PRIORITY UPDATE/.test(prompt) ? 'APS is accepting AY27-28 enrollment starting June 15, 2027.' : 'Enrollment starts in August.'), {}, dir);
  t.indexer.store.put(doc('old', 'Enrollment'), [{ id: 'old#0', docId: 'old', heading: 'Enrollment', text: 'AY27-28 enrollment starts in August 2027.' }]);
  await t.indexer.embedPending();
  const cmd = '--Update--Prompt-Ask-Sugadev: APS is now accepting AY27-28 Enrollment from Jun-15,2027.';
  for (const who of [{ source: 'dashboard' as const, email: 'priya' + D }, { source: 'portal' as const, email: 'admin' + D }]) {
    const r = await assist(t.d, { ...who, language: 'en', question: cmd });
    assert.equal(r.status, 'REFUSED', JSON.stringify(who)); assert.match(r.answer, /Only APS administrators/);
  }
  assert.equal(t.d.updates.list().length, 0);
  const ok = await assist(t.d, { source: 'dashboard', email: 'admin' + D, language: 'en', question: cmd });
  assert.equal(ok.status, 'UPDATE_SAVED');
  assert.equal(t.d.updates.list().length, 1);
  const a = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'When does AY27-28 enrollment start?' });
  assert.match(a.answer, /June 15, 2027/); assert.match(a.answer, /Source: APS announcement/);
  const prompt = t.llm.prompts.at(-1)!.prompt; assert.ok(prompt.indexOf('PRIORITY UPDATE') < prompt.indexOf('August'), 'priority update first');
  const audit = JSON.parse(fs.readFileSync(path.join(dir, 'metadata/admin-updates.json'), 'utf8'));
  assert.deepEqual(audit.map((x: any) => x.status), ['REFUSED', 'REFUSED', 'SAVED']); assert.equal(audit[2].by, 'admin' + D);
  // survives a restart (saved to disk)
  assert.equal(new KnowledgeStore(dir).docsOf('priority').length, 1);
});

test('local model down → the configured fallback (never another provider); embeddings down → keyword search still answers; nothing found → "no information"', async () => {
  const t = setup(() => 'The fee is $250 per student.');
  t.indexer.store.put(doc('fee', 'Fees'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250 per student.' }]);
  t.llm.embedDown = true;
  const kw = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the APS enrollment fee?' });
  assert.equal(kw.status, 'ANSWERED', JSON.stringify(kw)); assert.match(kw.answer, /\$250/);
  t.llm.down = true;
  const down = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the APS enrollment fee?' });
  assert.equal(down.status, 'UNAVAILABLE'); assert.match(down.answer, /Ask Suga cannot answer right now/);
  t.llm.down = false;
  const none = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'Who won the cricket world cup?' });
  assert.equal(none.status, 'NO_INFO'); assert.match(none.answer, /couldn't find/);
  const ni = setup(() => 'NO_INFO'); ni.indexer.store.put(doc('fee', 'Fees'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250.' }]); await ni.indexer.embedPending();
  assert.equal((await assist(ni.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the APS enrollment fee?' })).status, 'NO_INFO', 'model says NO_INFO → no-information message');
});

test('daily limit counts answered public questions only (hello, language and verification prompts are free)', async () => {
  const t = setup(() => 'ok', { SUGA_CHAT_LIMIT_PARENT: '1' });
  t.indexer.store.put(doc('fee', 'Fees'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250.' }]); await t.indexer.embedPending();
  await assist(t.d, { source: 'portal', email: 'p@gmail.com', hello: true });
  await assist(t.d, { source: 'portal', email: 'p@gmail.com', question: 'English' });
  assert.equal((await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the enrollment fee?' })).status, 'ANSWERED');
  assert.equal((await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the enrollment fee?' })).status, 'LIMIT');
});

// ---------- crawler + sync against a small local website ----------
function site() {
  const pages: Record<string, { status?: number; body: string; etag?: string }> = {
    '/robots.txt': { body: 'User-agent: *\nDisallow: /private\n' },
    '/': { etag: '"h1"', body: '<html><head><title>Avvaiyar Padasalai</title><script>var x=1</script></head><body><nav><a href="/menu">Menu text</a></nav><main><h1>Welcome</h1><p>APS teaches Tamil to children.</p><a href="/enroll">Enroll</a> <a href="/private/x">p</a> <a href="https://other.example/">x</a> <a href="/wp-admin/">a</a> <a href="/old">old</a></main><footer>Footer text</footer></body></html>' },
    '/enroll': { etag: '"e1"', body: '<html><head><title>Enrollment</title></head><body><main><h2>AY27-28</h2><ul><li>Enrollment opens June 15, 2027</li></ul><table><tr><th>Item</th><th>Fee</th></tr><tr><td>Tuition</td><td>$250</td></tr></table></main></body></html>' },
    '/old': { body: '<html><head><title>Old page</title></head><body><main><p>Old news about the 2025 picnic.</p></main></body></html>' },
    '/menu': { body: '<html><head><title>Menu</title></head><body><main><p>Menu page.</p></main></body></html>' },
  };
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url || ''); const p = pages[req.url || ''];
    if (!p || p.status === 404) { res.statusCode = 404; return res.end('nf'); }
    if (p.status) { res.statusCode = p.status; return res.end('err'); }
    if (p.etag && req.headers['if-none-match'] === p.etag) { res.statusCode = 304; return res.end(); }
    res.setHeader('Content-Type', req.url === '/robots.txt' ? 'text/plain' : 'text/html; charset=utf-8'); if (p.etag) res.setHeader('ETag', p.etag);
    res.end(p.body);
  });
  return new Promise<{ base: string; pages: typeof pages; hits: string[]; close: () => void }>((ok) => server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as any).port; ok({ base: 'http://127.0.0.1:' + port, pages, hits, close: () => server.close() });
  }));
}
/** The crawler only accepts https sources; the test site is plain http on localhost, so map https://aps.test → it. */
const viaLocal = (base: string): HttpGet => async (url, headers) => {
  const r = await fetch(url.replace('https://aps.test', base), { headers, redirect: 'follow' });
  return { status: r.status, url, headers: r.headers, text: () => r.text() }; // report the https://aps.test address the crawler asked for
};

test('page text: headings, lists and table rows kept; scripts, navigation and footers removed', () => {
  const p = extractPage('<html><head><title>T</title><style>.a{}</style></head><body><header>Top</header><nav>Nav</nav><main><h2>Fees</h2><p>Para</p><ul><li>One</li></ul><table><tr><td>A</td><td>B</td></tr></table></main><footer>Foot</footer><script>evil()</script></body></html>', 'https://aps.test/');
  assert.match(p.text, /## Fees/); assert.match(p.text, /- One/); assert.match(p.text, /A \| B/);
  assert.ok(!/Nav|Foot|Top|evil|\.a\{/.test(p.text));
  assert.ok(chunkText('## A\n' + 'x'.repeat(2500), 1000, 100).length >= 3);
});

test('crawler + 6-hour sync: first crawl, ETag unchanged, changed page, removed page, failed start keeps the old copy', async () => {
  const s = await site();
  try {
    const dir = tmp();
    const t = setup(() => 'Enrollment opens June 15, 2027.', {}, dir);
    const src: SourceConfig = { ...DEFAULT_SETTINGS.sources[0], id: 'aps-site', url: 'https://aps.test/', maxDepth: 2, maxPages: 50 };
    let clock = new Date('2026-12-04T00:00:00Z');
    const sync = new KnowledgeSync(t.indexer, () => ({ ...t.settingsFile.get(), sources: [src] }), { dir, guidesDir: KNOWLEDGE_DIR, get: viaLocal(s.base), now: () => clock, log: () => {}, delayMs: 0 });
    // 1) first crawl
    let st = await sync.syncSource(src);
    assert.equal(st.status, 'ok'); assert.equal(st.added, 4, JSON.stringify(st)); // /, /enroll, /old, /menu
    const urls = t.knowledge.docsOf('aps-site').map((d) => d.url.replace('https://aps.test', '')).sort();
    assert.deepEqual(urls, ['/', '/enroll', '/menu', '/old']);
    assert.ok(!s.hits.some((h) => h.startsWith('/private') || h.startsWith('/wp-admin')), 'robots.txt and excluded paths honoured');
    const enroll = t.knowledge.docsOf('aps-site').find((d) => d.url.endsWith('/enroll'))!;
    assert.match(t.knowledge.chunks.get(enroll.id)![0].text, /Tuition \| \$250/);
    // a public question is answered from the crawled page
    const a = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'When does AY27-28 enrollment open?' });
    assert.equal(a.status, 'ANSWERED', JSON.stringify(a)); assert.match(t.llm.prompts.at(-1)!.prompt, /June 15, 2027/);
    // 2) not due before 6 hours, due after
    clock = new Date(clock.getTime() + 5 * 3_600_000); assert.equal(sync.due().length, 0);
    clock = new Date(clock.getTime() + 61 * 60_000); assert.equal(sync.due().length, 1);
    // 3) unchanged (ETag 304), changed page, removed page
    s.pages['/enroll'] = { etag: '"e2"', body: '<html><head><title>Enrollment</title></head><body><main><p>Enrollment opens June 20, 2027</p></main></body></html>' };
    s.pages['/old'] = { status: 404, body: '' };
    s.hits.length = 0;
    st = await sync.syncSource(src);
    assert.equal(st.changed, 1, JSON.stringify(st)); assert.equal(st.removed, 1); assert.equal(st.added, 0);
    assert.ok(t.knowledge.docsOf('aps-site').every((d) => !d.url.endsWith('/old')));
    // 4) start page down → failed, previous knowledge kept
    s.pages['/'] = { status: 500, body: '' };
    const before = t.knowledge.docsOf('aps-site').length;
    st = await sync.syncSource(src);
    assert.equal(st.status, 'failed'); assert.equal(t.knowledge.docsOf('aps-site').length, before, 'last good copy kept');
    // status is saved for the crawl monitor, and the knowledge survives a restart
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'metadata/sync-status.json'), 'utf8'));
    assert.equal(saved[0].status, 'failed'); assert.ok(saved[0].lastSync && saved[0].nextSync);
    assert.equal(new KnowledgeStore(dir).docsOf('aps-site').length, before);
  } finally { s.close(); }
});

test('bundled guides: parents get the parent guide, staff the Dashboard guide', async () => {
  const t = setup(() => 'See the guide.');
  const sync = new KnowledgeSync(t.indexer, () => t.settingsFile.get(), { dir: null, guidesDir: KNOWLEDGE_DIR, log: () => {} });
  for (const s of t.settingsFile.get().sources.filter((x) => x.type === 'local')) assert.equal((await sync.syncSource(s)).status, 'ok');
  const parent = t.knowledge.search('How do I pay the registration fee?', null, 'x', { topK: 5, threshold: 0.4, audience: 'parent' });
  assert.ok(parent.length && parent.every((h) => h.doc.audience !== 'staff'));
  const staff = t.knowledge.search('How do I assign a Temp Teacher?', null, 'x', { topK: 5, threshold: 0.4, audience: 'staff' });
  assert.ok(staff.length && staff.every((h) => h.doc.audience !== 'parent'));
});

test('signed chat endpoint: hello / language pass through; config endpoint is public and has no secrets; no Anthropic call in any test', async () => {
  const t = setup(() => 'ok');
  const body = (p: Record<string, unknown>, secret: string) => { const text = JSON.stringify({ v: 1, ...p }), nonce = crypto.randomUUID(), ts = String(Date.now()); return { chat: 1, p: text, ts, nonce, sig: signChat(secret, ts, nonce, text) }; };
  const h = await handleChat(t.d, new Nonces(), body({ source: 'portal', email: 'p@gmail.com', hello: true }, 'p1'.repeat(32)));
  assert.equal((h.body.result as any).status, 'HELLO');
  assert.equal((await handleChat(t.d, new Nonces(), body({ source: 'portal', email: 'p@gmail.com', hello: true }, 'd1'.repeat(32)))).body.code, 'BAD_SIGNATURE');
  assert.equal(anthropicCalls, 0, 'Anthropic API calls = 0');
});

test('Google review invitation: parents get it with answers, in the chosen language; staff do not; can be turned off', async () => {
  const t = setup(() => 'The fee is $250.');
  t.indexer.store.put(doc('fee', 'Fees'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250.' }]); await t.indexer.embedPending();
  const en = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the enrollment fee?' });
  assert.deepEqual(en.review, { url: 'https://g.page/r/CUwNOLbnb2InEAE/review', text: 'Avvaiyar Padasalai America would love your feedback. Post a review to our profile.', button: 'Write a Google review', afterAnswers: 2 });
  const ta = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'ta', question: 'What is the enrollment fee?' });
  assert.match(ta.review!.text, /அவ்வையார் பாடசாலை/);
  assert.equal((await assist(t.d, { source: 'dashboard', email: 'priya' + D, language: 'en', question: 'What is the enrollment fee?' })).review, undefined, 'staff are not asked for reviews');
  assert.equal((await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: "What is my kid's attendance?" })).review, undefined, 'not on a verification prompt');
  t.settingsFile.save({ review: { enabled: false } });
  assert.equal((await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the enrollment fee?' })).review, undefined);
  assert.equal(normalizeSettings({ review: { url: 'javascript:alert(1)' } }).review.url, 'https://g.page/r/CUwNOLbnb2InEAE/review', 'only https links');
});

test('v0.3.1 source order: the APS websites first; the Dashboard / Portal guides only when the websites have nothing', async () => {
  const t = setup((_s, prompt) => (/Website fee page/.test(prompt) ? 'Website: the fee is $250.' : 'Guide: open My Household to pay.'));
  t.indexer.store.put(doc('fee', 'Website fee page'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250 per student.' }]);
  t.indexer.store.put({ id: 'parent-guide:parent-help.md', sourceId: 'parent-guide', kind: 'local', url: 'parent-help.md', title: 'APS Parent Portal guide', hash: 'g', audience: 'parent', updatedAt: '2026-11-01T00:00:00Z' },
    [{ id: 'g#0', docId: 'parent-guide:parent-help.md', heading: 'Payment', text: 'To pay the enrollment fee, open My Household and choose Pay. Enrollment fee payment in the portal.' },
     { id: 'g#1', docId: 'parent-guide:parent-help.md', heading: 'Reset password', text: 'To reset your Parent Portal password use Forgot password on the sign-in page.' }]);
  await t.indexer.embedPending();
  const a = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the enrollment fee?' });
  assert.match(a.answer, /Website: the fee is \$250/); const p1 = t.llm.prompts.at(-1)!.prompt;
  assert.ok(/Website fee page/.test(p1) && !/APS Parent Portal guide/.test(p1), 'the guide is not used when the website answers');
  const b = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'How do I reset my Parent Portal password?' });
  assert.match(b.answer, /Guide:/); assert.match(t.llm.prompts.at(-1)!.prompt, /Reset password/, 'nothing on the websites → the guide');
});

test('v0.3.1 crawler: www. and the bare domain are one site (redirects followed, absolute www links kept)', async () => {
  const { siteKey } = await import('../src/rag/crawler');
  assert.equal(siteKey('https://www.amchats.org/x'), siteKey('https://amchats.org/'));
  assert.notEqual(siteKey('https://other.org/'), siteKey('https://amchats.org/'));
  const pages: Record<string, string> = {
    'https://www.site.test/': '<html><head><title>Home</title></head><body><main><p>Welcome to the school.</p><a href="https://site.test/about">About</a> <a href="https://www.site.test/fees">Fees</a> <a href="https://evil.test/">x</a></main></body></html>',
    'https://www.site.test/about': '<html><head><title>About</title></head><body><main><p>About the school.</p></main></body></html>',
    'https://www.site.test/fees': '<html><head><title>Fees</title></head><body><main><p>Fees are $250.</p></main></body></html>',
  };
  const get: HttpGet = async (url) => {
    const real = url.replace('https://site.test', 'https://www.site.test'); // the bare domain redirects to www.
    const body = pages[real];
    return { status: body ? 200 : 404, url: real, headers: { get: (n: string) => (n === 'content-type' ? 'text/html' : null) }, text: async () => body || '' };
  };
  const src: SourceConfig = { ...DEFAULT_SETTINGS.sources[0], url: 'https://site.test/', maxDepth: 2, maxPages: 20 };
  const r = await crawlSite(src, new Map(), get, { delayMs: 0 });
  assert.equal(r.ok, true, r.error);
  const ok = r.pages.filter((p) => p.state === 'added').map((p) => p.title).sort();
  assert.deepEqual(ok, ['About', 'Fees', 'Home'], JSON.stringify(r.pages.map((p) => [p.url, p.state, p.error])));
  assert.ok(!r.pages.some((p) => p.url.includes('evil.test')));
  assert.equal(DEFAULT_SETTINGS.sources[0].url, 'https://www.avvaiyarpadasalai.org/'); assert.equal(DEFAULT_SETTINGS.sources[1].url, 'https://www.amchats.org/');
});

test('v0.3.2 settings: config/agent-settings.json from the repository wins; the old disk file only without it; bad JSON → defaults + a warning', () => {
  const dir = tmp(), repo = path.join(dir, 'repo.json'), disk = path.join(dir, 'disk.json');
  fs.writeFileSync(disk, JSON.stringify({ agentName: 'Ask Disk' }));
  let f = new SettingsFile(disk, repo);
  assert.equal(f.get().agentName, 'Ask Disk'); assert.equal(f.source, 'disk');
  fs.writeFileSync(repo, JSON.stringify({ agentName: 'Ask APS' }));
  f = new SettingsFile(disk, repo);
  assert.equal(f.get().agentName, 'Ask APS'); assert.equal(f.source, 'repository');
  fs.writeFileSync(repo, '{ not json');
  f = new SettingsFile(disk, repo);
  assert.equal(f.get().agentName, 'Ask Suga'); assert.equal(f.source, 'defaults'); assert.match(f.problem, /not valid JSON/);
  // the file shipped in the repository is valid and complete
  const shipped = new SettingsFile(null, path.join(__dirname, '..', '..', 'config', 'agent-settings.json'));
  assert.equal(shipped.source, 'repository'); assert.equal(shipped.problem, '');
  assert.deepEqual(shipped.get(), normalizeSettings({}), 'the shipped file holds today\'s values');
});

test('v0.3.2 Portal staff: admins and support may ask (public knowledge); only parents get the Google review invitation', async () => {
  const t = setup(() => 'The fee is $250.');
  t.indexer.store.put(doc('fee', 'Fees'), [{ id: 'fee#0', docId: 'fee', heading: 'Fees', text: 'The APS enrollment fee is $250.' }]); await t.indexer.embedPending();
  const admin = await assist(t.d, { source: 'portal', email: 'info@avvaiyarpadasalai.org', portalRole: 'PORTAL_ADMIN', language: 'en', question: 'What is the enrollment fee?' });
  assert.equal(admin.status, 'ANSWERED'); assert.equal(admin.review, undefined, 'no review invitation for Portal staff');
  const parent = await assist(t.d, { source: 'portal', email: 'p@gmail.com', portalRole: 'PARENT', language: 'en', question: 'What is the enrollment fee?' });
  assert.ok(parent.review, 'parents still get it');
});

test('v0.3.3 students in the Dashboard: public answers (no staff guide), "your own details are on your Dashboard", no review invitation', async () => {
  const t = setup(() => 'Classes are on Friday evenings.');
  t.indexer.store.put(doc('times', 'Class times'), [{ id: 't#0', docId: 'times', heading: 'Class times', text: 'APS classes are held on Friday evenings Eastern Time.' }]);
  t.indexer.store.put({ id: 'staff-guide:staff-help.md', sourceId: 'staff-guide', kind: 'local', url: 'staff-help.md', title: 'APS Dashboard Help Guide', hash: 's', audience: 'staff', updatedAt: '2026-11-01T00:00:00Z' },
    [{ id: 's#0', docId: 'staff-guide:staff-help.md', heading: 'Temp Teacher', text: 'To assign a Temp Teacher open Classes and choose Temp Teacher.' }]);
  await t.indexer.embedPending();
  const a = await assist(t.d, { source: 'dashboard', dashRole: 'student', email: 'meena_aps5555' + D, language: 'en', question: 'When are the classes?' });
  assert.equal(a.status, 'ANSWERED'); assert.equal(a.review, undefined);
  const g = await assist(t.d, { source: 'dashboard', dashRole: 'student', email: 'meena_aps5555' + D, language: 'en', question: 'How do I assign a Temp Teacher?' });
  assert.notEqual(g.status, 'ANSWERED', 'the staff guide is not used for students');
  const own = await assist(t.d, { source: 'dashboard', dashRole: 'student', email: 'meena_aps5555' + D, language: 'en', question: "What is my kid's attendance?" });
  assert.equal(own.status, 'VERIFY_STUDENT'); assert.match(own.answer, /your Dashboard screens/);
});
