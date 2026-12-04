/**
 * The local knowledge base: documents (web pages, guides, priority updates), their chunks and embeddings.
 * Files under KNOWLEDGE_BASE_PATH (default /home/data/suga-knowledge on App Service — /home survives restarts and deploys):
 *   metadata/documents.json        one entry per document (url, title, hash, ETag, crawl / index times, academic years, page text …)
 *   embeddings/chunks.json         chunk text + section + embedding (Float32, base64) + which embedding model made it
 * Writes go to a .tmp file first and are then renamed, so a crash never leaves half a file and the last good copy stays.
 * Student data is NEVER stored here (it is read live, after verification, from the authoritative systems).
 *
 * v0.4.0 hybrid search (replaces "cosine + 15 % word overlap"):
 *   keyword    BM25 over each chunk's words, with the page title + section heading counted twice (exact APS terms such as
 *              "AY26-27", "Nilai 5", "APS ID", "$150" are single tokens — see text.ts);
 *   semantic   cosine similarity of the embeddings (bge-m3) when available;
 *   boosts     words of the question in the page title / section heading, exact two-word phrases, the asked (or current) academic
 *              year (+) and pages only about past years (−), source weight, Admin priority updates;
 *   selection  up to topK chunks, at most maxPerPage per page, within a context budget, plus the next part of a split section.
 * Each hit keeps its score parts for the Admin debug view.
 */
import * as fs from 'fs';
import * as path from 'path';
import { tokens, academicYears } from './text';

export type DocKind = 'website' | 'local' | 'priority';
export interface Doc {
  id: string; sourceId: string; kind: DocKind; url: string; title: string; hash: string; audience: 'all' | 'staff' | 'parent';
  etag?: string; lastModified?: string; links?: string[]; updatedAt: string; by?: string;
  /** v0.4.0 */ sourceName?: string; canonical?: string; crawledAt?: string; indexedAt?: string; academicYears?: string[]; text?: string;
}
export interface Chunk { id: string; docId: string; heading: string; text: string; vec?: Float32Array; model?: string; part?: number }
export interface ScoreParts { semantic: number; keyword: number; title: number; phrase: number; year: number; weight: number }
export interface Hit { chunk: Chunk; doc: Doc; score: number; parts?: ScoreParts }
export interface SearchOptions {
  topK: number; threshold: number; audience: 'staff' | 'parent'; kinds?: DocKind[];
  /** words added by query expansion (lower weight) */ extraTerms?: string[];
  /** e.g. "ay2026_27" — pages about this year are preferred, pages only about past years pushed down */ currentYear?: string;
  sourceWeights?: Record<string, number>; maxPerPage?: number; maxChars?: number; minKeyword?: number; minCoverage?: number;
}

/** kept for older callers / tests: plain word list */
export const words = (s: string) => Array.from(new Set(tokens(s)));

