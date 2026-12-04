/**
 * v0.3.0 — the local, open-source model behind every chat answer (Ollama: https://ollama.com, MIT licence).
 *   OLLAMA_BASE_URL   e.g. http://localhost:11434 or the private address of the Ollama host
 *   OLLAMA_API_KEY    optional — sent as "Authorization: Bearer …" when the Ollama host sits behind a gateway that needs it
 * The model names come from the agent settings (llm.model, llm.embeddingModel), never from code.
 * There is NO fallback to a paid API: if Ollama fails, the caller shows the configured fallback message.
 */
export interface GenerateRequest { system: string; prompt: string; temperature: number; maxTokens: number }
export interface LocalLlm {
  generate(model: string, r: GenerateRequest): Promise<string>;
  embed(model: string, texts: string[]): Promise<number[][]>;
  /** Loads a model into memory without answering anything (wakes a scaled-to-zero Ollama host). Never throws. */
  warm(model: string, kind: 'chat' | 'embed'): Promise<void>;
}
type FetchLike = (url: string, init: any) => Promise<{ status: number; json(): Promise<any> }>;

export class OllamaLlm implements LocalLlm {
  constructor(private base: string, private key = '', private fetchImpl: FetchLike = fetch as any) { this.base = base.replace(/\/+$/, ''); }
  private async post(path: string, body: unknown, ms: number): Promise<any> {
    if (!this.base) throw new Error('OLLAMA_BASE_URL not set');
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.key) headers.Authorization = 'Bearer ' + this.key;
      const r = await this.fetchImpl(this.base + path, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal });
      if (r.status !== 200) throw new Error('Ollama ' + path + ' answered ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async generate(model: string, q: GenerateRequest): Promise<string> {
    const j = await this.post('/api/chat', { model, stream: false, messages: [{ role: 'system', content: q.system }, { role: 'user', content: q.prompt }],
      options: { temperature: q.temperature, num_predict: q.maxTokens } }, 120_000);
    const out = j && j.message && typeof j.message.content === 'string' ? j.message.content : '';
    return out.replace(/<think>[\s\S]*?<\/think>/g, '').trim(); // some open models print their reasoning first
  }
  async warm(model: string, kind: 'chat' | 'embed'): Promise<void> {
    // an empty request only loads the model (embedding models have no /api/generate)
    try { await this.post(kind === 'embed' ? '/api/embed' : '/api/generate', kind === 'embed' ? { model, input: [], keep_alive: '30m' } : { model, prompt: '', keep_alive: '30m' }, 240_000); } catch { /* best effort */ }
  }
  async embed(model: string, texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const j = await this.post('/api/embed', { model, input: texts }, 100_000); // v0.3.2: embed 100 s + answer 120 s < the 210 s the Dashboard / Portal wait
    if (!j || !Array.isArray(j.embeddings) || j.embeddings.length !== texts.length) throw new Error('Ollama embed: unexpected answer');
    return j.embeddings;
  }
}

/** Tests: a scripted model. Embeddings = bag of words hashed into 64 numbers (similar words → similar vectors). */
export class FakeLlm implements LocalLlm {
  prompts: GenerateRequest[] = []; embedCalls = 0; down = false; embedDown = false; warmed: string[] = [];
  async warm(model: string, _kind: 'chat' | 'embed'): Promise<void> { this.warmed.push(model); }
  constructor(public reply: (r: GenerateRequest) => string = () => 'OK') {}
  async generate(_m: string, r: GenerateRequest): Promise<string> { if (this.down) throw new Error('connect ECONNREFUSED'); this.prompts.push(r); return this.reply(r); }
  async embed(_m: string, texts: string[]): Promise<number[][]> {
    if (this.embedDown) throw new Error('connect ECONNREFUSED'); this.embedCalls++;
    return texts.map((t) => { const v = new Array(64).fill(0); for (const w of String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 2)) { let h = 0; for (const c of w) h = (h * 31 + c.charCodeAt(0)) >>> 0; v[h % 64] += 1; } return v; });
  }
}
