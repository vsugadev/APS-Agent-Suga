/**
 * v0.4.0 — retrieval for one question (used by the chat and by the Admin "/debug" and "/check-knowledge" commands, so what the
 * Admin sees is exactly what the chat uses).
 *   pass 1   Admin priority updates + the APS websites, hybrid search (keyword + semantic), query expansion, current academic year
 *   guides   (only when the websites have nothing) the bundled APS Dashboard / Parent Portal guides
 *   pass 2   (only when both found nothing) websites, then guides, with a lower threshold — search harder before "I don't know"
 */
import type { AgentSettings } from './settings';
import { yearToken } from './settings';
import type { KnowledgeStore, Hit, DocKind } from './kstore';
import type { LocalLlm } from './llm';
import { expandQuery } from './text';

export interface Retrieval {
  hits: Hit[]; pass: 'websites' | 'websites-relaxed' | 'guides' | 'guides-relaxed' | 'none';
  expanded: string[]; semantic: boolean; currentYear: string; ms: number;
}

export function searchOptions(s: AgentSettings, audience: 'staff' | 'parent') {
  const weights: Record<string, number> = {};
  for (const src of s.sources) weights[src.id] = src.weight ?? 1;
  return { topK: s.llm.topK, threshold: s.llm.similarityThreshold, audience, currentYear: yearToken(s.retrieval.currentAcademicYear),
    sourceWeights: weights, maxPerPage: s.retrieval.maxPerPage, maxChars: s.retrieval.maxContextChars };
}

export async function retrieve(knowledge: KnowledgeStore, llm: LocalLlm, s: AgentSettings, question: string, audience: 'staff' | 'parent', qvecIn?: Float32Array | null): Promise<Retrieval> {
  const t0 = Date.now();
  let qvec: Float32Array | null = qvecIn ?? null;
  if (qvecIn === undefined) { try { qvec = Float32Array.from((await llm.embed(s.llm.embeddingModel, [question]))[0]); } catch { qvec = null; } }
  const expanded = s.retrieval.queryExpansion ? expandQuery(question).added : [];
  const base = { ...searchOptions(s, audience), extraTerms: expanded };
  const run = (kinds: DocKind[], relaxed: boolean) => knowledge.search(question, qvec, s.llm.embeddingModel,
    relaxed ? { ...base, kinds, threshold: Math.max(0, base.threshold - 0.1), minKeyword: 0.12, minCoverage: 0.2 } : { ...base, kinds });
  // a clear match in the guides beats a weak (relaxed) match on the websites
  const plan: [DocKind[], boolean, Retrieval['pass']][] = [[['priority', 'website'], false, 'websites'], [['local'], false, 'guides']];
  if (s.retrieval.secondPass) plan.push([['priority', 'website'], true, 'websites-relaxed'], [['local'], true, 'guides-relaxed']);
  for (const [kinds, relaxed, pass] of plan) {
    const hits = run(kinds, relaxed);
    if (hits.length) return { hits, pass, expanded, semantic: !!qvec, currentYear: base.currentYear, ms: Date.now() - t0 };
  }
  return { hits: [], pass: 'none', expanded, semantic: !!qvec, currentYear: base.currentYear, ms: Date.now() - t0 };
}
