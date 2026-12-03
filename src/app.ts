/** Builds Agent Suga's parts from the settings (shared by the server and the command line). */
import type { SugaConfig } from './config';
import { SignedDashboard } from './dashboard';
import { AnthropicModel, AnthropicChat } from './model';
import { GmailMailer, MemoryMailer } from './mailer';
import { MemoryStore, MssqlStore, type SugaStore } from './store';
import { Budget } from './budget';
import type { BriefingDeps } from './briefing';
import type { ChatDeps } from './chat';

export function buildDeps(cfg: SugaConfig, log: (m: string) => void = console.log): BriefingDeps & ChatDeps {
  const store: SugaStore = cfg.sqlServer && cfg.sqlDatabase ? new MssqlStore(cfg.sqlServer, cfg.sqlDatabase) : new MemoryStore();
  return {
    cfg, store, log,
    dash: new SignedDashboard(cfg.dashboardUrl, cfg.agentSecret),
    model: new AnthropicModel(cfg.anthropicKey),
    chat: new AnthropicChat(cfg.anthropicKey),
    mail: cfg.serviceAccountJson ? new GmailMailer(cfg.mailFrom, cfg.serviceAccountJson) : new MemoryMailer(),
    budget: new Budget(store, cfg.prices, cfg.monthlyBudgetUsd),
    now: () => new Date(),
  };
}
