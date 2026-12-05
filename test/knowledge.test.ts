/**
 * Agent Suga v0.4.0 — website crawling, indexing and retrieval against a fixture site that looks like avvaiyarpadasalai.org:
 * sitemap index + robots "Sitemap:" line, a page only in the sitemap, "/" vs "/index.html", a canonical duplicate, a robots-blocked
 * page, a broken link, a page that fails once (retry), a JavaScript-only page, an old school-year page, site-wide repeated lines.
 * No real website is contacted; no Anthropic call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { loadConfig } from '../src/config';
import { FixtureDashboard } from '../src/dashboard';
import { MemoryStore } from '../src/store';
import { FakeLlm } from '../src/rag/llm';
import { SettingsFile, DEFAULT_SETTINGS, normalizeSettings, type SourceConfig } from '../src/rag/settings';
import { KnowledgeStore } from '../src/rag/kstore';
import { Indexer } from '../src/rag/indexer';
import { PriorityUpdates } from '../src/rag/priority';
import { KnowledgeSync, boilerplateLines } from '../src/rag/sync';
import { type HttpGet } from '../src/rag/crawler';
import { normalizeUrl, extractPage, parseRobots, robotsAllows, parseSitemap } from '../src/rag/extract';
import { chunkSections } from '../src/rag/chunker';
import { tokens, expandQuery, academicYears } from '../src/rag/text';
import { classifyByRules } from '../src/rag/classify';
import { checkKnowledge, runAdminCommand } from '../src/rag/admin';
import { assist, cleanAnswer, type AssistDeps } from '../src/assist';
import { KNOWLEDGE_DIR } from '../src/knowledge';

const D = '@avvaiyarpadasalai.org';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'suga-kb4-'));
let anthropicCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => { if (String(url).includes('anthropic.com')) { anthropicCalls++; throw new Error('blocked in tests'); } return realFetch(url, init); }) as any;

// ---------------------------------------------------------------- the fixture site
const NAV = '<nav><a href="/">Home</a> <a href="/ay.html">Academic Year</a> <a href="/mission.html">Mission</a> <a href="/volunteer.html">Volunteer</a> <a href="/index.html">Home again</a></nav>';
const FOOT = '<div class="site-bottom"><p>Avvaiyar Padasalai is a program of the American Charitable Tamil Society.</p><p>Copyright 2026 Avvaiyar Padasalai. All rights reserved.</p></div><footer><p>Footer links</p></footer>';
const COOKIE = '<div id="cookie-banner">We use cookies. Accept all cookies?</div>';
const page = (title: string, main: string, head = '') => '<!doctype html><html lang="en"><head><title>' + title + '</title>' + head + '</head><body>' + COOKIE + '<header><a href="/">APS logo</a></header>' + NAV + '<div class="wrap"><div class="content">' + main + '</div></div>' + FOOT + '<script>track()</script></body></html>';
const HOME = page('Avvaiyar Padasalai - Home', '<div class="hero"><span class="big">Vanakkam! Welcome to Avvaiyar Padasalai</span></div><div>Avvaiyar Padasalai teaches Tamil language to children across the United States through live online classes.</div><div class="news"><h3>Pannisai Opening Ceremony</h3><div>The opening ceremony for the 2026-27 school year is on November 15, 2026. Classes begin on November 16, 2026.</div></div><p><a href="/private/board.html">Board area</a> <a href="/broken.html">Old flyer</a> <a href="/flaky.html">News</a> <a href="/app.html">Student app</a> <a href="/welcome.html">Welcome</a> <a href="/brochure.pdf">Brochure</a> <a href="https://elsewhere.example/">Partner</a></p>');
const AY = page('APS - School Year 2026-2027', `
  <h1>School Year 2026–2027</h1>
  <div class="year-select"><a href="/ay2021.html">2021-22</a> <a href="/ay2022.html">2022-23</a> <a href="/ay2023.html">2023-24</a></div>
  <div class="facts"><div class="fact"><span class="label">Annual fee:</span> <span class="value">$150.00 per student</span></div>
  <div class="fact">Classes are 1.5 hours per week, from Pre-K to Grade 8.</div></div>
  <h2>Class Schedule</h2>
  <table><tr><th>Day</th><th>Time (ET)</th><th>Time (IST)</th></tr>
    <tr><td>Friday</td><td>6:30 PM - 8:00 PM</td><td>Saturday 5:00 AM - 6:30 AM</td></tr>
    <tr><td>Saturday</td><td>12:00 PM - 1:30 PM</td><td>Saturday 10:30 PM - 12:00 AM</td></tr>
    <tr><td>Sunday</td><td>7:30 PM - 9:00 PM</td><td>Monday 6:00 AM - 7:30 AM</td></tr></table>
  <h2>Registration</h2>
  <div>Returning students: renew your enrollment in the <a href="https://parentportal.example.org/">APS Parent Portal</a>.</div>
  <div>New students: fill in the <a href="https://forms.example.com/aps-new">new student registration form</a>.</div>`);
const AY2021 = page('APS - School Year 2021-2022', '<h1>School Year 2021–2022</h1><div>Classes were held on Saturday and Sunday from 9 AM to 2 PM. The annual fee was $100.</div>');
const MISSION = page('Our Mission', '<h1>Our Mission</h1><div>Our mission is to help children speak, read and write Tamil and to love Tamil culture.</div>');
const VOLUNTEER = page('Volunteer', '<h1>Volunteer with APS</h1><div>Parents and college students can volunteer as teachers, teaching assistants or event helpers. Write to the volunteer team to join.</div>');
const HIDDEN = page('Tamil Books', '<h1>Tamil Books</h1><div>APS uses the American Tamil Academy books. Books are shipped to each family before classes begin.</div>');
const FLAKY = page('News', '<h1>News</h1><div>The Pongal celebration is on January 17, 2027.</div>');
const JSAPP = '<!doctype html><html><head><title>Student App</title>' + '<script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script>' + '<script>' + 'var data = "' + 'x'.repeat(9000) + '";</script></head><body><div id="root"></div></body></html>';

function site() {
  const pages: Record<string, { status?: number; body: string; type?: string; etag?: string }> = {
    '/robots.txt': { type: 'text/plain', body: 'User-agent: *\nDisallow: /private\nAllow: /private/public.html\n\nSitemap: https://aps.test/sitemap_index.xml\n' },
    '/sitemap_index.xml': { type: 'application/xml', body: '<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://aps.test/sitemap-pages.xml</loc></sitemap></sitemapindex>' },
    '/sitemap-pages.xml': { type: 'application/xml', body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://aps.test/</loc></url><url><loc>https://aps.test/books.html?utm_source=x</loc><lastmod>2026-10-01</lastmod></url><url><loc>https://aps.test/private/board.html</loc></url></urlset>' },
    '/': { body: HOME, etag: '"home1"' }, '/ay.html': { body: AY }, '/ay2021.html': { body: AY2021 }, '/mission.html': { body: MISSION }, '/volunteer.html': { body: VOLUNTEER },
    '/books.html': { body: HIDDEN }, '/flaky.html': { body: FLAKY }, '/app.html': { body: JSAPP },
    '/welcome.html': { body: HOME.replace('<head>', '<head><link rel="canonical" href="https://aps.test/">') },
    '/private/board.html': { body: page('Board', '<p>secret</p>') },
  };
  const hits: string[] = []; let flaky = 0;
  const server = http.createServer((req, res) => {
    const u = (req.url || '').split('?')[0]; hits.push(req.url || '');
    if (u === '/flaky.html' && flaky++ === 0) { res.statusCode = 503; return res.end('busy'); }
    if (u === '/index.html') { res.statusCode = 200; res.setHeader('Content-Type', 'text/html'); return res.end(HOME); }
    const p = pages[u];
    if (!p) { res.statusCode = 404; return res.end('not found'); }
    if (p.status) { res.statusCode = p.status; return res.end('err'); }
    if (p.etag && req.headers['if-none-match'] === p.etag) { res.statusCode = 304; return res.end(); }
    res.setHeader('Content-Type', p.type || 'text/html; charset=utf-8'); if (p.etag) res.setHeader('ETag', p.etag);
    res.end(p.body);
  });
  return new Promise<{ base: string; pages: typeof pages; hits: string[]; close: () => void }>((ok) => server.listen(0, '127.0.0.1', () => ok({ base: 'http://127.0.0.1:' + (server.address() as any).port, pages, hits, close: () => server.close() })));
}
const viaLocal = (base: string): HttpGet => async (url, headers) => {
  const r = await fetch(url.replace('https://aps.test', base), { headers, redirect: 'follow' });
  return { status: r.status, url, headers: r.headers, text: () => r.text() };
};

function setup(reply: (sys: string, prompt: string) => string, dir: string | null = null) {
  const cfg = loadConfig({ SUGA_CHAT_LIMIT_STAFF: '50', SUGA_CHAT_LIMIT_PARENT: '50', AGENT_SUGA_SECRET: 'd1'.repeat(32), AGENT_SUGA_PORTAL_SECRET: 'p1'.repeat(32), KNOWLEDGE_BASE_PATH: dir || '/nonexistent', ASK_SUGA_GOOGLE_REVIEW_ENABLED: 'false' } as any);
  const settingsFile = new SettingsFile(dir ? path.join(dir, 'metadata', 'agent-settings.json') : null);
  const src: SourceConfig = { ...DEFAULT_SETTINGS.sources[0], id: 'aps-site', name: 'Avvaiyar Padasalai', url: 'https://aps.test/', startUrls: ['https://aps.test/ay.html', 'https://other.example/x'], maxDepth: 3, maxPages: 60 };
  const settings = () => ({ ...settingsFile.get(), sources: [src, ...settingsFile.get().sources.filter((x) => x.type === 'local')] });
  const llm = new FakeLlm((r) => reply(r.system, r.prompt));
  const knowledge = new KnowledgeStore(dir), indexer = new Indexer(knowledge, llm, settings);
  const dash = new FixtureDashboard({ ['admin' + D]: 'admin', ['super' + D]: 'superadmin', ['priya' + D]: 'teacher', ['kid' + D]: 'student' } as any, {});
  const now = () => new Date('2026-12-04T15:00:00Z');
  const d: AssistDeps = { cfg, dash, store: new MemoryStore(), llm, settings, knowledge, updates: new PriorityUpdates(indexer, dir, now), now, log: () => {} };
  return { d, llm, knowledge, indexer, settingsFile, src, cfg, settings };
}

/** Crawls the fixture site once and returns everything (shared by the tests below). */
async function crawled(reply: (sys: string, prompt: string) => string = () => 'OK') {
  const s = await site();
  const dir = tmp();
  const t = setup(reply, dir);
  const sync = new KnowledgeSync(t.indexer, t.settings, { dir, guidesDir: KNOWLEDGE_DIR, get: viaLocal(s.base), now: () => new Date('2026-12-04T10:00:00Z'), log: () => {}, delayMs: 0 });
  t.d.sync = sync;
  const st = await sync.syncSource(t.src);
  for (const g of t.settings().sources.filter((x) => x.type === 'local')) await sync.syncSource(g);
  return { s, dir, t, sync, st };
}

