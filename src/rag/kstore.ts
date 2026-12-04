/**
 * v0.3.0 — the local knowledge base: documents (web pages, guides, priority updates), their chunks and embeddings.
 * Files under KNOWLEDGE_BASE_PATH (default /home/data/suga-knowledge on App Service — /home survives restarts and deploys):
 *   metadata/documents.json        one entry per document (url, title, hash, ETag, links, …)
 *   embeddings/chunks.json         chunk text + embedding (Float32, base64) + which embedding model made it
 * Writes go to a .tmp file first and are then renamed, so a crash never leaves half a file and the last good copy stays.
 * Student data is NEVER stored here (it is read live, after verification, from the authoritative systems).
 * Search: cosine similarity on the embeddings + a keyword score (works even when embeddings are unavailable); priority updates
 * are boosted so they win over older website text.
 */
import * as fs from 'fs';
import * as path from 'path';

export type DocKind = 'website' | 'local' | 'priority';
export interface Doc {
  id: string; sourceId: string; kind: DocKind; url: string; title: string; hash: string; audience: 'all' | 'staff' | 'parent';
  etag?: string; lastModified?: string; links?: string[]; updatedAt: string; by?: string;
}
export interface Chunk { id: string; docId: string; heading: string; text: string; vec?: Float32Array; model?: string }
export interface Hit { chunk: Chunk; doc: Doc; score: number }

const STOP = new Set(['the', 'and', 'for', 'how', 'what', 'when', 'where', 'can', 'does', 'with', 'from', 'this', 'that', 'are', 'you', 'your', 'have', 'who', 'why', 'not', 'into', 'about', 'which', 'will', 'there', 'their', 'them', 'they', 'is', 'to', 'of', 'in', 'on', 'my', 'it', 'or', 'be', 'by', 'at', 'as', 'me', 'do', 'an', 'aps']);
export const words = (s: string) => String(s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}\p{M}]+/u).filter((w) => w.length > 1 && !STOP.has(w));

/** Splits text into overlapping chunks, keeping each "## heading" with the text under it. */
export function chunkText(text: string, size: number, overlap: number): { heading: string; text: string }[] {
  const out: { heading: string; text: string }[] = [];
  let heading = '', buf = '';
  const flush = () => {
    const t = buf.trim(); if (!t) return;
    for (let i = 0; i < t.length; i += Math.max(1, size - overlap)) { out.push({ heading, text: t.slice(i, i + size) }); if (i + size >= t.length) break; }
    buf = '';
  };
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^#{1,4}\s+(.*)$/.exec(line);
    if (m) { flush(); heading = m[1].trim().slice(0, 200); continue; }
    buf += line + '\n';
    if (buf.length > size * 3) flush();
  }
  flush();
  return out;
}

function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? d / Math.sqrt(x * y) : 0;
}
const toB64 = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const fromB64 = (s: string) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

export class KnowledgeStore {
  docs = new Map<string, Doc>();
  chunks = new Map<string, Chunk[]>(); // docId → chunks
  constructor(private dir: string | null) { this.load(); }

  private file(rel: string) { return path.join(this.dir as string, rel); }
  private load(): void {
    if (!this.dir) return;
    try { for (const d of JSON.parse(fs.readFileSync(this.file('metadata/documents.json'), 'utf8'))) this.docs.set(d.id, d); } catch { /* first start */ }
    try {
      for (const c of JSON.parse(fs.readFileSync(this.file('embeddings/chunks.json'), 'utf8'))) {
        if (!this.docs.has(c.docId)) continue;
        const list = this.chunks.get(c.docId) || []; list.push({ id: c.id, docId: c.docId, heading: c.heading, text: c.text, model: c.model, vec: c.v ? fromB64(c.v) : undefined }); this.chunks.set(c.docId, list);
      }
    } catch { /* first start */ }
  }
  private write(rel: string, data: unknown): void {
    const f = this.file(rel); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f + '.tmp', JSON.stringify(data)); fs.renameSync(f + '.tmp', f);
  }
  save(): void {
    if (!this.dir) return;
    const all: unknown[] = [];
    for (const list of this.chunks.values()) for (const c of list) all.push({ id: c.id, docId: c.docId, heading: c.heading, text: c.text, model: c.model, v: c.vec ? toB64(c.vec) : undefined });
    this.write('embeddings/chunks.json', all);
    this.write('metadata/documents.json', Array.from(this.docs.values()));
  }
  put(doc: Doc, chunks: Chunk[]): void { this.docs.set(doc.id, doc); this.chunks.set(doc.id, chunks); }
  remove(docId: string): void { this.docs.delete(docId); this.chunks.delete(docId); }
  docsOf(sourceId: string): Doc[] { return Array.from(this.docs.values()).filter((d) => d.sourceId === sourceId); }
  /** Chunks still without an embedding from `model` (new, failed earlier, or made by another model). */
  needsEmbedding(model: string): Chunk[] { const out: Chunk[] = []; for (const l of this.chunks.values()) for (const c of l) if (!c.vec || c.model !== model) out.push(c); return out; }
  counts() { let chunks = 0, embedded = 0; for (const l of this.chunks.values()) for (const c of l) { chunks++; if (c.vec) embedded++; } return { documents: this.docs.size, chunks, embedded }; }

  search(query: string, qvec: Float32Array | null, model: string, opts: { topK: number; threshold: number; audience: 'staff' | 'parent'; kinds?: DocKind[] }): Hit[] {
    const q = Array.from(new Set(words(query)));
    const hits: Hit[] = [];
    for (const [docId, list] of this.chunks) {
      const doc = this.docs.get(docId); if (!doc) continue;
      if (doc.audience !== 'all' && doc.audience !== opts.audience) continue;
      if (opts.kinds && !opts.kinds.includes(doc.kind)) continue;
      for (const c of list) {
        const cw = words(c.heading + ' ' + c.text);
        let kw = 0; if (q.length) { const set = new Set(cw); kw = q.filter((w) => set.has(w)).length / q.length; }
        const sem = qvec && c.vec && c.model === model ? cosine(qvec, c.vec) : -1;
        // with embeddings: semantic score, nudged by keywords; without: keywords only (stricter: half the words must match)
        let score = sem >= 0 ? sem + 0.15 * kw : (kw >= 0.5 ? kw * 0.9 : 0);
        if (sem >= 0 && sem < opts.threshold && kw < 0.5) score = 0;
        if (doc.kind === 'priority' && score > 0) score += 0.2;
        if (score > 0) hits.push({ chunk: c, doc, score });
      }
    }
    hits.sort((a, b) => b.score - a.score || (b.doc.updatedAt > a.doc.updatedAt ? 1 : -1));
    const out: Hit[] = [], perDoc = new Map<string, number>();
    for (const h of hits) { const n = perDoc.get(h.doc.id) || 0; if (n >= 2) continue; perDoc.set(h.doc.id, n + 1); out.push(h); if (out.length >= opts.topK) break; }
    return out;
  }
}
