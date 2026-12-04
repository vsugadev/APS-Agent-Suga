/** v0.3.0 — turns a document's text into chunks + embeddings in the knowledge store. */
import crypto from 'crypto';
import type { LocalLlm } from './llm';
import type { AgentSettings } from './settings';
import { KnowledgeStore, chunkText, type Doc, type Chunk } from './kstore';

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class Indexer {
  constructor(public store: KnowledgeStore, private llm: LocalLlm, private settings: () => AgentSettings, private log: (m: string) => void = () => {}) {}

  /** Replaces a document's chunks. Embedding failures are not fatal: the chunks are kept (keyword search) and embedded later. */
  async upsert(doc: Doc, text: string): Promise<void> {
    const s = this.settings().llm;
    const parts = chunkText(text, s.chunkSize, s.chunkOverlap);
    const chunks: Chunk[] = parts.map((p, i) => ({ id: doc.id + '#' + i, docId: doc.id, heading: p.heading || doc.title, text: p.text }));
    this.store.put(doc, chunks);
    await this.embedPending(chunks);
  }

  /** Embeds chunks without a current embedding (batches of 16). Returns how many were embedded. */
  async embedPending(only?: Chunk[]): Promise<number> {
    const model = this.settings().llm.embeddingModel;
    const todo = (only || this.store.needsEmbedding(model)).filter((c) => !c.vec || c.model !== model);
    let n = 0;
    for (let i = 0; i < todo.length; i += 16) {
      const batch = todo.slice(i, i + 16);
      try {
        const vecs = await this.llm.embed(model, batch.map((c) => (c.heading ? c.heading + '\n' : '') + c.text));
        batch.forEach((c, j) => { c.vec = Float32Array.from(vecs[j]); c.model = model; }); n += batch.length;
      } catch (e) { this.log('[Index] embeddings not available (' + String((e as Error).message).slice(0, 80) + ') — keyword search until the next sync.'); break; }
    }
    return n;
  }
}