// ---------------------------------------------------------------- units
test('URL normalisation: one address per page (index.html, tracking, trailing slash, http, fragment, port, case)', () => {
  const base = 'https://www.APS.test/a/';
  assert.equal(normalizeUrl('/index.html', base), 'https://www.aps.test/');
  assert.equal(normalizeUrl('https://www.aps.test/ay.html?utm_source=fb&b=2&a=1#top', base), 'https://www.aps.test/ay.html?a=1&b=2');
  assert.equal(normalizeUrl('http://www.aps.test:80/team/', base), 'https://www.aps.test/team');
  assert.equal(normalizeUrl('//www.aps.test//x//y.html', base), 'https://www.aps.test/x/y.html');
  assert.equal(normalizeUrl('mailto:a@b.c', base), null);
  assert.equal(normalizeUrl('javascript:void(0)', base), null);
  assert.equal(normalizeUrl('sub/index.php', base), 'https://www.aps.test/a/sub');
});

test('robots.txt and sitemaps: Allow / Disallow (longest match), Sitemap lines, nested sitemap index', () => {
  const r = parseRobots('User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/public.html\nDisallow: /*.pdf$\nSitemap: https://x.test/sm.xml\n');
  assert.deepEqual(r.sitemaps, ['https://x.test/sm.xml']);
  assert.equal(robotsAllows('/ay.html', r), true); assert.equal(robotsAllows('/private/a', r), false);
  assert.equal(robotsAllows('/private/public.html', r), true); assert.equal(robotsAllows('/f/doc.pdf', r), false); assert.equal(robotsAllows('/f/doc.pdf?x', r), true);
  const idx = parseSitemap('<sitemapindex><sitemap><loc>https://x.test/a.xml</loc></sitemap></sitemapindex>');
  assert.deepEqual(idx, { pages: [], children: ['https://x.test/a.xml'] });
  const set = parseSitemap('<urlset><url><loc>https://x.test/p?a=1&amp;b=2</loc><lastmod>2026-10-01</lastmod></url></urlset>');
  assert.deepEqual(set.pages, [{ url: 'https://x.test/p?a=1&b=2', lastmod: '2026-10-01' }]);
});

