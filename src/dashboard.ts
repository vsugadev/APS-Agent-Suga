/**
 * How Agent Suga reads the APS Dashboard: the Dashboard's signed read API (POST /api/agent, Dashboard v0.37.0).
 * Every call names ONE staff member; the Dashboard decides that person's role and answers exactly what their own
 * browser would see. Only read functions exist on that API — Agent Suga cannot change Dashboard data.
 *
 *   body { suga: 1, p, ts, nonce, sig }   sig = hex HMAC-SHA256(AGENT_SUGA_SECRET, "suga." + ts + "." + nonce + "." + p)
 */
import crypto from 'crypto';

export type StaffRole = 'superadmin' | 'admin' | 'headmaster' | 'teacher' | 'vcfo_amchsts_bod' | 'none';
/** v0.5.0 (Dashboard v0.45.0): the role + Head Master / Vice Principal label + scope ('all' | 'assigned'). */
export interface StaffIdentity { role: StaffRole; label: string; scope: string }
export type CallResult = { value: unknown } | { error: string };

export interface DashboardPort {
  whoami(email: string): Promise<StaffRole>;
  identity?(email: string): Promise<StaffIdentity>;
  call(email: string, fn: string, args?: unknown[]): Promise<CallResult>;
  /** v0.2.0 (Dashboard v0.38.0): a STUDENT's own view of one read screen — only for a child the Parent Portal said belongs
   *  to the signed-in parent. The Dashboard checks the e-mail is a student and the screen is on its child list. */
  childCall(studentEmail: string, fn: string, args?: unknown[]): Promise<CallResult>;
}

export function signAgent(secret: string, ts: string, nonce: string, p: string): string {
  return crypto.createHmac('sha256', secret).update('suga.' + ts + '.' + nonce + '.' + p).digest('hex');
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

export class SignedDashboard implements DashboardPort {
  constructor(private url: string, private secret: string, private fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private now: () => number = Date.now, private timeoutMs = 60_000) {}

  private async post(payload: Record<string, unknown>): Promise<any> {
    if (!this.url || this.secret.length < 32) throw new Error('DASHBOARD_NOT_CONFIGURED');
    const p = JSON.stringify({ v: 1, ...payload }), ts = String(this.now()), nonce = crypto.randomUUID();
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.url + '/api/agent', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suga: 1, p, ts, nonce, sig: signAgent(this.secret, ts, nonce, p) }), signal: ctl.signal });
      let body: any = null; try { body = JSON.parse(await res.text()); } catch { body = null; }
      if (!body || body.ok !== true) throw new Error('DASHBOARD_' + String((body && body.code) || 'HTTP_' + res.status).replace(/[^A-Z0-9_]/gi, '').slice(0, 40));
      return body.result;
    } finally { clearTimeout(timer); }
  }
  async whoami(email: string): Promise<StaffRole> {
    const r = await this.post({ action: 'whoami', email });
    const role = String(r && r.role || 'none');
    return (['superadmin', 'admin', 'headmaster', 'teacher', 'vcfo_amchsts_bod'].includes(role) ? role : 'none') as StaffRole;
  }
  async identity(email: string): Promise<StaffIdentity> {
    const r = await this.post({ action: 'whoami', email });
    const role = String(r && r.role || 'none');
    return { role: (['superadmin', 'admin', 'headmaster', 'teacher', 'vcfo_amchsts_bod'].includes(role) ? role : 'none') as StaffRole, label: String(r && r.label || '').slice(0, 40), scope: r && r.scope === 'assigned' ? 'assigned' : 'all' };
  }
  async childCall(studentEmail: string, fn: string, args: unknown[] = []): Promise<CallResult> {
    try {
      const r = await this.post({ action: 'childCall', fn, args, studentEmail });
      return r && typeof r.error === 'string' ? { error: r.error } : { value: r ? r.value : null };
    } catch (e) { return { error: String((e as Error).message || e).slice(0, 120) }; }
  }
  async call(email: string, fn: string, args: unknown[] = []): Promise<CallResult> {
    try {
      const r = await this.post({ action: 'call', fn, args, email });
      return r && typeof r.error === 'string' ? { error: r.error } : { value: r ? r.value : null };
    } catch (e) { return { error: String((e as Error).message || e).slice(0, 120) }; }
  }
}

/** Tests / local runs: fixed answers per function (and per person when given). */
export class FixtureDashboard implements DashboardPort {
  calls: { email: string; fn: string; args: unknown[] }[] = [];
  constructor(private roles: Record<string, StaffRole>, private answers: Record<string, unknown | ((email: string) => unknown)>) {}
  async whoami(email: string): Promise<StaffRole> { return this.roles[email] || 'none'; }
  labels: Record<string, { label: string; scope: string }> = {};
  async identity(email: string): Promise<StaffIdentity> { const l = this.labels[email] || { label: '', scope: 'all' }; return { role: this.roles[email] || 'none', label: l.label, scope: l.scope }; }
  async childCall(studentEmail: string, fn: string, args: unknown[] = []): Promise<CallResult> { return this.call('child:' + studentEmail, fn, args); }
  async call(email: string, fn: string, args: unknown[] = []): Promise<CallResult> {
    this.calls.push({ email, fn, args });
    if (!(fn in this.answers)) return { error: 'NOT_ALLOWED' };
    const a = this.answers[fn];
    try { return { value: typeof a === 'function' ? (a as (e: string) => unknown)(email) : JSON.parse(JSON.stringify(a)) }; }
    catch (e) { return { error: String((e as Error).message) }; }
  }
}
