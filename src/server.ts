/** Agent Suga web app: /healthz, the chat API (local RAG + local model, v0.3.0; hybrid retrieval + crawl diagnostics v0.4.0), the knowledge sync and the briefing schedule. */
import express from 'express';
import { loadConfig, configWarnings } from './config';
import { buildDeps } from './app';
import { startBriefingSchedule } from './scheduler';
import { mountChat } from './chatApi';
import { nyParts } from './time';

export const VERSION = '0.4.0';

export async function main(): Promise<void> {
  const cfg = loadConfig();
  for (const w of configWarnings(cfg)) console.warn('[Config] ' + w);
  const d = buildDeps(cfg);
  // v0.3.2: which settings file is used (config/agent-settings.json from GitHub, normally)
  console.log('[Settings] ' + (d.settingsFile.source === 'repository' ? 'config/agent-settings.json (from the repository)' : d.settingsFile.source === 'disk' ? 'agent-settings.json on the App Service disk (add config/agent-settings.json to the repository to manage it in Git)' : 'built-in defaults') + ' - agent name "' + d.settings().agentName + '".');
  if (d.settingsFile.problem) console.warn('[Settings] ' + d.settingsFile.problem);
  try { await d.store.ensure(); } catch (e) { console.error('[Store] Azure SQL not ready: ' + String((e as Error).message).slice(0, 120) + ' — briefings wait until it is.'); }
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', async (_req, res) => {
    let budget = null; try { budget = await d.budget.status(); } catch { budget = null; }
    res.setHeader('Cache-Control', 'no-store');
    const k = d.knowledge.counts(), s = d.settings();
    res.json({ ok: true, app: 'aps-agent-suga', version: VERSION, chat: cfg.chatOn && s.enabled, agentName: s.agentName, settings: d.settingsFile.source, briefing: cfg.briefing, budget,
      localModel: { configured: !!cfg.ollamaUrl, model: s.llm.model, embeddingModel: s.llm.embeddingModel },
      knowledge: { ...k, currentAcademicYear: s.retrieval.currentAcademicYear, pages: d.sync.pageCounts(), syncRunning: d.sync.isRunning,
        sources: Array.from(d.sync.status.values()).map((x) => ({ name: x.name, status: x.status, mode: x.mode, lastSync: x.lastSync, nextSync: x.nextSync, found: x.found, failed: x.failed, duplicates: x.duplicates, limitReached: x.limitReached })) } });
  });
  mountChat(app, d); // v0.2.0: chat questions from the Dashboard and the Parent Portal (signed, server-to-server)
  app.use((_req, res) => { res.status(404).json({ ok: false }); });
  app.listen(cfg.port, () => console.log('[Suga] Agent Suga v' + VERSION + ' listening on ' + cfg.port + ' — chat ' + (cfg.chatOn ? 'on, local model ' + d.settings().llm.model + (cfg.ollamaUrl ? '' : ' (OLLAMA_BASE_URL not set)') + ' (' + cfg.chatLimitStaff + ' questions a day for staff, ' + cfg.chatLimitParent + ' for parents)' : 'off') + ', briefing ' + cfg.briefing + ', cap $' + cfg.monthlyBudgetUsd + '/month.'));
  startBriefingSchedule(d);
  d.sync.start(); // v0.3.0: websites every 6 hours (per source), guides when they change — never during a chat
  // chat log kept 30 days (pilot review), then removed — checked every 6 hours
  const purge = () => { const cut = nyParts(new Date(Date.now() - 30 * 86_400_000)).date; void d.store.purgeChat(cut).then((n) => { if (n) console.log('[Chat] removed ' + n + ' chat log row(s) older than 30 days.'); }).catch(() => undefined); };
  setTimeout(purge, 60_000).unref?.(); setInterval(purge, 6 * 3_600_000).unref?.();
}

if (require.main === module) void main();
