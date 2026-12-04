/**
 * POST /api/chat — a chat question, sent server-to-server by the APS Dashboard (staff) or the APS Parent Portal (parents), never by
 * a browser. Each app signs with ITS OWN secret, and the secret decides what it may ask for:
 *   source "dashboard" — AGENT_SUGA_SECRET (the same secret as the Dashboard read API); the Dashboard sends the signed-in staff
 *                        member's e-mail, and Agent Suga still asks the Dashboard for their role;
 *   source "portal"    — AGENT_SUGA_PORTAL_SECRET; the Portal sends the signed-in parent, their household and their children.
 *   body { chat: 1, p, ts, nonce, sig }   sig = hex HMAC-SHA256(secret, "suga-chat." + ts + "." + nonce + "." + p)
 *   ts within 5 minutes, every nonce once, p ≤ 60 000 characters.
 * Answers { ok: true, result: { answer, remaining, status, agentName, language?, choices?, sources? } } or { ok: false, code }
 * (never a stack trace or a secret). v0.3.0: p.hello = true asks for the greeting + language choice; p.language = 'en' | 'ta'.
 * GET /api/agent/config — the public chat-window texts (agent name, greeting); nothing secret.
 */
import crypto from 'crypto';
import express, { type Express } from 'express';
import type { AssistDeps, AssistInput } from './assist';
import { assist } from './assist';

export const CHAT_WINDOW_MS = 5 * 60_000, CHAT_MAX_P = 60_000;
export function signChat(secret: string, ts: string, nonce: string, p: string): string {
  return crypto.createHmac('sha256', secret).update('suga-chat.' + ts + '.' + nonce + '.' + p).digest('hex');
}
export class Nonces {
  private seen = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  use(n: string): boolean { const t = this.now(); if (this.seen.size > 5000) for (const [k, at] of this.seen) if (t - at > CHAT_WINDOW_MS * 2) this.seen.delete(k); if (this.seen.has(n)) return false; this.seen.set(n, t); return true; }
}
type Answer = { status: number; body: Record<string, unknown>; why?: string };
const fail = (code: string, status = 400, why?: string): Answer => ({ status, body: { ok: false, code }, why });

export async function handleChat(d: AssistDeps, nonces: Nonces, body: any, now: () => number = Date.now): Promise<Answer> {
  if (!body || body.chat !== 1 || typeof body.p !== 'string' || typeof body.ts !== 'string' || typeof body.nonce !== 'string' || typeof body.sig !== 'string') return fail('BAD_REQUEST', 400, 'not a chat body');
  if (body.p.length > CHAT_MAX_P || !/^[0-9a-f]{64}$/.test(body.sig) || !/^[A-Za-z0-9-]{8,64}$/.test(body.nonce)) return fail('BAD_REQUEST', 400, 'size / signature / nonce format');
  let p: any; try { p = JSON.parse(body.p); } catch { return fail('BAD_REQUEST', 400, 'p is not JSON'); }
  if (!p || p.v !== 1 || (p.source !== 'dashboard' && p.source !== 'portal')) return fail('BAD_REQUEST', 400, 'version / source');
  const secret = p.source === 'portal' ? d.cfg.portalSecret : d.cfg.agentSecret;
  if (!secret || secret.length < 32) return fail('NOT_CONFIGURED', 503, p.source + ' secret not set');
  const want = Buffer.from(signChat(secret, body.ts, body.nonce, body.p), 'hex'), got = Buffer.from(body.sig, 'hex');
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return fail('BAD_SIGNATURE', 401);
  const ts = Number(body.ts);
  if (!Number.isFinite(ts) || Math.abs(now() - ts) > CHAT_WINDOW_MS) return fail('EXPIRED', 401);
  if (!nonces.use(body.nonce)) return fail('REPLAY', 401);
  const email = String(p.email || '').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('BAD_REQUEST', 400, 'e-mail');
  if (p.source === 'dashboard' && !d.cfg.allowedDomains.includes(email.split('@')[1])) return fail('BAD_REQUEST', 400, 'staff e-mail outside APS domains');
  const input: AssistInput = { source: p.source, email, firstName: p.firstName, language: p.language, question: p.question, history: p.history, hello: p.hello === true,
    portalRole: p.source === 'portal' && typeof p.portalRole === 'string' ? p.portalRole.slice(0, 30) : undefined,
    dashRole: p.source === 'dashboard' && typeof p.dashRole === 'string' ? p.dashRole.slice(0, 30) : undefined };
  const r = await assist(d, input);
  return { status: 200, body: { ok: true, result: r } };
}

export function mountChat(app: Express, d: AssistDeps, nonces = new Nonces()): void {
  app.post('/api/chat', express.json({ limit: '128kb' }), async (req, res) => {
    let a: Answer;
    try { a = await handleChat(d, nonces, req.body); } catch (e) { d.log('[Chat] request failed: ' + String((e as Error).message).slice(0, 120)); a = fail('ERROR', 500); }
    if (!a.body.ok) d.log('[Chat] request refused: ' + a.body.code + (a.why ? ' — ' + a.why : ''));
    res.setHeader('Cache-Control', 'no-store');
    res.status(a.status).json(a.body);
  });
  app.get('/api/agent/config', (_req, res) => {
    const s = d.settings();
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ ok: true, result: { enabled: s.enabled && d.cfg.chatOn, agentName: s.agentName, languageMode: s.languageMode } });
  });
}
