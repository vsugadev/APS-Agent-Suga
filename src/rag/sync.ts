/**
 * Keeps the local knowledge base up to date in the background:
 *   websites   every source.syncHours (default 6 hours), one source at a time, crawl → index changed pages only
 *   local      the bundled guides (knowledge/*.md) — re-indexed when the file changes
 * Status per source (last / next sync, pages found / added / changed / removed / failed, duration) → metadata/sync-status.json.
 * A crawl that could not read any page leaves the previous knowledge untouched.
 *
 * v0.4.0
 *   - one record per web address → metadata/pages.json (status DISCOVERED / CRAWLED / EXTRACTED / INDEXED / FAILED / SKIPPED /
 *     DUPLICATE, canonical, title, HTTP status, discovered by + parent, first seen / crawled / indexed times, HTML + text length,
 *     chunks, embedded chunks, content hash, error) for the Admin crawl report;
 *   - lines repeated on most pages of a site (menus, footers the extractor did not catch) are removed before indexing;
 *   - manual re-crawl modes: full (ignore ETag / hash, re-index everything), incremental (changed pages only), failed (retry the
 *     failed addresses + embed chunks that have no embedding), changed (= incremental); one run at a time (single-flight) with
 *     progress (phase, pages done / queued) for /crawl-report.
 */
import * as fs from 'fs';
import * as path from 'path';
import { crawlSite, defaultGet, type HttpGet, type PrevPage, type PageResult } from './crawler';
import { Indexer, sha } from './indexer';
import type { AgentSettings, SourceConfig } from './settings';
import type { Doc } from './kstore';
import { academicYears } from './text';

export interface SyncStatus {
  sourceId: string; name: string; type: string; lastSync?: string; nextSync?: string; status: 'never' | 'running' | 'ok' | 'failed';
  found: number; added: number; changed: number; removed: number; failed: number; durationMs: number; error?: string;
  /** v0.4.0 */ mode?: SyncMode; duplicates?: number; skipped?: number; unchanged?: number; sitemaps?: { url: string; ok: boolean; pages: number; error?: string }[];
  robots?: { found: boolean; disallow: number; sitemaps: number }; limitReached?: boolean; boilerplateLines?: number;
}
export type SyncMode = 'incremental' | 'full' | 'failed' | 'changed';
export type PageStatus = 'DISCOVERED' | 'CRAWLING' | 'CRAWLED' | 'EXTRACTED' | 'INDEXED' | 'FAILED' | 'SKIPPED' | 'DUPLICATE';
export interface PageRecord {
  url: string; sourceId: string; status: PageStatus; canonical?: string; finalUrl?: string; title?: string; httpStatus?: number;
  discoveredBy?: string; parent?: string; depth?: number; firstSeen: string; lastCrawled?: string; lastIndexed?: string;
  htmlLength?: number; textLength?: number; chunks?: number; embedded?: number; hash?: string; error?: string;
  needsRendering?: boolean; duplicateOf?: string; sitemapLastmod?: string; lastModified?: string; academicYears?: string[];
}
export interface SyncProgress { running: boolean; mode?: SyncMode; source?: string; phase?: string; done: number; queued: number; startedAt?: string; finishedAt?: string; lastUrl?: string }

export const docIdFor = (sourceId: string, url: string) => sourceId + ':' + sha(url).slice(0, 16);

/** Lines that appear on at least max(3, half) of a site's pages (headings and table rows are never removed). */
export function boilerplateLines(texts: string[]): Set<string> {
  const out = new Set<string>();
  if (texts.length < 4) return out;
  const count = new Map<string, number>();
  for (const t of texts) for (const l of new Set(t.split('\n').map((x) => x.trim()).filter((x) => x.length >= 3 && !x.startsWith('#') && !x.startsWith('|')))) count.set(l, (count.get(l) || 0) + 1);
  const min = Math.max(3, Math.ceil(texts.length * 0.5));
  for (const [l, n] of count) if (n >= min) out.add(l);
  return out;
}
const stripLines = (text: string, bp: Set<string>) => (bp.size ? text.split('\n').filter((l) => !bp.has(l.trim())).join('\n') : text);

