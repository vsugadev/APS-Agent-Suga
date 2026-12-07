/** Builds Agent Suga's parts from the settings (shared by the server and the command line). */
import * as path from 'path';
import type { SugaConfig } from './config';
import { SignedDashboard } from './dashboard';
import { AnthropicModel } from './model';
import { GmailMailer, NoMailer } from './mailer';
import { MemoryStore, MssqlStore, type SugaStore } from './store';
import { Budget } from './budget';
import type { BriefingDeps } from './briefing';
import type { AssistDeps } from './assist';
import { OllamaLlm } from './rag/llm';
import { SettingsFile, REPO_SETTINGS } from './rag/settings';
import { KnowledgeStore } from './rag/kstore';
import { Indexer } from './rag/indexer';
import { PriorityUpdates } from './rag/priority';
import { KnowledgeSync } from './rag/sync';
import { KNOWLEDGE_DIR } from './knowledge';

export type AppDeps = BriefingDeps & AssistDeps & { settingsFile: SettingsFile; sync: KnowledgeSync; indexer: Indexer };

export function buildDeps(cfg: SugaConfig, log: (m: string) => void = console.log): AppDeps {
  const store: SugaStore = cfg.sqlServer && cfg.sqlDatabase ? new MssqlStore(cfg.sqlServer, cfg.sqlDatabase) : new MemoryStore();
  const kb = cfg.knowledgeBasePath;
  const settingsFile = new SettingsFile(path.join(kb, 'metadata', 'agent-settings.json'), REPO_SETTINGS); // v0.3.2: repository first
  const settings = () => settingsFile.get();
  const llm = new OllamaLlm(cfg.ollamaUrl, cfg.ollamaKey);
  const knowledge = new KnowledgeStore(kb);
  const indexer = new Indexer(knowledge, llm, settings, log);
  const now = () => new Date();
  return {
    cfg, store, log, now, settings, settingsFile, llm, knowledge, indexer,
    updates: new PriorityUpdates(indexer, kb, now),
    sync: new KnowledgeSync(indexer, settings, { dir: kb, guidesDir: KNOWLEDGE_DIR, log }),
    dash: new SignedDashboard(cfg.dashboardUrl, cfg.agentSecret),
    model: new AnthropicModel(cfg.anthropicKey), // daily briefing only (off by default); never used by the chat
    mail: cfg.serviceAccountJson ? new GmailMailer(cfg.mailFrom, cfg.serviceAccountJson) : new NoMailer(), // v0.6.0: never a silent "sent"
    budget: new Budget(store, cfg.prices, cfg.monthlyBudgetUsd),
  };
}