/** v0.3 chunker kept for the bundled guides' tests; v0.4 uses chunker.ts */
export function chunkText(text: string, size: number, overlap: number): { heading: string; text: string }[] {
  const out: { heading: string; text: string }[] = [];
  let heading = '', buf = '';
  const flush = () => { const t = buf.trim(); if (!t) return; for (let i = 0; i < t.length; i += Math.max(1, size - overlap)) { out.push({ heading, text: t.slice(i, i + size) }); if (i + size >= t.length) break; } buf = ''; };
  for (const line of String(text).split(/\r?\n/)) { const m = /^#{1,4}\s+(.*)$/.exec(line); if (m) { flush(); heading = m[1].trim().slice(0, 200); continue; } buf += line + '\n'; if (buf.length > size * 3) flush(); }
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

type Posting = { chunk: Chunk; doc: Doc; tf: Map<string, number>; len: number; head: Set<string>; lower: string; years: string[] };

export class KnowledgeStore {
  docs = new Map<string, Doc>();
  chunks = new Map<string, Chunk[]>(); // docId → chunks
  private index: { postings: Posting[]; df: Map<string, number>; avg: number } | null = null;
  constructor(private dir: string | null) { this.load(); }

  private file(rel: string) { return path.join(this.dir as string, rel); }
  private load(): void {
    if (!this.dir) return;
    try { for (const d of JSON.parse(fs.readFileSync(this.file('metadata/documents.json'), 'utf8'))) this.docs.set(d.id, d); } catch { /* first start */ }
    try {
      for (const c of JSON.parse(fs.readFileSync(this.file('embeddings/chunks.json'), 'utf8'))) {
        if (!this.docs.has(c.docId)) continue;
        const list = this.chunks.get(c.docId) || []; list.push({ id: c.id, docId: c.docId, heading: c.heading, text: c.text, model: c.model, part: c.part, vec: c.v ? fromB64(c.v) : undefined }); this.chunks.set(c.docId, list);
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
    for (const list of this.chunks.values()) for (const c of list) all.push({ id: c.id, docId: c.docId, heading: c.heading, text: c.text, part: c.part, model: c.model, v: c.vec ? toB64(c.vec) : undefined });
    this.write('embeddings/chunks.json', all);
    this.write('metadata/documents.json', Array.from(this.docs.values()));
  }
  put(doc: Doc, chunks: Chunk[]): void { this.docs.set(doc.id, doc); this.chunks.set(doc.id, chunks); this.index = null; }
  remove(docId: string): void { this.docs.delete(docId); this.chunks.delete(docId); this.index = null; }
  /** call after changing chunk vectors / texts in place */ touch(): void { this.index = null; }
  docsOf(sourceId: string): Doc[] { return Array.from(this.docs.values()).filter((d) => d.sourceId === sourceId); }
  /** Chunks still without an embedding from `model` (new, failed earlier, or made by another model). */
  needsEmbedding(model: string): Chunk[] { const out: Chunk[] = []; for (const l of this.chunks.values()) for (const c of l) if (!c.vec || c.model !== model) out.push(c); return out; }
  counts() { let chunks = 0, embedded = 0; for (const l of this.chunks.values()) for (const c of l) { chunks++; if (c.vec) embedded++; } return { documents: this.docs.size, chunks, embedded }; }

  private build() {
    if (this.index) return this.index;
    const postings: Posting[] = [], df = new Map<string, number>(); let total = 0;
    for (const [docId, list] of this.chunks) {
      const doc = this.docs.get(docId); if (!doc) continue;
      for (const c of list) {
        const headToks = tokens(doc.title + ' ' + c.heading), body = tokens(c.text);
        const tf = new Map<string, number>();
        for (const t of body) tf.set(t, (tf.get(t) || 0) + 1);
        for (const t of headToks) tf.set(t, (tf.get(t) || 0) + 2);
        for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
        const len = body.length + 2 * headToks.length; total += len;
        const years = Array.from(new Set(academicYears(c.heading + ' ' + c.text).concat(doc.academicYears || academicYears(doc.title))));
        postings.push({ chunk: c, doc, tf, len, head: new Set(headToks), lower: (doc.title + ' ' + c.heading + ' ' + c.text).toLowerCase(), years });
      }
    }
    this.index = { postings, df, avg: postings.length ? total / postings.length : 1 };
    return this.index;
  }

  search(query: string, qvec: Float32Array | null, model: string, opts: SearchOptions): Hit[] {
    const ix = this.build();
    let base = Array.from(new Set(tokens(query))), extra = (opts.extraTerms || []).filter((t) => !base.includes(t));
    // a question none of whose words occur in the knowledge (e.g. written in Tamil, the pages in English): the expansion words
    // (from the Tamil trigger words) become the question words
    if (extra.length && !base.some((t) => ix.df.has(t))) { base = extra; extra = []; }
    const asked = academicYears(query), wantYear = asked[0] || opts.currentYear || '';
    const N = ix.postings.length || 1, k1 = 1.2, b = 0.75;
    const special = (t: string) => /\d/.test(t) || t.includes('_');
    const qTerms: [string, number][] = base.map((t) => [t, special(t) ? 1.6 : 1] as [string, number]).concat(extra.map((t) => [t, 0.4] as [string, number]));
    const bigrams: string[] = [];
    const qWords = String(query).toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter((w) => w.length > 1);
    for (let i = 0; i + 1 < qWords.length; i++) if (qWords[i].length > 2 || qWords[i + 1].length > 2) bigrams.push(qWords[i] + ' ' + qWords[i + 1]);

    const raw: { p: Posting; bm: number; sem: number; matched: number }[] = [];
    for (const p of ix.postings) {
      if (p.doc.audience !== 'all' && p.doc.audience !== opts.audience) continue;
      if (opts.kinds && !opts.kinds.includes(p.doc.kind)) continue;
      let bm = 0, matched = 0;
      for (const [t, w] of qTerms) {
        const f = p.tf.get(t); if (!f) continue;
        if (w >= 1) matched++;
        const n = ix.df.get(t) || 0, idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        bm += w * idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * p.len / ix.avg));
      }
      const sem = qvec && p.chunk.vec && p.chunk.model === model ? cosine(qvec, p.chunk.vec) : -1;
      if (bm > 0 || sem >= 0) raw.push({ p, bm, sem, matched });
    }
    const maxBm = Math.max(1e-9, ...raw.map((r) => r.bm));
    const hits: Hit[] = [];
    for (const r of raw) {
      const kw = r.bm / maxBm, coverage = base.length ? r.matched / base.length : 0;
      const semOk = r.sem >= opts.threshold, kwOk = r.matched > 0 && kw >= (opts.minKeyword ?? 0.25) && (coverage >= (opts.minCoverage ?? 0.34) || base.length <= 2 || kw >= 0.6);
      if (!semOk && !kwOk) continue;
      const titleHits = base.filter((t) => r.p.head.has(t)).length, title = base.length ? 0.15 * titleHits / base.length : 0;
      let phrase = 0; for (const bg of bigrams) if (r.p.lower.includes(bg)) phrase += 0.04; phrase = Math.min(0.12, phrase);
      let year = 0;
      if (wantYear && r.p.years.length) {
        if (r.p.years.includes(wantYear)) year = asked.length ? 0.15 : 0.08;
        else if (r.p.years.every((y) => y < wantYear) || asked.length) year = asked.length ? -0.3 : -0.25;
      }
      const weight = (opts.sourceWeights && opts.sourceWeights[r.p.doc.sourceId]) ?? 1;
      let score = (r.sem >= 0 ? 0.6 * Math.max(0, r.sem) + 0.4 * kw : 0.9 * kw) + title + phrase + year;
      if (r.p.doc.kind === 'priority') score += 0.2;
      score *= weight;
      if (score <= 0) continue;
      hits.push({ chunk: r.p.chunk, doc: r.p.doc, score, parts: { semantic: r.sem, keyword: kw, title, phrase, year, weight } });
    }
    hits.sort((a, b2) => b2.score - a.score || (String(b2.doc.crawledAt || b2.doc.updatedAt) > String(a.doc.crawledAt || a.doc.updatedAt) ? 1 : -1));
    // keep only hits reasonably close to the best one (a far weaker hit is noise, not evidence)
    const best = hits.length ? hits[0].score : 0;
    const out: Hit[] = [], perDoc = new Map<string, number>(); let chars = 0;
    const maxPer = opts.maxPerPage ?? 3, budget = opts.maxChars ?? 6000;
    for (const h of hits) {
      if (h.score < best * 0.45) break;
      const n = perDoc.get(h.doc.id) || 0; if (n >= maxPer) continue;
      if (out.length && chars + h.chunk.text.length > budget) continue;
      perDoc.set(h.doc.id, n + 1); out.push(h); chars += h.chunk.text.length;
      if (out.length >= opts.topK) break;
    }
    // a split section: add the next part of a chosen chunk when there is room (the answer often continues there)
    for (const h of out.slice()) {
      const list = this.chunks.get(h.doc.id) || [], i = list.indexOf(h.chunk), next = list[i + 1];
      if (next && next.heading === h.chunk.heading && (next.part || 0) > 0 && !out.some((o) => o.chunk === next) && chars + next.text.length <= budget && out.length < opts.topK + 2) {
        out.splice(out.indexOf(h) + 1, 0, { chunk: next, doc: h.doc, score: h.score * 0.9, parts: h.parts }); chars += next.text.length;
      }
    }
    // Admin priority updates are the newest official information: always first in the context
    return out.filter((h) => h.doc.kind === 'priority').concat(out.filter((h) => h.doc.kind !== 'priority'));
  }
}