test('extraction: div / span text kept; menus, cookie banner, header, footer and scripts removed; table rows with header; registration links keep their address', () => {
  const p = extractPage(AY, 'https://aps.test/ay.html');
  assert.match(p.text, /# School Year 2026–2027/);
  assert.match(p.text, /Annual fee: \$150\.00 per student/, 'text inside div / span (lost by v0.3)');
  assert.match(p.text, /1\.5 hours per week, from Pre-K to Grade 8/);
  assert.match(p.text, /\| Day \| Time \(ET\) \| Time \(IST\) \|\n\| Friday \| 6:30 PM - 8:00 PM \|/);
  assert.match(p.text, /APS Parent Portal \(https:\/\/parentportal\.example\.org\/\)/);
  assert.match(p.text, /registration form \(https:\/\/forms\.example\.com\/aps-new\)/);
  assert.ok(!/cookies|APS logo|Footer links|track\(\)|Home again/.test(p.text), p.text);
  assert.ok(p.links.some((l) => l.url === 'https://aps.test/ay2021.html'), 'links are still collected from menus for discovery');
  const js = extractPage(JSAPP, 'https://aps.test/app.html');
  assert.equal(js.needsRendering, true);
  const home = extractPage(HOME, 'https://aps.test/');
  assert.match(home.text, /Vanakkam! Welcome to Avvaiyar Padasalai/); assert.match(home.text, /November 15, 2026/);
});

test('section chunks: a table stays with its header, a question with its answer; every chunk knows its section', () => {
  const rows = Array.from({ length: 60 }, (_v, i) => '| Class ' + i + ' | Friday | 6:30 PM |').join('\n');
  const text = '# School Year 2026–2027\n## Fees\nThe fee is $150.\n## Schedule\n| Class | Day | Time |\n' + rows + '\n## FAQ\nQ: Are books included?\nA: Yes, books are shipped to each family.';
  const ch = chunkSections(text, 'AY', 600);
  const tableParts = ch.filter((c) => c.text.includes('| Class 1'.slice(0, 8)) && /Schedule/.test(c.section));
  assert.ok(tableParts.length >= 2, 'a long table is split');
  for (const c of tableParts) assert.match(c.text, /^(.*\n)*\| Class \| Day \| Time \|/, 'every part repeats the header row');
  const faq = ch.find((c) => /Are books included/.test(c.text))!;
  assert.match(faq.text, /A: Yes, books are shipped/); assert.match(faq.section, /FAQ/);
  assert.ok(ch.every((c) => c.text.length <= 650));
});

test('words: academic years in any spelling are one token; APS terms kept whole; query expansion only for related questions', () => {
  for (const y of ['AY26-27', 'AY 26-27', '2026-27', '2026–2027', '2026/27']) assert.deepEqual(academicYears(y), ['ay2026_27'], y);
  assert.ok(tokens('Nilai 5 students with APS ID').includes('nilai_5')); assert.ok(tokens('APS ID').includes('aps_id'));
  assert.ok(tokens('registration').includes(tokens('register')[0]), 'register / registration share a stem');
  assert.ok(expandQuery('How do I register my child again?').added.includes('renew'));
  assert.deepEqual(expandQuery('What is the mission?').added, []);
});

test('classification: "register my child again" and "fee for my kids" are public; child data still needs verification', () => {
  assert.equal(classifyByRules('How do I register my child again?', { source: 'portal' }), 'PUBLIC_KNOWLEDGE');
  assert.equal(classifyByRules('What is the fee for my kids?', { source: 'portal' }), 'PUBLIC_KNOWLEDGE');
  assert.equal(classifyByRules("What is my child's attendance?", { source: 'portal' }), 'STUDENT_SPECIFIC');
  assert.equal(classifyByRules('How is my son doing in homework?', { source: 'portal' }), 'STUDENT_SPECIFIC');
});

test('boilerplate: lines on most pages are removed, headings and table rows never', () => {
  const pages = ['a\nShared line here\n| x | y |', 'b\nShared line here\n| x | y |', 'c\nShared line here\n| x | y |', 'd\nother\n| x | y |'];
  assert.deepEqual(Array.from(boilerplateLines(pages)), ['Shared line here']);
  assert.equal(boilerplateLines(pages.slice(0, 3)).size, 0, 'too few pages to tell');
});

// ---------------------------------------------------------------- crawl + index
test('crawl: sitemap-only page found, robots honoured, "/" = "/index.html", canonical duplicate, 404 recorded, transient error retried, JS page flagged, records saved', async () => {
  const { s, dir, t, sync, st } = await crawled();
  try {
    assert.equal(st.status, 'ok', JSON.stringify(st));
    const recs = sync.pageRecords('aps-site');
    const by = (p: string) => recs.find((r) => r.url === 'https://aps.test' + p);
    assert.equal(by('/books.html')?.status, 'INDEXED', 'found through the sitemap index (not linked anywhere)'); assert.equal(by('/books.html')?.discoveredBy, 'sitemap');
    assert.ok(!s.hits.some((h) => h.startsWith('/private')), 'robots.txt Disallow honoured (sitemap and link)');
    assert.ok(!s.hits.includes('/index.html'), '/index.html is the same address as /');
    assert.ok(!recs.some((r) => r.url.includes('other.example')), 'start URLs on another site are ignored');
    assert.equal(by('/welcome.html')?.status, 'DUPLICATE'); assert.equal(by('/welcome.html')?.duplicateOf, 'https://aps.test/');
    assert.equal(by('/broken.html')?.status, 'FAILED'); assert.equal(by('/broken.html')?.httpStatus, 404); assert.equal(by('/broken.html')?.parent, 'https://aps.test/');
    assert.equal(by('/flaky.html')?.status, 'INDEXED', '503 once, then read on the retry');
    assert.equal(by('/app.html')?.needsRendering, true);
    assert.ok(by('/ay.html')!.chunks! >= 2 && by('/ay.html')!.embedded === by('/ay.html')!.chunks);
    assert.deepEqual(by('/ay.html')!.academicYears!.includes('ay2026_27'), true);
    assert.equal(by('/brochure.pdf'), undefined, 'files are not pages');
    assert.ok(st.sitemaps!.some((m) => m.url.endsWith('/sitemap-pages.xml') && m.ok && m.pages === 2), JSON.stringify(st.sitemaps));
    assert.ok(st.robots!.found && st.robots!.sitemaps === 1);
    assert.ok((st.boilerplateLines || 0) >= 1, 'site-wide repeated lines found');
    const ay = t.knowledge.docsOf('aps-site').find((x) => x.url.endsWith('/ay.html'))!;
    assert.ok(!(t.knowledge.chunks.get(ay.id) || []).some((c) => /All rights reserved/.test(c.text)), 'repeated footer line removed');
    assert.ok(ay.crawledAt && ay.indexedAt && ay.hash && ay.text);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'metadata/pages.json'), 'utf8'));
    assert.ok(saved.length >= 10 && saved.every((r: any) => r.url && r.status && r.firstSeen));
    // incremental: unchanged pages are not re-indexed; ETag 304 for "/"
    s.hits.length = 0;
    const again = await sync.syncSource(t.src, 'incremental');
    assert.equal(again.added + again.changed, 0, JSON.stringify(again)); assert.ok((again.unchanged || 0) >= 6);
    // full: everything re-indexed
    const full = await sync.syncSource(t.src, 'full');
    assert.ok(full.changed >= 6, JSON.stringify(full));
  } finally { s.close(); }
});

