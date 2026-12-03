/** Agent Suga web app: /healthz for App Service, and the daily briefing schedule. No page shows school data (phase 1). */
import express from 'express';
import { loadConfig, configWarnings } from './config';
import { buildDeps } from './app';
import { startBriefingSchedule } from './scheduler';
import { mountChat } from './chatApi';
import { nyParts } from './time';

export const VERSION = '0.2.0';

export async function main(): Promise<void> {
  const cfg = loadConfig();
  for (const w of configWarnings(cfg)) console.warn('[Config] ' + w);
  const d = buildDeps(cfg);
  try { await d.store.ensure(); } catch (e) { console.error('[Store] Azure SQL not ready: ' + String((e as Error).message).slice(0, 120) + ' — briefings wait until it is.'); }
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', async (_req, res) => {
    let budget = null; try { budget = await d.budget.status(); } catch { budget = null; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, app: 'aps-agent-suga', version: VERSION, chat: cfg.chatOn, briefing: cfg.briefing, budget });
  });
  mountChat(app, d); // v0.2.0: chat questions from the Dashboard and the Parent Portal (signed, server-to-server)
  app.use((_req, res) => { res.status(404).json({ ok: false }); });
  app.listen(cfg.port, () => console.log('[Suga] Agent Suga v' + VERSION + ' listening on ' + cfg.port + ' — chat ' + (cfg.chatOn ? 'on (' + cfg.chatLimitStaff + ' questions a day for staff, ' + cfg.chatLimitParent + ' for parents)' : 'off') + ', briefing ' + cfg.briefing + ', cap $' + cfg.monthlyBudgetUsd + '/month.'));
  startBriefingSchedule(d);
  // chat log kept 30 days (pilot review), then removed — checked every 6 hours
  const purge = () => { const cut = nyParts(new Date(Date.now() - 30 * 86_400_000)).date; void d.store.purgeChat(cut).then((n) => { if (n) console.log('[Chat] removed ' + n + ' chat log row(s) older than 30 days.'); }).catch(() => undefined); };
  setTimeout(purge, 60_000).unref?.(); setInterval(purge, 6 * 3_600_000).unref?.();
}

if (require.main === module) void main();
