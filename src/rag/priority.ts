/**
 * v0.3.0 — Administrator Priority Updates: "--Update--Prompt-Ask-Sugadev: <text>" typed in the Dashboard chat by an APS Admin or
 * Super Admin (the Dashboard decides the role; never the browser). Saved as top-priority knowledge, indexed at once, and audited
 * in metadata/admin-updates.json (who, when, the update, status). Anthropic is not used.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Indexer } from './indexer';
import { sha } from './indexer';

export const UPDATE_PREFIX = /^\s*--\s*Update\s*--\s*Prompt\s*-\s*Ask\s*-\s*Sugadev\s*:\s*/i;
export interface UpdateAudit { at: string; by: string; text: string; status: 'SAVED' | 'REFUSED' | 'EMPTY'; docId?: string }

export class PriorityUpdates {
  audit: UpdateAudit[] = [];
  constructor(private ix: Indexer, private dir: string | null, private now: () => Date = () => new Date()) {
    if (dir) try { this.audit = JSON.parse(fs.readFileSync(path.join(dir, 'metadata/admin-updates.json'), 'utf8')); } catch { /* first start */ }
  }
  private record(a: UpdateAudit) {
    this.audit.push(a); if (this.audit.length > 2000) this.audit = this.audit.slice(-2000);
    if (!this.dir) return;
    const f = path.join(this.dir, 'metadata/admin-updates.json'); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', JSON.stringify(this.audit, null, 1)); fs.renameSync(f + '.tmp', f);
  }
  static extract(question: string): string | null { return UPDATE_PREFIX.test(question) ? question.replace(UPDATE_PREFIX, '').trim().slice(0, 4000) : null; }

  async add(text: string, by: string): Promise<UpdateAudit> {
    const at = this.now().toISOString();
    if (!text) { const a: UpdateAudit = { at, by, text: '', status: 'EMPTY' }; this.record(a); return a; }
    const docId = 'priority:' + at.replace(/\D/g, '') + '-' + sha(text).slice(0, 8);
    await this.ix.upsert({ id: docId, sourceId: 'priority', kind: 'priority', url: '', title: 'APS update (' + at.slice(0, 10) + ')', hash: sha(text), audience: 'all', updatedAt: at, by }, text);
    this.ix.store.save();
    const a: UpdateAudit = { at, by, text, status: 'SAVED', docId }; this.record(a); return a;
  }
  refused(by: string): void { this.record({ at: this.now().toISOString(), by, text: '', status: 'REFUSED' }); }
  list() { return Array.from(this.ix.store.docs.values()).filter((d) => d.kind === 'priority').sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)); }
}