export class KnowledgeSync {
  status = new Map<string, SyncStatus>();
  pages = new Map<string, PageRecord>(); // key: sourceId + ' ' + url
  progress: SyncProgress = { running: false, done: 0, queued: 0 };
  private running = false;
  constructor(private ix: Indexer, private settings: () => AgentSettings, private opts: { dir: string | null; guidesDir: string; get?: HttpGet; now?: () => Date; log?: (m: string) => void; delayMs?: number }) {
    if (opts.dir) {
      try { for (const s of JSON.parse(fs.readFileSync(path.join(opts.dir, 'metadata/sync-status.json'), 'utf8'))) this.status.set(s.sourceId, s); } catch { /* first start */ }
      try { for (const p of JSON.parse(fs.readFileSync(path.join(opts.dir, 'metadata/pages.json'), 'utf8'))) this.pages.set(p.sourceId + ' ' + p.url, p); } catch { /* first start */ }
    }
  }
  private now() { return this.opts.now ? this.opts.now() : new Date(); }
  private log(m: string) { (this.opts.log || console.log)(m); }
  private writeJson(rel: string, data: unknown) {
    if (!this.opts.dir) return;
    const f = path.join(this.opts.dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 1)); fs.renameSync(f + '.tmp', f);
  }
  private saveStatus() { this.writeJson('metadata/sync-status.json', Array.from(this.status.values())); this.writeJson('metadata/pages.json', Array.from(this.pages.values())); }
  private blank(s: SourceConfig): SyncStatus { return { sourceId: s.id, name: s.name, type: s.type, status: 'never', found: 0, added: 0, changed: 0, removed: 0, failed: 0, durationMs: 0 }; }
  get isRunning() { return this.running; }

  /** Page records of one source (or all). */
  pageRecords(sourceId?: string): PageRecord[] { return Array.from(this.pages.values()).filter((p) => !sourceId || p.sourceId === sourceId); }
  /** Counts by status, for /healthz and the crawl report. */
  pageCounts(sourceId?: string): Record<string, number> {
    const c: Record<string, number> = {};
    for (const p of this.pageRecords(sourceId)) c[p.status] = (c[p.status] || 0) + 1;
    return c;
  }

  /** Sources whose time has come (or that never ran). */
  due(): SourceConfig[] {
    const t = this.now().getTime();
    return this.settings().sources.filter((s) => s.enabled).filter((s) => { const st = this.status.get(s.id); return !st || !st.lastSync || t >= Date.parse(st.lastSync) + s.syncHours * 3_600_000 || st.status === 'never'; });
  }

  async syncSource(src: SourceConfig, mode: SyncMode = 'incremental'): Promise<SyncStatus> {
    const st = { ...(this.status.get(src.id) || this.blank(src)), name: src.name, status: 'running' as const };
    this.status.set(src.id, st);
    const started = this.now().getTime();
    this.progress = { ...this.progress, source: src.name, phase: src.type === 'local' ? 'reading guide' : 'robots.txt + sitemaps', done: 0, queued: 0 };
    const r = src.type === 'local' ? await this.syncLocal(src, mode) : await this.syncWebsite(src, mode);
    const done = this.now();
    const out: SyncStatus = { ...st, ...r, mode, lastSync: done.toISOString(), nextSync: new Date(done.getTime() + src.syncHours * 3_600_000).toISOString(), durationMs: done.getTime() - started };
    this.status.set(src.id, out);
    // remove sources no longer in the settings
    const ids = new Set(this.settings().sources.map((s) => s.id));
    for (const d of Array.from(this.ix.store.docs.values())) if (d.kind !== 'priority' && !ids.has(d.sourceId)) this.ix.store.remove(d.id);
    for (const [k, p] of Array.from(this.pages)) if (!ids.has(p.sourceId)) this.pages.delete(k);
    this.saveStatus();
    this.ix.store.save();
    this.log('[Sync] ' + src.name + ' (' + mode + '): ' + out.status + ' — found ' + out.found + ', added ' + out.added + ', changed ' + out.changed + ', removed ' + out.removed + ', failed ' + out.failed
      + (out.duplicates ? ', duplicates ' + out.duplicates : '') + (out.skipped ? ', skipped ' + out.skipped : '') + ' (' + Math.round(out.durationMs / 1000) + ' s)' + (out.error ? ' — ' + out.error : ''));
    return out;
  }

  private record(src: SourceConfig, p: PageResult, at: string): PageRecord {
    const key = src.id + ' ' + p.url, old = this.pages.get(key);
    const rec: PageRecord = { ...(old || { url: p.url, sourceId: src.id, firstSeen: at, status: 'DISCOVERED' as PageStatus }),
      discoveredBy: p.discoveredBy || old?.discoveredBy, parent: p.parent ?? old?.parent, depth: p.depth ?? old?.depth, error: p.error,
      httpStatus: p.httpStatus ?? old?.httpStatus, finalUrl: p.finalUrl || old?.finalUrl, sitemapLastmod: p.sitemapLastmod || old?.sitemapLastmod };
    if (p.state !== 'skipped') rec.lastCrawled = at;
    if (p.title) rec.title = p.title;
    if (p.canonical) rec.canonical = p.canonical;
    if (p.htmlLength != null) rec.htmlLength = p.htmlLength;
    if (p.textLength != null) rec.textLength = p.textLength;
    if (p.hash) rec.hash = p.hash;
    if (p.lastModified) rec.lastModified = p.lastModified;
    if (p.needsRendering != null) rec.needsRendering = p.needsRendering;
    rec.duplicateOf = p.duplicateOf;
    rec.status = p.state === 'failed' ? 'FAILED' : p.state === 'skipped' ? 'SKIPPED' : p.state === 'duplicate' ? 'DUPLICATE' : 'CRAWLED';
    this.pages.set(key, rec);
    return rec;
  }
  private markIndexed(rec: PageRecord, doc: Doc | undefined) {
    const chunks = doc ? this.ix.store.chunks.get(doc.id) || [] : [];
    rec.chunks = chunks.length; rec.embedded = chunks.filter((c) => c.vec).length;
    if (doc) { rec.lastIndexed = doc.indexedAt || rec.lastIndexed; rec.academicYears = doc.academicYears; }
    if (rec.status === 'FAILED' || rec.status === 'SKIPPED' || rec.status === 'DUPLICATE') return;
    rec.status = chunks.length ? 'INDEXED' : 'EXTRACTED';
    if (!chunks.length && !rec.error) rec.error = 'no readable text on the page';
  }

  private async syncWebsite(src: SourceConfig, mode: SyncMode): Promise<Partial<SyncStatus>> {
    const prev = new Map<string, PrevPage>();
    // documents indexed by v0.3 (no crawledAt) are read again in full: the extraction and chunking changed in v0.4
    for (const d of this.ix.store.docsOf(src.id)) if (d.crawledAt) prev.set(d.url, { url: d.url, etag: d.etag, lastModified: d.lastModified, hash: d.hash, links: d.links });
    let crawlSrc = src;
    if (mode === 'failed') {
      const failed = this.pageRecords(src.id).filter((p) => p.status === 'FAILED' || p.status === 'EXTRACTED').map((p) => p.url);
      this.progress.phase = 'embedding chunks without embeddings';
      const embedded = await this.ix.embedPending();
      for (const rec of this.pageRecords(src.id)) this.markIndexed(rec, this.ix.store.docs.get(docIdFor(src.id, rec.url)));
      if (!failed.length) return { status: 'ok', error: undefined, found: 0, added: 0, changed: embedded, removed: 0, failed: 0 };
      crawlSrc = { ...src, url: failed[0], startUrls: failed.slice(1), maxDepth: 0, useSitemap: false, maxPages: failed.length };
    }
    this.progress.phase = 'crawling';
    const c = await crawlSite(crawlSrc, prev, this.opts.get || defaultGet, { delayMs: this.opts.delayMs, force: mode === 'full',
      onPage: (done, queued, url) => { this.progress.done = done; this.progress.queued = queued; this.progress.lastUrl = url; } });
    const at = this.now().toISOString();
    for (const p of c.pages) this.record(src, p, at);
    if (!c.ok) return { status: 'failed', error: c.error, found: 0, added: 0, changed: 0, removed: 0, failed: 1, sitemaps: c.sitemaps, robots: c.robots };
    // site-wide repeated lines (only from pages read in full this time)
    const texts = c.pages.filter((p) => p.text).map((p) => p.text as string);
    const bp = boilerplateLines(texts);
    this.progress.phase = 'indexing';
    let added = 0, changed = 0, removed = 0, failed = 0, duplicates = 0, skipped = 0, unchanged = 0, i = 0;
    for (const p of c.pages) {
      this.progress.done = ++i; this.progress.queued = c.pages.length - i;
      const id = docIdFor(src.id, p.url), rec = this.pages.get(src.id + ' ' + p.url)!;
      if (p.state === 'skipped') { skipped++; continue; }
      if (p.state === 'duplicate') { duplicates++; if (this.ix.store.docs.has(id)) { this.ix.store.remove(id); removed++; } this.markIndexed(rec, undefined); continue; }
      if (p.state === 'failed') {
        if (/HTTP (404|410)/.test(p.error || '') && this.ix.store.docs.has(id)) { this.ix.store.remove(id); removed++; } else failed++;
        continue;
      }
      if (p.state === 'unchanged') {
        unchanged++;
        const d = this.ix.store.docs.get(id);
        if (d) { d.links = p.links; d.etag = p.etag || d.etag; d.lastModified = p.lastModified || d.lastModified; d.crawledAt = at; }
        this.markIndexed(rec, d);
        continue;
      }
      const text = stripLines(p.text || '', bp);
      const doc: Doc = { id, sourceId: src.id, sourceName: src.name, kind: 'website', url: p.url, canonical: p.canonical, title: p.title || p.url, hash: p.hash || '', audience: src.audience,
        etag: p.etag, lastModified: p.lastModified, links: p.links, updatedAt: at, crawledAt: at, academicYears: academicYears(p.title + '\n' + text), text: text.slice(0, 60_000) };
      try { await this.ix.upsert(doc, '# ' + doc.title + '\n' + text); }
      catch (e) { rec.status = 'FAILED'; rec.error = 'indexing failed: ' + String((e as Error).message).slice(0, 100); failed++; continue; }
      this.markIndexed(rec, this.ix.store.docs.get(id));
      if (p.state === 'added') added++; else changed++;
    }
    if (mode !== 'failed') for (const u of c.removed) {
      const id = docIdFor(src.id, u);
      if (this.ix.store.docs.has(id)) { this.ix.store.remove(id); removed++; }
      const rec = this.pages.get(src.id + ' ' + u); if (rec) { rec.status = 'SKIPPED'; rec.error = 'no longer linked from the site'; rec.chunks = 0; rec.embedded = 0; }
    }
    // v0.3 leftovers (old addresses such as /index.html) that this crawl did not re-index
    if (mode !== 'failed') for (const d of this.ix.store.docsOf(src.id)) if (!d.crawledAt) { this.ix.store.remove(d.id); removed++; }
    this.progress.phase = 'embedding';
    await this.ix.embedPending(); // anything that could not be embedded before
    for (const rec of this.pageRecords(src.id)) if (rec.status === 'INDEXED' || rec.status === 'EXTRACTED') this.markIndexed(rec, this.ix.store.docs.get(docIdFor(src.id, rec.url)));
    const found = c.pages.filter((p) => p.state !== 'skipped').length;
    return { status: 'ok', error: undefined, found, added, changed, removed, failed, duplicates, skipped, unchanged, sitemaps: c.sitemaps, robots: c.robots, limitReached: c.limitReached, boilerplateLines: bp.size };
  }

  private async syncLocal(src: SourceConfig, mode: SyncMode): Promise<Partial<SyncStatus>> {
    const id = src.id + ':' + src.url;
    let text: string;
    try { text = fs.readFileSync(path.join(this.opts.guidesDir, path.basename(src.url)), 'utf8'); }
    catch { return { status: 'failed', error: 'file not readable', found: 0, added: 0, changed: 0, removed: 0, failed: 1 }; }
    const hash = sha(text), old = this.ix.store.docs.get(id);
    if (old && old.hash === hash && mode !== 'full') { await this.ix.embedPending(); return { status: 'ok', error: undefined, found: 1, added: 0, changed: 0, removed: 0, failed: 0 }; }
    const at = this.now().toISOString();
    await this.ix.upsert({ id, sourceId: src.id, sourceName: src.name, kind: 'local', url: src.url, title: src.name, hash, audience: src.audience, updatedAt: at, crawledAt: at, academicYears: academicYears(text) }, text);
    return { status: 'ok', error: undefined, found: 1, added: old ? 0 : 1, changed: old ? 1 : 0, removed: 0, failed: 0 };
  }

  /** One pass over the due sources (never two passes at once). */
  async runDue(): Promise<void> {
    if (this.running) return; this.running = true;
    try { for (const s of this.due()) { try { await this.syncSource(s); } catch (e) { this.log('[Sync] ' + s.name + ' failed: ' + String((e as Error).message).slice(0, 120)); } } }
    finally { this.running = false; }
  }

  /**
   * Manual re-crawl (Admin "/recrawl"). Single-flight: refused while any sync runs. Runs in the background; returns at once.
   * @param only a source id; all enabled sources when omitted
   */
  recrawl(mode: SyncMode, only?: string): { started: boolean; reason?: string; sources: string[]; done: Promise<void> } {
    const list = this.settings().sources.filter((s) => s.enabled && (!only || s.id === only));
    if (this.running) return { started: false, reason: 'A sync is already running (' + (this.progress.source || 'scheduled sync') + ', ' + (this.progress.phase || '') + ').', sources: [], done: Promise.resolve() };
    if (!list.length) return { started: false, reason: 'No enabled source' + (only ? ' with id "' + only + '"' : '') + '.', sources: [], done: Promise.resolve() };
    this.running = true;
    this.progress = { running: true, mode, done: 0, queued: 0, startedAt: this.now().toISOString() };
    const done = (async () => {
      try { for (const s of list) { try { await this.syncSource(s, mode); } catch (e) { this.log('[Sync] ' + s.name + ' failed: ' + String((e as Error).message).slice(0, 120)); } } }
      finally { this.running = false; this.progress = { ...this.progress, running: false, phase: 'done', finishedAt: this.now().toISOString() }; }
    })();
    return { started: true, sources: list.map((s) => s.name), done };
  }

  /** Background schedule: first pass 1 minute after start, then a check every 15 minutes (each source runs on its own frequency). */
  start(): void {
    const t1 = setTimeout(() => void this.runDue(), 60_000); (t1 as any).unref?.();
    const t2 = setInterval(() => void this.runDue(), 15 * 60_000); (t2 as any).unref?.();
  }
}
