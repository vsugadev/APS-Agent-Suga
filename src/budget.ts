/**
 * The monthly spending cap (SUGA_MONTHLY_BUDGET_USD, default $25). Before every model call the WORST case of that call
 * (the whole prompt + the maximum answer) is priced; if it would take the month over the cap, the call is refused and the
 * job is skipped. After the call the real usage is recorded. Months follow America/New_York.
 */
import type { SugaStore } from './store';
import type { ModelPort, ModelRequest, ModelAnswer, ChatModelPort, ChatRequest, ChatAnswer } from './model';
import { nyParts } from './time';

export const BUDGET_EXCEEDED = 'BUDGET_EXCEEDED';
/** Rough tokens for a text (about 3.5 characters a token for English; Tamil and JSON use more, so this leans high). */
export function estimateTokens(text: string): number { return Math.ceil(String(text || '').length / 3) + 16; }
export function priceOf(prices: Record<string, [number, number]>, model: string, inputTokens: number, outputTokens: number): number {
  const p = prices[model];
  if (!p) throw new Error('NO_PRICE: ' + model);
  return (inputTokens * p[0] + outputTokens * p[1]) / 1_000_000;
}
export function monthKey(now: Date): string { const p = nyParts(now); return p.date.slice(0, 7); }

export class Budget {
  constructor(private store: SugaStore, private prices: Record<string, [number, number]>, private capUsd: number, private now: () => Date = () => new Date()) {}
  async spent(): Promise<number> { return this.store.usageTotal(monthKey(this.now())); }
  async status(): Promise<{ month: string; spentUsd: number; capUsd: number; leftUsd: number }> {
    const s = await this.spent(); return { month: monthKey(this.now()), spentUsd: s, capUsd: this.capUsd, leftUsd: Math.max(0, this.capUsd - s) };
  }
  /** The model call, only if its worst case fits under the cap. */
  async run(model: ModelPort, req: ModelRequest, job: string): Promise<ModelAnswer> {
    const worst = priceOf(this.prices, req.model, estimateTokens(req.system + req.user), req.maxTokens);
    const spent = await this.spent();
    if (spent + worst > this.capUsd) throw new Error(BUDGET_EXCEEDED + ': $' + spent.toFixed(2) + ' of $' + this.capUsd.toFixed(2) + ' used this month');
    const a = await model.complete(req);
    const usd = priceOf(this.prices, req.model, a.inputTokens, a.outputTokens);
    await this.store.addUsage({ month: monthKey(this.now()), job, model: req.model, inputTokens: a.inputTokens, outputTokens: a.outputTokens, usd, at: this.now().toISOString() });
    return a;
  }
  /** v0.2.0: one chat turn (with tools), only if its worst case fits under the cap. */
  async runChat(model: ChatModelPort, req: ChatRequest, job: string): Promise<ChatAnswer> {
    const worst = priceOf(this.prices, req.model, estimateTokens(req.system + JSON.stringify(req.messages) + JSON.stringify(req.tools)), req.maxTokens);
    const spent = await this.spent();
    if (spent + worst > this.capUsd) throw new Error(BUDGET_EXCEEDED + ': $' + spent.toFixed(2) + ' of $' + this.capUsd.toFixed(2) + ' used this month');
    const a = await model.chat(req);
    const usd = priceOf(this.prices, req.model, a.inputTokens, a.outputTokens);
    await this.store.addUsage({ month: monthKey(this.now()), job, model: req.model, inputTokens: a.inputTokens, outputTokens: a.outputTokens, usd, at: this.now().toISOString() });
    return a;
  }
}