// ---------------------------------------------------------------- real questions (10 types)
test('retrieval: 10 kinds of real questions find the right page; the current school year wins; old years only when asked', async () => {
  const { s, t } = await crawled((_sys, prompt) => 'ANSWER [1]');
  try {
    const ctxOf = async (question: string, lang: 'en' | 'ta' = 'en') => {
      const a = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: lang, question });
      return { a, prompt: a.status === 'ANSWERED' ? t.llm.prompts.at(-1)!.prompt : '' };
    };
    const first = (prompt: string) => (prompt.split('\n\n[2]')[0] || '');
    // 1 fee  2 timing  3 registration (returning)  4 new student  5 grades  6 hours  7 event date  8 volunteer  9 sitemap-only page  10 Tamil
    const cases: [string, RegExp, ('en' | 'ta')?][] = [
      ['What is the annual fee?', /\$150\.00 per student/],
      ['What are the class timings?', /6:30 PM - 8:00 PM/],
      ['How do I register my child again?', /APS Parent Portal \(https:\/\/parentportal\.example\.org\/\)/],
      ['How can a new student enroll?', /new student registration form/],
      ['Which grades can join?', /Pre-K to Grade 8/],
      ['How many hours per week are classes?', /1\.5 hours per week/],
      ['When is the opening ceremony?', /November 15, 2026/],
      ['How can I volunteer?', /volunteer as teachers/],
      ['Which books does APS use?', /American Tamil Academy books/],
      ['கட்டணம் எவ்வளவு?', /\$150\.00/, 'ta'],
    ];
    for (const [q, want, lang] of cases) {
      const { a, prompt } = await ctxOf(q, lang);
      assert.equal(a.status, 'ANSWERED', q + ' -> ' + a.status);
      assert.match(prompt, want, q);
      assert.match(prompt, /\[1\] Website: Avvaiyar Padasalai \| Page: .* \| URL: https:\/\/aps\.test\//, 'context says where each item comes from');
    }
    // the current year page comes before the 2021-22 page for a timing question …
    const timing = (await ctxOf('What are the class timings?')).prompt;
    assert.ok(!/9 AM to 2 PM/.test(first(timing)), 'the old 9 AM - 2 PM weekend timing is not the top item');
    // … and the old page is used when that year is asked
    const old = (await ctxOf('What were the class timings in 2021-22?')).prompt;
    assert.match(first(old), /9 AM to 2 PM/);
    // nothing about it → "not found" without a model call
    const n = t.llm.prompts.length;
    t.llm.embedDown = true;
    const none = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'Do you offer swimming lessons?' });
    assert.equal(none.status, 'NO_INFO'); assert.equal(t.llm.prompts.length, n, 'no model call when nothing was found');
    // keyword search alone (embedding model down) still answers
    const kw = await ctxOf('What is the annual fee?');
    assert.equal(kw.a.status, 'ANSWERED'); assert.match(kw.prompt, /\$150\.00/);
    assert.equal(anthropicCalls, 0);
  } finally { s.close(); }
});

