/**
 * v0.4.0 — Admin commands typed in the Ask Suga chat of the APS Dashboard. ONLY for Admin / Super Admin: the role is asked from
 * the Dashboard server-side (assist.ts → d.dash.whoami); nothing from the browser (role, e-mail, hidden buttons) is trusted.
 * The commands show crawl and retrieval details; they never show secrets, settings values that are secret, student data, or
 * internal file paths.
 *   /help                                   this list
 *   /debug [staff] <question>               what retrieval finds for a question (pass, expanded words, top chunks + score parts)
 *   /crawl-report [source id]               crawl completeness: pages by status, sitemaps, robots.txt, failed / JS pages, progress
 *   /recrawl [full|incremental|failed|changed] [source id]   start a manual re-crawl (one at a time)
 *   /page <part of a URL or title>          one page: status, chunks, embeddings, academic years, start of the indexed text
 *   /check-knowledge                        run the known APS questions (config/knowledge-checks.json) against retrieval
 */
import * as fs from 'fs';
import * as path from 'path';
import type { AgentSettings } from './settings';
import type { KnowledgeStore } from './kstore';
import type { LocalLlm } from './llm';
import type { KnowledgeSync, SyncMode } from './sync';
import { docIdFor } from './sync';
import { retrieve } from './retrieve';

export const KNOWLEDGE_CHECKS = path.join(__dirname, '..', '..', '..', 'config', 'knowledge-checks.json');
export interface KnowledgeCheck { id: string; question: string; audience?: 'staff' | 'parent'; expectUrl?: string; expectText?: string[] }
export interface CheckResult { id: string; question: string; ok: boolean; why: string; top?: string }

export interface AdminDeps { knowledge: KnowledgeStore; llm: LocalLlm; settings: () => AgentSettings; sync?: KnowledgeSync; checksFile?: string }

export const isAdminCommand = (q: string) => /^\/(help|debug|crawl-report|recrawl|page|check-knowledge)\b/i.test(String(q || '').trim());
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const one = (s: string) => String(s || '').replace(/\s+/g, ' ').trim();

export const HELP = [
  'Admin commands (Admin / Super Admin only):',
  '/debug <question> - what Ask Suga finds for a question (add "staff" first to search as staff)',
  '/crawl-report [source id] - crawl completeness and problems',
  '/recrawl [full|incremental|failed|changed] [source id] - start a re-crawl',
  '/page <part of a URL or title> - one page as indexed',
  '/check-knowledge - test the known APS questions',
].join('\n');

/** Runs the known questions against retrieval (no model answer, so it is quick and repeatable). */
export async function checkKnowledge(d: AdminDeps): Promise<CheckResult[]> {
  let checks: KnowledgeCheck[] = [];
  try { checks = JSON.parse(fs.readFileSync(d.checksFile || KNOWLEDGE_CHECKS, 'utf8')).checks || []; } catch { return [{ id: 'file', question: '', ok: false, why: 'knowledge-checks.json not found or not valid JSON' }]; }
  const s = d.settings(), out: CheckResult[] = [];
  let qvecs: (Float32Array | null)[] = checks.map(() => null);
  try { const v = await d.llm.embed(s.llm.embeddingModel, checks.map((c) => c.question)); qvecs = v.map((x) => Float32Array.from(x)); } catch { /* keyword only */ }
  for (let i = 0; i < checks.length; i++) {
    const c = checks[i];
    const r = await retrieve(d.knowledge, d.llm, s, c.question, c.audience || 'parent', qvecs[i]);
    const text = r.hits.map((h) => h.doc.title + '\n' + h.chunk.heading + '\n' + h.chunk.text).join('\n').toLowerCase();
    const urlOk = !c.expectUrl || r.hits.some((h) => h.doc.url.toLowerCase().includes(c.expectUrl!.toLowerCase()));
    const missing = (c.expectText || []).filter((t) => !text.includes(t.toLowerCase()));
    const ok = r.hits.length > 0 && urlOk && !missing.length;
    out.push({ id: c.id, question: c.question, ok, top: r.hits[0] ? r.hits[0].doc.url : '',
      why: !r.hits.length ? 'nothing found' : !urlOk ? 'expected page not in the results (' + c.expectUrl + ')' : missing.length ? 'missing: ' + missing.join(', ') : 'ok (' + r.pass + ')' });
  }
  return out;
}

