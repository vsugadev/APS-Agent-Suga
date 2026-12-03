/**
 * Runs the daily briefing once a day at SUGA_BRIEFING_TIME (America/New_York) on SUGA_BRIEFING_DAYS. A lease in the store
 * (suga.lease, one row per day) makes sure only one instance sends, once, even after a restart. People are done one at a
 * time; if the monthly cap is reached the rest are skipped and the run says so.
 */
import os from 'os';
import type { BriefingDeps } from './briefing';
import { runBriefing, mask } from './briefing';
import { isAps } from './config';
import { nyParts } from './time';
import { BUDGET_EXCEEDED } from './budget';

export async function briefingRound(d: BriefingDeps): Promise<{ day: string; sent: number; stored: number; skipped: number; failed: number; budgetStop: boolean; ran: boolean }> {
  const p = nyParts(d.now());
  const out = { day: p.date, sent: 0, stored: 0, skipped: 0, failed: 0, budgetStop: false, ran: false };
  if (!(await d.store.claimLease('briefing', p.date, os.hostname() + ':' + process.pid))) return out; // done already (this or another instance)
  out.ran = true;
  for (const email of d.cfg.pilotEmails) {
    if (!isAps(email, d.cfg.allowedDomains)) { out.skipped++; continue; }
    try {
      const r = await runBriefing(d, email);
      if (!r) out.skipped++; else if (r.status === 'FAILED') out.failed++; else if (r.status === 'STORED') out.stored++; else out.sent++;
    } catch (e) {
      const m = String((e as Error).message || e);
      if (m.startsWith(BUDGET_EXCEEDED)) { out.budgetStop = true; d.log('[Briefing] monthly cap reached — ' + m.slice(BUDGET_EXCEEDED.length + 2) + '; the remaining briefings are skipped today.'); break; }
      out.failed++; d.log('[Briefing] ' + mask(email) + ' failed: ' + m.slice(0, 120));
    }
  }
  const detail = 'sent ' + out.sent + ', stored ' + out.stored + ', skipped ' + out.skipped + ', failed ' + out.failed + (out.budgetStop ? ', stopped at the monthly cap' : '') + ' (mode ' + d.cfg.briefing + ')';
  await d.store.logRun({ job: 'briefing', day: p.date, status: out.failed || out.budgetStop ? 'PARTIAL' : 'OK', detail, at: d.now().toISOString() });
  d.log('[Briefing] ' + p.date + ': ' + detail + '.');
  return out;
}

export function startBriefingSchedule(d: BriefingDeps, everyMs = 60_000): NodeJS.Timeout {
  let busy = false;
  const t = setInterval(async () => {
    if (busy || d.cfg.briefing === 'off') return;
    const p = nyParts(d.now());
    if (!d.cfg.briefingDays.includes(p.day) || p.time < d.cfg.briefingTime) return;
    busy = true;
    try { await briefingRound(d); } catch (e) { d.log('[Briefing] round failed: ' + String((e as Error).message).slice(0, 120)); } finally { busy = false; }
  }, everyMs);
  t.unref?.();
  return t;
}