test('answers: only real sources; unknown links removed; [n] mapped to page title + URL; NO_INFO with strong evidence asked again', async () => {
  let calls = 0;
  const { s, t } = await crawled((_sys, _p) => (calls++ === 0 ? 'NO_INFO' : 'The annual fee is $150 per student [1]. Pay at https://fake-pay.example.com/now [7].'));
  try {
    const a = await assist(t.d, { source: 'portal', email: 'p@gmail.com', language: 'en', question: 'What is the annual fee for the 2026-27 school year?' });
    assert.equal(a.status, 'ANSWERED', a.answer); assert.equal(calls, 2, 'asked again once');
    assert.ok(!/fake-pay/.test(a.answer), 'an address the model made up is removed'); assert.ok(!/\[7\]/.test(a.answer), 'a citation that does not exist is removed');
    assert.match(a.answer, /\$150 per student \[1\]/);
    assert.match(a.answer, /Source: Avvaiyar Padasalai - APS - School Year 2026-2027 \(https:\/\/aps\.test\/ay\.html\)/);
    assert.deepEqual(a.sources, [{ title: 'Avvaiyar Padasalai - APS - School Year 2026-2027', url: 'https://aps.test/ay.html' }]);
    const c = cleanAnswer('See https://aps.test/ay.html and http://x.evil/ [1, 9]', [{} as any], 'URL: https://aps.test/ay.html');
    assert.equal(c.text, 'See https://aps.test/ay.html and [1]'); assert.deepEqual(c.cited, [1]);
  } finally { s.close(); }
});

