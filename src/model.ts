/**
 * The model: Anthropic Messages API (plain HTTPS, no SDK). Agent Suga sends the job's instructions as the system prompt
 * and the school data as one clearly marked block in the user message; the model only writes text — it has no tools here,
 * so nothing written inside a ticket or an email can make it act.
 */
export interface ModelRequest { model: string; system: string; user: string; maxTokens: number; temperature?: number }
export interface ModelAnswer { text: string; inputTokens: number; outputTokens: number; model: string; stop: string }
export interface ModelPort { complete(req: ModelRequest): Promise<ModelAnswer> }

/* v0.2.0 — chat with tools (the model asks Agent Suga to run a read; Agent Suga runs it AS the signed-in person). */
export type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> } | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };
export interface Msg { role: 'user' | 'assistant'; content: string | Block[] }
export interface ToolDef { name: string; description: string; input_schema: Record<string, unknown> }
export interface ChatRequest { model: string; system: string; messages: Msg[]; tools: ToolDef[]; maxTokens: number }
export interface ChatAnswer { content: Block[]; stop: string; inputTokens: number; outputTokens: number }
export interface ChatModelPort { chat(req: ChatRequest): Promise<ChatAnswer> }

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';

export class AnthropicModel implements ModelPort {
  constructor(private apiKey: string, private fetchImpl: HttpFetch = fetch as unknown as HttpFetch, private timeoutMs = 90_000) {}
  async complete(req: ModelRequest): Promise<ModelAnswer> {
    if (!this.apiKey) throw new Error('MODEL_NOT_CONFIGURED');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(ANTHROPIC_URL, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, temperature: req.temperature ?? 0.2, system: req.system, messages: [{ role: 'user', content: req.user }] }),
      });
      const raw = await res.text(); let j: any = null; try { j = JSON.parse(raw); } catch { j = null; }
      if (res.status < 200 || res.status >= 300 || !j) throw new Error('MODEL_HTTP_' + res.status + (j && j.error && j.error.type ? ' ' + String(j.error.type).slice(0, 40) : ''));
      const text = (Array.isArray(j.content) ? j.content : []).filter((c: any) => c && c.type === 'text').map((c: any) => String(c.text)).join('\n').trim();
      return { text, inputTokens: Number(j.usage && j.usage.input_tokens) || 0, outputTokens: Number(j.usage && j.usage.output_tokens) || 0, model: String(j.model || req.model), stop: String(j.stop_reason || '') };
    } finally { clearTimeout(timer); }
  }
}

export class AnthropicChat implements ChatModelPort {
  constructor(private apiKey: string, private fetchImpl: HttpFetch = fetch as unknown as HttpFetch, private timeoutMs = 60_000) {}
  async chat(req: ChatRequest): Promise<ChatAnswer> {
    if (!this.apiKey) throw new Error('MODEL_NOT_CONFIGURED');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(ANTHROPIC_URL, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
        body: JSON.stringify({ model: req.model, max_tokens: req.maxTokens, temperature: 0.2, system: req.system, messages: req.messages, tools: req.tools }),
      });
      const raw = await res.text(); let j: any = null; try { j = JSON.parse(raw); } catch { j = null; }
      if (res.status < 200 || res.status >= 300 || !j) throw new Error('MODEL_HTTP_' + res.status + (j && j.error && j.error.type ? ' ' + String(j.error.type).slice(0, 40) : ''));
      const content: Block[] = (Array.isArray(j.content) ? j.content : []).filter((c: any) => c && (c.type === 'text' || c.type === 'tool_use'))
        .map((c: any) => (c.type === 'text' ? { type: 'text', text: String(c.text) } : { type: 'tool_use', id: String(c.id), name: String(c.name), input: c.input && typeof c.input === 'object' ? c.input : {} }));
      return { content, stop: String(j.stop_reason || ''), inputTokens: Number(j.usage && j.usage.input_tokens) || 0, outputTokens: Number(j.usage && j.usage.output_tokens) || 0 };
    } finally { clearTimeout(timer); }
  }
}

/** Tests: a scripted chat model — each call returns the next scripted answer (or a function of the request). */
export class FakeChat implements ChatModelPort {
  asked: ChatRequest[] = [];
  constructor(private script: ((req: ChatRequest, n: number) => Block[])[], private usage = { inputTokens: 2000, outputTokens: 200 }) {}
  async chat(req: ChatRequest): Promise<ChatAnswer> {
    const n = this.asked.length; this.asked.push(JSON.parse(JSON.stringify(req)));
    const f = this.script[Math.min(n, this.script.length - 1)];
    const content = f(req, n);
    return { content, stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', ...this.usage };
  }
}

/** Tests: answers from a function; records what it was asked. */
export class FakeModel implements ModelPort {
  asked: ModelRequest[] = [];
  constructor(private answer: (req: ModelRequest) => string = () => 'Briefing text', private usage = { inputTokens: 3000, outputTokens: 400 }) {}
  async complete(req: ModelRequest): Promise<ModelAnswer> { this.asked.push(req); return { text: this.answer(req), ...this.usage, model: req.model, stop: 'end_turn' }; }
}
