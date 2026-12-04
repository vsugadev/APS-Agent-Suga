/**
 * Turns a document's text into chunks + embeddings in the knowledge store.
 * v0.4.0: section-based chunks (chunker.ts); each chunk is embedded WITH its "Website / Page / Section / URL" lines, so the
 * embedding knows what the text is about; an unchanged chunk keeps its embedding (no new model call) when a page is re-indexed;
 * embedding failures are not fatal — the chunks are kept (keyword search) and embedded on the next sync or "/recrawl failed".
 */
import crypto from 'crypto';
import type { LocalLlm } from './llm';
import type { AgentSettings } from './settings';
import { KnowledgeStore, type Doc, type Chunk } from './kstore';
import { chunkSections, contextHeader } from './chunker';

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class Indexer {
  constructor(public store: KnowledgeStore, private llm: LocalLlm, private settings: () => AgentSettings, private log: (m: string) => void = () => {}) {}

  /** What the embedding model reads for a chunk. */
  embedInput(doc: Doc, c: Chunk): string {
    return contextHeader(doc.sourceName || doc.title, doc.title, c.heading, doc.kind === 'website' ? doc.url : '') + '\n\n' + c.text;
  }

  /** Replaces a document's chunks. Returns the number of chunks. */
  async upsert(doc: Doc, text: string): Promise<number> {
    const s = this.settings().llm;
    const parts = chunkSections(text, doc.title, s.chunkSize);
    const old = new Map<string, Chunk>();
    for (const c of this.store.chunks.get(doc.id) || []) if (c.vec) old.set(sha(this.embedInput(doc, c)) + '|' + c.model, c);
    const chunks: Chunk[] = parts.map((p, i) => ({ id: doc.id + '#' + i, docId: doc.id, heading: p.section || doc.title, text: p.text, part: p.part }));
    for (const c of chunks) { const prev = old.get(sha(this.embedInput(doc, c)) + '|' + s.embeddingModel); if (prev) { c.vec = prev.vec; c.model = prev.model; } }
    this.store.put({ ...doc, indexedAt: new Date().toISOString() }, chunks);
    await this.embedPending(chunks.filter((c) => !c.vec));
    return chunks.length;
  }

  /** Embeds chunks without a current embedding (batches of 16). Returns how many were embedded. */
  async embedPending(only?: Chunk[]): Promise<number> {
    const model = this.settings().llm.embeddingModel;
    const todo = (only || this.store.needsEmbedding(model)).filter((c) => !c.vec || c.model !== model);
    let n = 0;
    for (let i = 0; i < todo.length; i += 16) {
      const batch = todo.slice(i, i + 16);
      try {
        const vecs = await this.llm.embed(model, batch.map((c) => { const d = this.store.docs.get(c.docId); return d ? this.embedInput(d, c) : (c.heading ? c.heading + '\n' : '') + c.text; }));
        batch.forEach((c, j) => { c.vec = Float32Array.from(vecs[j]); c.model = model; }); n += batch.length;
      } catch (e) { this.log('[Index] embeddings not available (' + String((e as Error).message).slice(0, 80) + ') — keyword search until the next sync.'); break; }
    }
    if (n) this.store.touch();
    return n;
  }
}