// ---------------------------------------------------------------- admin commands
test('admin commands: Admin / Super Admin in the Dashboard only (role from the Dashboard); debug, crawl report, page, check, re-crawl single-flight; nothing secret shown', async () => {
  const { s, dir, t, sync } = await crawled();
  try {
    // refused for a teacher, a student, the Portal (even with an admin address), whatever the request says about the role
    for (const who of [{ source: 'dashboard' as const, email: 'priya' + D, dashRole: 'admin' }, { source: 'dashboard' as const, email: 'kid' + D, dashRole: 'superadmin' }, { source: 'portal' as const, email: 'admin' + D, portalRole: 'PORTAL_ADMIN' }]) {
      const r = await assist(t.d, { ...who, language: 'en', question: '/crawl-report' });
      assert.equal(r.status, 'REFUSED', JSON.stringify(who)); assert.ok(!/aps\.test|INDEXED|Pages:/.test(r.answer));
    }
    const ask = async (q: string, email = 'admin' + D) => (await assist(t.d, { source: 'dashboard', email, question: q })).answer; // no language needed
    assert.match(await ask('/help'), /\/debug/);
    const dbg = await ask('/debug What are the class timings?');
    assert.match(dbg, /pass: websites/); assert.match(dbg, /\[1\] [\d.]+ APS - School Year 2026-2027/); assert.match(dbg, /semantic [\d.-]+ \| keyword [\d.]+ \| title \+[\d.]+ \| phrase \+[\d.]+ \| year [+-][\d.]+/);
    assert.match(dbg, /Expanded with: .*schedu/);
    const rep = await ask('/crawl-report', 'super' + D);
    assert.match(rep, /Pages: .*INDEXED \d+/); assert.match(rep, /FAILED 3/); assert.match(rep, /broken\.html - HTTP 404/); assert.match(rep, /ay2022\.html - HTTP 404/); assert.match(rep, /DUPLICATE 1/);
    assert.match(rep, /Sitemaps: .*sitemap-pages\.xml 2 pages/); assert.match(rep, /Built by JavaScript/);
    const pg = await ask('/page ay.html');
    assert.match(pg, /Status: INDEXED/); assert.match(pg, /Academic years: .*2026-27/); assert.match(pg, /Annual fee: \$150\.00/);
    for (const out of [dbg, rep, pg]) { assert.ok(!out.includes(t.cfg.agentSecret) && !out.includes(t.cfg.portalSecret)); assert.ok(!out.includes(dir), 'no server paths'); }
    // knowledge checks (a file for the fixture site)
    const f = path.join(dir, 'checks.json');
    fs.writeFileSync(f, JSON.stringify({ checks: [{ id: 'fee', question: 'What is the fee?', expectUrl: 'ay.html', expectText: ['$150'] }, { id: 'swim', question: 'Swimming pool rules?', expectUrl: 'pool.html' }] }));
    const res = await checkKnowledge({ knowledge: t.knowledge, llm: t.llm, settings: t.settings, sync, checksFile: f });
    assert.deepEqual(res.map((r) => [r.id, r.ok]), [['fee', true], ['swim', false]]);
    // re-crawl: one at a time
    const first = sync.recrawl('incremental');
    assert.equal(first.started, true);
    const second = await runAdminCommand({ knowledge: t.knowledge, llm: t.llm, settings: t.settings, sync }, '/recrawl full');
    assert.match(second, /Not started: A sync is already running/);
    await first.done;
    assert.equal(sync.isRunning, false); assert.equal(sync.progress.phase, 'done');
    assert.match(await ask('/recrawl failed'), /Re-crawl started \(failed\)/);
    // admin commands do not use the daily question limit
    const st = await t.d.store.chatCount('2026-12-04', 'admin' + D);
    assert.equal(st, 0);
  } finally { s.close(); }
});

test('settings v0.4.0: retrieval defaults, source weights and start URLs validated; shipped config equals the defaults', () => {
  const n = normalizeSettings({ retrieval: { currentAcademicYear: '26-27', maxContextChars: 99 }, sources: [{ id: 'a', type: 'website', url: 'https://a.test/', weight: 9, startUrls: ['http://a.test/x', 'https://a.test/y'] }] });
  assert.equal(n.retrieval.currentAcademicYear, '2026-27'); assert.equal(n.retrieval.maxContextChars, 6000);
  assert.equal(n.sources[0].weight, 1); assert.deepEqual(n.sources[0].startUrls, ['https://a.test/y']);
  const shipped = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'agent-settings.json'), 'utf8'));
  assert.deepEqual(shipped, normalizeSettings({}));
  const checks = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'config', 'knowledge-checks.json'), 'utf8'));
  assert.ok(checks.checks.length >= 10 && checks.checks.every((c: any) => c.id && c.question));
});
