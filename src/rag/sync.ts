/**
 * v0.3.0 — keeps the local knowledge base up to date in the background:
 *   websites   every source.syncHours (default 6 hours), one source at a time, crawl → index changed pages only
 *   local      the bundled guides (knowledge/*.md) — re-indexed when the file changes
 * Status per source (last / next sync, pages found / added / changed / removed / failed, duration, status) is kept in
 * metadata/sync-status.json for the Admin crawl monitor. A failed crawl leaves the previous knowledge untouched.
 */
import * as fs from 'fs';
import * as path from 'path';
import { crawlSite, defaultGet, type HttpGet, type PrevPage } from './crawler';
import { Indexer, sha } from './indexer';
import type { AgentSettings, SourceConfig } from './settings';
import type { Doc } from './kstore';

export interface SyncStatus {
  sourceId: string; name: string; type: string; lastSync?: string; nextSync?: string; status: 'never' | 'running' | 'ok' | 'failed';
  found: number; added: number; changed: number; removed: number; failed: number; durationMs: number; error?: string;
}

export class KnowledgeSync {
  status = new Map<string, SyncStatus>();
  private running = false;
  constructor(private ix: Indexer, private settings: () => AgentSettings, private opts: { dir: string | null; guidesDir: string; get?: HttpGet; now?: () => Date; log?: (m: string) => void; delayMs?: number }) {
    if (opts.dir) try { for (const s of JSON.parse(fs.readFileSync(path.join(opts.dir, 'metadata/sync-status.json'), 'utf8'))) this.status.set(s.sourceId, s); } catch { /* first start */ }
  }
  private now() { return this.opts.now ? this.opts.now() : new Date(); }
  private log(m: string) { (this.opts.log || console.log)(m); }
  private saveStatus() {
    if (!this.opts.dir) return;
    const f = path.join(this.opts.dir, 'metadata/sync-status.json'); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', JSON.stringify(Array.from(this.status.values()), null, 1)); fs.renameSync(f + '.tmp', f);
  }
  private blank(s: SourceConfig): SyncStatus { return { sourceId: s.id, name: s.name, type: s.type, status: 'never', found: 0, added: 0, changed: 0, removed: 0, failed: 0, durationMs: 0 }; }

  /** Sources whose time has come (or that never ran). */
  due(): SourceConfig[] {
    const t = this.now().getTime();
    return this.settings().sources.filter((s) => s.enabled).filter((s) => { const st = this.status.get(s.id); return !st || !st.lastSync || t >= Date.parse(st.lastSync) + s.syncHours * 3_600_000 || st.status === 'never'; });
  }

  async syncSource(src: SourceConfig): Promise<SyncStatus> {
    const st = { ...(this.status.get(src.id) || this.blank(src)), name: src.name, status: 'running' as const };
    this.status.set(src.id, st);
    const started = this.now().getTime();
    const r = src.type === 'local' ? await this.syncLocal(src) : await this.syncWebsite(src);
    const done = this.now();
    const out: SyncStatus = { ...st, ...r, lastSync: done.toISOString(), nextSync: new Date(done.getTime() + src.syncHours * 3_600_000).toISOString(), durationMs: done.getTime() - started };
    this.status.set(src.id, out); this.saveStatus();
    // remove sources no longer in the settings
    const ids = new Set(this.settings().sources.map((s) => s.id));
    for (const d of Array.from(this.ix.store.docs.values())) if (d.kind !== 'priority' && !ids.has(d.sourceId)) this.ix.store.remove(d.id);
    this.ix.store.save();
    this.log('[Sync] ' + src.name + ': ' + out.status + ' — found ' + out.found + ', added ' + out.added + ', changed ' + out.changed + ', removed ' + out.removed + ', failed ' + out.failed + ' (' + Math.round(out.durationMs / 1000) + ' s)' + (out.error ? ' — ' + out.error : ''));
    return out;
  }

  private async syncWebsite(src: SourceConfig): Promise<Partial<SyncStatus>> {
    const prev = new Map<string, PrevPage>();
    for (const d of this.ix.store.docsOf(src.id)) prev.set(d.url, { url: d.url, etag: d.etag, lastModified: d.lastModified, hash: d.hash, links: d.links });
    const c = await crawlSite(src, prev, this.opts.get || defaultGet, { delayMs: this.opts.delayMs });
    if (!c.ok) return { status: 'failed', error: c.error, found: 0, added: 0, changed: 0, removed: 0, failed: 1 };
    let added = 0, changed = 0, removed = 0, failed = 0;
    const at = this.now().toISOString();
    for (const p of c.pages) {
      const id = src.id + ':' + sha(p.url).slice(0, 16);
      if (p.state === 'failed') {
        if (/HTTP (404|410)/.test(p.error || '') && this.ix.store.docs.has(id)) { this.ix.store.remove(id); removed++; } else failed++;
        continue;
      }
      if (p.state === 'unchanged') { const d = this.ix.store.docs.get(id); if (d) { d.links = p.links; d.etag = p.etag || d.etag; d.lastModified = p.lastModified || d.lastModified; } continue; }
      const doc: Doc = { id, sourceId: src.id, kind: 'website', url: p.url, title: p.title || p.url, hash: p.hash || '', audience: src.audience, etag: p.etag, lastModified: p.lastModified, links: p.links, updatedAt: at };
      await this.ix.upsert(doc, '# ' + doc.title + '\n' + (p.text || ''));
      if (p.state === 'added') added++; else changed++;
    }
    for (const u of c.removed) { const id = src.id + ':' + sha(u).slice(0, 16); if (this.ix.store.docs.has(id)) { this.ix.store.remove(id); removed++; } }
    await this.ix.embedPending(); // anything that could not be embedded before
    return { status: 'ok', error: undefined, found: c.pages.length, added, changed, removed, failed };
  }

  private async syncLocal(src: SourceConfig): Promise<Partial<SyncStatus>> {
    const id = src.id + ':' + src.url;
    let text: string;
    try { text = fs.readFileSync(path.join(this.opts.guidesDir, path.basename(src.url)), 'utf8'); }
    catch (e) { return { status: 'failed', error: 'file not readable', found: 0, added: 0, changed: 0, removed: 0, failed: 1 }; }
    const hash = sha(text), old = this.ix.store.docs.get(id);
    if (old && old.hash === hash) { await this.ix.embedPending(); return { status: 'ok', error: undefined, found: 1, added: 0, changed: 0, removed: 0, failed: 0 }; }
    await this.ix.upsert({ id, sourceId: src.id, kind: 'local', url: src.url, title: src.name, hash, audience: src.audience, updatedAt: this.now().toISOString() }, text);
    return { status: 'ok', error: undefined, found: 1, added: old ? 0 : 1, changed: old ? 1 : 0, removed: 0, failed: 0 };
  }

  /** One pass over the due sources (never two passes at once). */
  async runDue(): Promise<void> {
    if (this.running) return; this.running = true;
    try { for (const s of this.due()) { try { await this.syncSource(s); } catch (e) { this.log('[Sync] ' + s.name + ' failed: ' + String((e as Error).message).slice(0, 120)); } } }
    finally { this.running = false; }
  }

  /** Background schedule: first pass 1 minute after start, then a check every 15 minutes (each source runs on its own frequency). */
  start(): void {
    const t1 = setTimeout(() => void this.runDue(), 60_000); (t1 as any).unref?.();
    const t2 = setInterval(() => void this.runDue(), 15 * 60_000); (t2 as any).unref?.();
  }
}
