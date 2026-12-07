/**
 * v0.5.0 — two server-side gates of Ask Suga (state in suga.kv; nothing trusted from the browser or the calling app beyond the signed e-mail):
 *
 * 1. Google review (every user, every role — ASK_SUGA_GOOGLE_REVIEW_ENABLED): after the language is chosen, a person whose review is not
 *    CONFIRMED for the current GOOGLE_REVIEW_GATE_VERSION cannot ask a question. "Yes, I submitted my review" records CONFIRMED (once);
 *    "Not yet" keeps the gate. A new gate version asks everyone again. Refresh, a new tab, a direct API call — all reach this check.
 * 2. E-mail code for privileged operational questions (Super Admin, Admin, BOD, Head Master, Vice Principal — ASK_SUGA_OTP_ENABLED):
 *    a 6-digit code to the person's own APS e-mail (the signed e-mail of the session, never one typed in); only its salted SHA-256 is
 *    kept; 10 minutes; 5 tries, then 15 minutes locked; at most 3 codes per 15 minutes. A correct code opens an 8-hour verified session
 *    with the role the Dashboard confirmed. Codes are never logged.
 */
import crypto from 'crypto';
import type { SugaStore } from './store';

export const OTP_TTL_MS = 10 * 60_000, OTP_MAX_TRIES = 5, OTP_LOCK_MS = 15 * 60_000, OTP_MAX_SENDS = 3, OTP_SEND_WINDOW_MS = 15 * 60_000, VERIFIED_MS = 8 * 3600_000;
export const REVIEW_YES = 'REVIEW_SUBMITTED', REVIEW_NOT_YET = 'REVIEW_NOT_YET', REVIEW_CONTINUE = 'REVIEW_CONTINUE';

const key = (kind: string, email: string) => kind + ':' + String(email || '').toLowerCase();
const json = <T>(s: string | null): T | null => { try { return s ? JSON.parse(s) as T : null; } catch { return null; } };

export interface ReviewState { status: 'CONFIRMED'; version: string; at: string }
export async function reviewConfirmed(store: SugaStore, email: string, version: string): Promise<boolean> {
  const r = json<ReviewState>(await store.kvGet(key('review', email)));
  return !!r && r.status === 'CONFIRMED' && r.version === version;
}
export async function confirmReview(store: SugaStore, email: string, version: string, now: Date): Promise<void> {
  await store.kvSet(key('review', email), JSON.stringify({ status: 'CONFIRMED', version, at: now.toISOString() }));
}

interface OtpState { hash: string; salt: string; exp: number; tries: number; lockedUntil: number; sends: number[]; pending: string }
export interface Verified { role: string; label: string; scope: string; exp: number }

const hashCode = (salt: string, code: string) => crypto.createHash('sha256').update(salt + ':' + code).digest('hex');

export async function verifiedSession(store: SugaStore, email: string, now: number): Promise<Verified | null> {
  const v = json<Verified>(await store.kvGet(key('verified', email)));
  return v && v.exp > now ? v : null;
}
export async function pendingOtp(store: SugaStore, email: string, now: number): Promise<boolean> {
  const o = json<OtpState>(await store.kvGet(key('otp', email)));
  return !!o && !!o.hash && o.exp + 3600_000 > now; // an expired code is still recognised ("expired") for an hour
}

/** Issues a code (rate-limited). Returns the code to e-mail, or why not. The code itself is never stored or logged. */
export async function issueOtp(store: SugaStore, email: string, pendingQuestion: string, now: number, rnd: () => number = () => crypto.randomInt(0, 1_000_000)): Promise<{ code?: string; refused?: 'LOCKED' | 'TOO_MANY' }> {
  const o = json<OtpState>(await store.kvGet(key('otp', email)));
  if (o && o.lockedUntil > now) return { refused: 'LOCKED' };
  const sends = (o ? o.sends : []).filter((t) => now - t < OTP_SEND_WINDOW_MS);
  if (sends.length >= OTP_MAX_SENDS) return { refused: 'TOO_MANY' };
  const code = String(rnd()).padStart(6, '0'), salt = crypto.randomBytes(12).toString('hex');
  await store.kvSet(key('otp', email), JSON.stringify({ hash: hashCode(salt, code), salt, exp: now + OTP_TTL_MS, tries: 0, lockedUntil: 0, sends: sends.concat([now]), pending: String(pendingQuestion || '').slice(0, 1000) } as OtpState));
  return { code };
}

/** Checks a typed code. OK → the pending question (asked before the code) is returned, the code is spent. */
export async function checkOtp(store: SugaStore, email: string, code: string, now: number): Promise<{ ok: true; pending: string } | { ok: false; why: 'NONE' | 'EXPIRED' | 'WRONG' | 'LOCKED'; left?: number }> {
  const o = json<OtpState>(await store.kvGet(key('otp', email)));
  if (!o || !o.hash) return { ok: false, why: 'NONE' };
  if (o.lockedUntil > now) return { ok: false, why: 'LOCKED' };
  if (o.exp <= now) { await store.kvSet(key('otp', email), JSON.stringify({ ...o, hash: '' })); return { ok: false, why: 'EXPIRED' }; }
  const good = crypto.timingSafeEqual(Buffer.from(hashCode(o.salt, String(code || '').trim())), Buffer.from(o.hash));
  if (good) { await store.kvSet(key('otp', email), JSON.stringify({ ...o, hash: '', pending: '' })); return { ok: true, pending: o.pending || '' }; }
  const tries = o.tries + 1;
  if (tries >= OTP_MAX_TRIES) { await store.kvSet(key('otp', email), JSON.stringify({ ...o, hash: '', tries, lockedUntil: now + OTP_LOCK_MS })); return { ok: false, why: 'LOCKED' }; }
  await store.kvSet(key('otp', email), JSON.stringify({ ...o, tries }));
  return { ok: false, why: 'WRONG', left: OTP_MAX_TRIES - tries };
}
export async function openVerified(store: SugaStore, email: string, v: Omit<Verified, 'exp'>, now: number): Promise<void> {
  await store.kvSet(key('verified', email), JSON.stringify({ ...v, exp: now + VERIFIED_MS }));
}
/** a•••@domain — the code e-mail address shown without revealing it in full */
export const maskEmail = (e: string) => { const [u, d] = String(e).split('@'); return (u ? u[0] : '') + '•••@' + (d || ''); };

/** The APS roles that may ask operational questions: SUPER_ADMIN, ADMIN, BOD, HM, VP (ASK_SUGA_PRIVILEGED_ROLES) → the Dashboard's roles. */
export function apsRoleOf(role: string, label: string): string {
  if (role === 'superadmin') return 'SUPER_ADMIN';
  if (role === 'admin') return 'ADMIN';
  if (role === 'vcfo_amchsts_bod') return 'BOD';
  if (role === 'headmaster') return /vice/i.test(label) ? 'VP' : 'HM';
  return role === 'teacher' ? 'TEACHER' : 'NONE';
}
export const ROLE_NAMES: Record<string, [string, string]> = {
  SUPER_ADMIN: ['Super Admin', 'சூப்பர் நிர்வாகி'], ADMIN: ['Admin', 'நிர்வாகி'], BOD: ['Board of Directors', 'இயக்குநர் குழு'],
  HM: ['Head Master', 'தலைமை ஆசிரியர்'], VP: ['Vice Principal', 'துணை முதல்வர்'], TEACHER: ['Teacher', 'ஆசிரியர்'],
};