export async function runAdminCommand(d: AdminDeps, raw: string): Promise<string> {
  const q = String(raw || '').trim(), [cmd0, ...rest] = q.split(/\s+/), cmd = cmd0.toLowerCase(), arg = rest.join(' ').trim();
  const s = d.settings();
  if (cmd === '/help') return HELP;

  if (cmd === '/debug') {
    let audience: 'staff' | 'parent' = 'parent', question = arg;
    if (/^staff\s+/i.test(question)) { audience = 'staff'; question = question.replace(/^staff\s+/i, ''); }
    if (!question) return 'Usage: /debug <question>';
    const r = await retrieve(d.knowledge, d.llm, s, question.slice(0, 500), audience);
    const lines = ['Retrieval debug (' + audience + '): ' + cut(question, 120),
      'Search: ' + (r.semantic ? 'keyword + semantic' : 'keyword only (embedding model not reachable)') + ' | pass: ' + r.pass + ' | current year: ' + (r.currentYear || '-') + ' | ' + r.ms + ' ms',
      'Expanded with: ' + (r.expanded.length ? r.expanded.join(', ') : '-')];
    if (!r.hits.length) lines.push('', 'No chunk passed the thresholds - the chat would answer "not found". Check /crawl-report and /page.');
    r.hits.forEach((h, i) => {
      const p = h.parts;
      lines.push('', '[' + (i + 1) + '] ' + h.score.toFixed(3) + ' ' + cut(h.doc.title, 70) + (h.chunk.heading && h.chunk.heading !== h.doc.title ? ' > ' + cut(h.chunk.heading, 60) : ''),
        '    ' + (h.doc.kind === 'website' ? h.doc.url : h.doc.kind === 'priority' ? 'Admin priority update' : 'guide: ' + h.doc.url),
        p ? '    semantic ' + (p.semantic < 0 ? '-' : p.semantic.toFixed(2)) + ' | keyword ' + p.keyword.toFixed(2) + ' | title +' + p.title.toFixed(2) + ' | phrase +' + p.phrase.toFixed(2) + ' | year ' + (p.year >= 0 ? '+' : '') + p.year.toFixed(2) + ' | source x' + p.weight : '',
        '    "' + cut(one(h.chunk.text), 160) + '"');
    });
    return cut(lines.filter((l) => l !== '').join('\n').replace(/\n\[/g, '\n\n['), 3800);
  }

  if (cmd === '/crawl-report') {
    if (!d.sync) return 'The crawler is not running in this instance.';
    const srcs = s.sources.filter((x) => !arg || x.id === arg);
    if (!srcs.length) return 'No source with id "' + arg + '". Sources: ' + s.sources.map((x) => x.id).join(', ');
    const lines: string[] = ['Crawl report'];
    const pg = d.sync.progress;
    if (d.sync.isRunning) lines.push('Running now: ' + (pg.mode || 'scheduled') + ' - ' + (pg.source || '') + ', ' + (pg.phase || '') + ', ' + pg.done + ' done, ' + pg.queued + ' queued');
    else if (pg.finishedAt) lines.push('Last manual re-crawl (' + pg.mode + ') finished ' + pg.finishedAt.slice(0, 16).replace('T', ' ') + ' UTC');
    for (const src of srcs) {
      const st = d.sync.status.get(src.id);
      lines.push('', '== ' + src.name + ' (' + src.id + ', ' + src.type + ')' + (src.enabled ? '' : ' - disabled'));
      if (!st) { lines.push('Not crawled yet.'); continue; }
      lines.push('Last: ' + (st.lastSync || '-').slice(0, 16).replace('T', ' ') + ' UTC, ' + st.status + (st.mode ? ' (' + st.mode + ')' : '') + ', ' + Math.round(st.durationMs / 1000) + ' s; next ' + (st.nextSync || '-').slice(0, 16).replace('T', ' '));
      if (st.error) lines.push('Error: ' + cut(st.error, 160));
      if (src.type !== 'website') continue;
      const c = d.sync.pageCounts(src.id);
      lines.push('Pages: ' + (Object.keys(c).length ? Object.entries(c).map(([k, v]) => k + ' ' + v).join(', ') : 'none'));
      lines.push('Last run: found ' + st.found + ', added ' + st.added + ', changed ' + st.changed + ', unchanged ' + (st.unchanged ?? 0) + ', removed ' + st.removed + ', failed ' + st.failed + ', duplicates ' + (st.duplicates ?? 0) + ', skipped ' + (st.skipped ?? 0) + (st.limitReached ? ' - PAGE LIMIT REACHED (raise maxPages)' : ''));
      if (st.robots) lines.push('robots.txt: ' + (st.robots.found ? 'found, ' + st.robots.disallow + ' disallow rule(s), ' + st.robots.sitemaps + ' sitemap line(s)' : 'not found'));
      if (st.sitemaps) lines.push('Sitemaps: ' + (st.sitemaps.length ? st.sitemaps.map((m) => m.url.replace(/^https?:\/\/[^/]+/, '') + ' ' + (m.ok ? m.pages + ' pages' : m.error)).join('; ') : 'none'));
      const recs = d.sync.pageRecords(src.id);
      const docs = d.knowledge.docsOf(src.id), chunks = docs.reduce((n, x) => n + (d.knowledge.chunks.get(x.id) || []).length, 0);
      const embedded = docs.reduce((n, x) => n + (d.knowledge.chunks.get(x.id) || []).filter((ch) => ch.vec).length, 0);
      lines.push('Index: ' + docs.length + ' pages, ' + chunks + ' chunks, ' + embedded + ' embedded' + (chunks && embedded < chunks ? ' (run /recrawl failed when the model is up)' : ''));
      const bad = recs.filter((r) => r.status === 'FAILED');
      if (bad.length) lines.push('Failed:', ...bad.slice(0, 10).map((r) => '- ' + r.url + ' - ' + cut(r.error || '', 80)));
      const js = recs.filter((r) => r.needsRendering);
      if (js.length) lines.push('Built by JavaScript (little text): ' + js.slice(0, 5).map((r) => r.url).join(', '));
      const thin = recs.filter((r) => r.status === 'EXTRACTED');
      if (thin.length) lines.push('No text indexed: ' + thin.slice(0, 5).map((r) => r.url).join(', '));
      const skipped = recs.filter((r) => r.status === 'SKIPPED');
      if (skipped.length) lines.push('Skipped: ' + skipped.length + ' (' + Array.from(new Set(skipped.map((r) => r.error || ''))).slice(0, 4).join('; ') + ')');
    }
    return cut(lines.join('\n'), 3800);
  }

  if (cmd === '/recrawl') {
    if (!d.sync) return 'The crawler is not running in this instance.';
    const words = arg.split(/\s+/).filter(Boolean);
    const mode = (['full', 'incremental', 'failed', 'changed'].includes((words[0] || '').toLowerCase()) ? words.shift()!.toLowerCase() : 'incremental') as SyncMode;
    const only = words[0];
    const r = d.sync.recrawl(mode, only);
    r.done.catch(() => undefined);
    return r.started ? 'Re-crawl started (' + mode + '): ' + r.sources.join(', ') + '. Type /crawl-report to see progress.' : 'Not started: ' + r.reason;
  }

  if (cmd === '/page') {
    if (!arg) return 'Usage: /page <part of a URL or title>';
    const a = arg.toLowerCase();
    const recs = (d.sync ? d.sync.pageRecords() : []).filter((r) => r.url.toLowerCase().includes(a) || String(r.title || '').toLowerCase().includes(a));
    const docs = Array.from(d.knowledge.docs.values()).filter((x) => x.kind !== 'priority' && (x.url.toLowerCase().includes(a) || x.title.toLowerCase().includes(a)));
    if (!recs.length && !docs.length) return 'No crawled page matches "' + cut(arg, 80) + '".';
    const lines: string[] = [];
    if (recs.length > 1 || docs.length > 1) lines.push('Matches: ' + Array.from(new Set(recs.map((r) => r.url).concat(docs.map((x) => x.url)))).slice(0, 8).join(', '), '');
    const rec = recs[0], doc = rec ? d.knowledge.docs.get(docIdFor(rec.sourceId, rec.url)) : docs[0];
    if (rec) lines.push('URL: ' + rec.url, 'Status: ' + rec.status + (rec.error ? ' - ' + cut(rec.error, 120) : ''), 'Title: ' + (rec.title || '-'),
      'HTTP ' + (rec.httpStatus ?? '-') + ' | found by ' + (rec.discoveredBy || '-') + (rec.parent ? ' from ' + rec.parent : '') + (rec.canonical && rec.canonical !== rec.url ? ' | canonical ' + rec.canonical : '') + (rec.duplicateOf ? ' | duplicate of ' + rec.duplicateOf : ''),
      'HTML ' + (rec.htmlLength ?? '-') + ' chars, text ' + (rec.textLength ?? '-') + ' chars, ' + (rec.chunks ?? 0) + ' chunks, ' + (rec.embedded ?? 0) + ' embedded',
      'Crawled ' + (rec.lastCrawled || '-').slice(0, 16).replace('T', ' ') + ', indexed ' + (rec.lastIndexed || '-').slice(0, 16).replace('T', ' ') + (rec.lastModified ? ', last modified ' + rec.lastModified : ''));
    if (doc) {
      const ch = d.knowledge.chunks.get(doc.id) || [];
      if (!rec) lines.push('Document: ' + doc.title + ' (' + doc.url + '), ' + ch.length + ' chunks');
      lines.push('Academic years: ' + ((doc.academicYears || []).map((y) => y.replace(/^ay(\d{4})_(\d{2})$/, '$1-$2')).join(', ') || '-'));
      lines.push('Sections: ' + Array.from(new Set(ch.map((c) => c.heading))).slice(0, 12).map((h) => cut(h, 50)).join(' | '));
      lines.push('', 'Text (start):', cut(doc.text || ch.map((c) => c.text).join('\n'), 1500));
    }
    return cut(lines.join('\n'), 3800);
  }

  if (cmd === '/check-knowledge') {
    const res = await checkKnowledge(d);
    const ok = res.filter((r) => r.ok).length;
    return cut(['Knowledge check: ' + ok + ' of ' + res.length + ' passed', ...res.map((r) => (r.ok ? 'PASS ' : 'FAIL ') + r.id + ' - ' + cut(r.question, 70) + (r.ok ? '' : ' -> ' + r.why + (r.top ? ' (top: ' + r.top + ')' : '')))].join('\n'), 3800);
  }
  return HELP;
}
