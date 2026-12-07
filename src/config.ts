/**
 * Agent Suga settings — all from App Service settings (secrets as Key Vault references). Nothing secret is ever logged.
 *
 *  DASHBOARD_URL            https://aps-dashboard-ap.azurewebsites.net (the Dashboard's signed read API: POST /api/agent)
 *  AGENT_SUGA_SECRET        Key Vault — the SAME value as the Dashboard's AGENT_SUGA_SECRET (≥ 32 characters)
 *  ANTHROPIC_API_KEY        Key Vault — optional; used ONLY by the daily briefing (off). Never by the chat (v0.3.0).
 *  OLLAMA_BASE_URL          v0.3.0 — the local open-source model server (Ollama) that answers every chat question
 *  OLLAMA_API_KEY           v0.3.0 — optional bearer key, when the Ollama host is behind a gateway that needs one
 *  KNOWLEDGE_BASE_PATH      v0.3.0 — local knowledge base folder (default /home/data/suga-knowledge on App Service, ./data/knowledge locally)
 *  SUGA_MODEL_SMALL         model for routine jobs (briefing, sorting)      default claude-haiku-4-5
 *  SUGA_MODEL_LARGE         model for analysis (later: Ask APS)            default claude-sonnet-4-5
 *  SUGA_PRICES              USD per million tokens, JSON {model: [input, output]} — CHECK against the Anthropic pricing page
 *  SUGA_MONTHLY_BUDGET_USD  hard monthly cap (default 25)
 *  SUGA_PILOT_EMAILS        the pilot staff (comma separated); the Dashboard decides each one's role
 *  SUGA_BRIEFING            off | preview | on   (default off since v0.2.0; preview = every briefing goes ONLY to SUGA_PREVIEW_TO)
 *  SUGA_CHAT                on | off (default on) — the chat in the Dashboard and the Parent Portal (v0.2.0)
 *  SUGA_CHAT_LIMIT_STAFF    questions per staff member per day (default 10)
 *  SUGA_CHAT_LIMIT_PARENT   questions per parent per day (default 5)
 *  AGENT_SUGA_PORTAL_SECRET Key Vault — shared ONLY with the Parent Portal (its chat requests are signed with it; ≥ 32 characters)
 *  SUGA_PREVIEW_TO          an APS address that receives the previews (e.g. admin@avvaiyarpadasalai.org)
 *  SUGA_BRIEFING_TIME       HH:MM in America/New_York (default 06:45)
 *  SUGA_BRIEFING_DAYS       days to send, e.g. "Mon,Tue,Wed,Thu,Fri,Sat,Sun" (default every day)
 *  SUGA_MAIL_FROM           donotreply@avvaiyarpadasalai.org
 *  GOOGLE_SERVICE_ACCOUNT_JSON  Key Vault — the Dashboard's service account (gmail.send by domain-wide delegation)
 *  SQL_SERVER / SQL_DATABASE   Azure SQL (managed identity); empty = memory store (local / tests)
 */
import * as path from 'path';

export interface SugaConfig {
  env: string;
  port: number;
  dashboardUrl: string;
  agentSecret: string;
  anthropicKey: string;
  modelSmall: string;
  modelLarge: string;
  prices: Record<string, [number, number]>;
  monthlyBudgetUsd: number;
  pilotEmails: string[];
  briefing: 'off' | 'preview' | 'on';
  chatOn: boolean;
  chatLimitStaff: number;
  chatLimitParent: number;
  portalSecret: string;
  previewTo: string;
  briefingTime: string;
  briefingDays: string[];
  mailFrom: string;
  serviceAccountJson: string;
  sqlServer: string;
  sqlDatabase: string;
  allowedDomains: string[];
  ollamaUrl: string;
  ollamaKey: string;
  knowledgeBasePath: string;
  /** v0.5.0 */ reviewGate: { enabled: boolean; url: string; version: string };
  otpEnabled: boolean;
  privilegedRoles: string[];
  teacherQuestions: boolean;            // v0.6.0 ASK_SUGA_TEACHER_QUESTIONS (default on): teachers may ask the weekly review + student summary for THEIR classes
}

/** Default prices (USD per million tokens, [input, output]) as known when this was written — confirm on the Anthropic
 *  pricing page and set SUGA_PRICES if they differ. A model with no price is refused (the cap could not be kept). */
export const DEFAULT_PRICES: Record<string, [number, number]> = {
  'claude-haiku-4-5': [1, 5],
  'claude-sonnet-4-5': [3, 15],
};
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SugaConfig {
  const list = (v: unknown) => String(v || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  let prices = { ...DEFAULT_PRICES };
  if (env.SUGA_PRICES) {
    try {
      const p = JSON.parse(String(env.SUGA_PRICES));
      for (const [m, v] of Object.entries(p || {})) if (Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0)) prices[m] = [Number(v[0]), Number(v[1])];
    } catch { /* reported by configWarnings */ }
  }
  const b = String(env.SUGA_BRIEFING || 'off').trim().toLowerCase();
  const lim = (v: unknown, d: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 200 ? n : d; };
  const time = String(env.SUGA_BRIEFING_TIME || '06:45').trim();
  const days = list(env.SUGA_BRIEFING_DAYS || DAYS.join(',')).map((d) => d.slice(0, 3)).map((d) => d.charAt(0).toUpperCase() + d.slice(1, 3).toLowerCase()).filter((d) => DAYS.includes(d));
  const budget = Number(env.SUGA_MONTHLY_BUDGET_USD);
  return {
    env: String(env.NODE_ENV || 'development'),
    port: Number(env.PORT) || 8080,
    dashboardUrl: String(env.DASHBOARD_URL || '').trim().replace(/\/+$/, ''),
    agentSecret: String(env.AGENT_SUGA_SECRET || '').trim(),
    anthropicKey: String(env.ANTHROPIC_API_KEY || '').trim(),
    modelSmall: String(env.SUGA_MODEL_SMALL || 'claude-haiku-4-5').trim(),
    modelLarge: String(env.SUGA_MODEL_LARGE || 'claude-sonnet-4-5').trim(),
    prices,
    monthlyBudgetUsd: Number.isFinite(budget) && budget >= 0 ? budget : 25,
    pilotEmails: list(env.SUGA_PILOT_EMAILS).map((e) => e.toLowerCase()).filter((e) => EMAIL_RE.test(e)),
    briefing: b === 'on' || b === 'preview' ? b : 'off',
    chatOn: String(env.SUGA_CHAT || 'on').trim().toLowerCase() !== 'off',
    chatLimitStaff: lim(env.SUGA_CHAT_LIMIT_STAFF, 10),
    chatLimitParent: lim(env.SUGA_CHAT_LIMIT_PARENT, 5),
    portalSecret: String(env.AGENT_SUGA_PORTAL_SECRET || '').trim(),
    previewTo: String(env.SUGA_PREVIEW_TO || '').trim().toLowerCase(),
    briefingTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '06:45',
    briefingDays: days.length ? days : DAYS.slice(),
    mailFrom: String(env.SUGA_MAIL_FROM || 'donotreply@avvaiyarpadasalai.org').trim().toLowerCase(),
    serviceAccountJson: String(env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim(),
    sqlServer: String(env.SQL_SERVER || '').trim().replace(/^tcp:/i, '').replace(/,1433$/, ''),
    sqlDatabase: String(env.SQL_DATABASE || '').trim(),
    allowedDomains: list(env.APS_ALLOWED_DOMAINS || 'avvaiyarpadasalai.org').map((d) => d.toLowerCase()),
    ollamaUrl: String(env.OLLAMA_BASE_URL || '').trim().replace(/\/+$/, ''),
    ollamaKey: String(env.OLLAMA_API_KEY || '').trim(),
    knowledgeBasePath: String(env.KNOWLEDGE_BASE_PATH || '').trim() || (env.WEBSITE_SITE_NAME ? '/home/data/suga-knowledge' : path.join(process.cwd(), 'data', 'knowledge')),
    // v0.5.0: the Google review step (every user) and the e-mail code for operational questions
    reviewGate: { enabled: String(env.ASK_SUGA_GOOGLE_REVIEW_ENABLED || 'true').trim().toLowerCase() !== 'false',
      url: /^https:\/\/[^\s"'<>]+$/.test(String(env.GOOGLE_REVIEW_URL || '').trim()) ? String(env.GOOGLE_REVIEW_URL).trim() : 'https://g.page/r/CUwNOLbnb2InEAE/review',
      version: String(env.GOOGLE_REVIEW_GATE_VERSION || '2026-12').trim().slice(0, 40) || '2026-12' },
    otpEnabled: String(env.ASK_SUGA_OTP_ENABLED || 'true').trim().toLowerCase() !== 'false',
    teacherQuestions: String(env.ASK_SUGA_TEACHER_QUESTIONS || 'on').trim().toLowerCase() !== 'off',
    privilegedRoles: list(env.ASK_SUGA_PRIVILEGED_ROLES || 'SUPER_ADMIN,ADMIN,BOD,HM,VP').map((r) => r.toUpperCase()).filter((r) => ['SUPER_ADMIN', 'ADMIN', 'BOD', 'HM', 'VP'].includes(r)),
  };
}

/** Problems with the settings, worded for the App Service log (never a value). */
export function configWarnings(c: SugaConfig, env: NodeJS.ProcessEnv = process.env): string[] {
  const w: string[] = [];
  if (!c.dashboardUrl || !/^https:\/\//.test(c.dashboardUrl) && c.env === 'production') w.push('DASHBOARD_URL not set (https) — briefings cannot read the Dashboard.');
  if (c.agentSecret.length < 32) w.push('AGENT_SUGA_SECRET missing or shorter than 32 characters — the Dashboard refuses every call.');
  if (!c.anthropicKey && c.briefing !== 'off') w.push('ANTHROPIC_API_KEY not set — briefings are skipped (the chat does not use it).');
  if (c.chatOn && !c.ollamaUrl) w.push('OLLAMA_BASE_URL not set — the chat shows its fallback message until the local model server is set.');
  if (env.SUGA_PRICES) { try { JSON.parse(String(env.SUGA_PRICES)); } catch { w.push('SUGA_PRICES is not valid JSON — default prices used.'); } }
  if (c.briefing !== 'off') for (const m of [c.modelSmall, c.modelLarge]) if (!c.prices[m]) w.push('No price for model ' + m + ' (SUGA_PRICES) — it will not be used, so the monthly cap can be kept.');
  if (c.briefing !== 'off' && !c.pilotEmails.length) w.push('SUGA_PILOT_EMAILS is empty — nobody gets a briefing.');
  if (c.chatOn && c.portalSecret.length < 32) w.push('AGENT_SUGA_PORTAL_SECRET missing or shorter than 32 characters — parents cannot use the chat (staff can).');
  if (c.briefing !== 'off' && !isAps(c.previewTo, c.allowedDomains) && c.briefing === 'preview') w.push('SUGA_PREVIEW_TO is not an APS address — previews are not sent.');
  for (const e of c.pilotEmails) if (!isAps(e, c.allowedDomains)) w.push('Pilot address outside APS domains ignored: ' + e.replace(/^(.).*(@.*)$/, '$1…$2'));
  if (c.otpEnabled && !c.serviceAccountJson) w.push('GOOGLE_SERVICE_ACCOUNT_JSON not set — Ask Suga cannot e-mail verification codes; questions that need the code will say the code could not be sent.');
  if (c.briefing !== 'off' && !c.serviceAccountJson) w.push('GOOGLE_SERVICE_ACCOUNT_JSON not set — briefings are stored but not emailed.');
  return w;
}

export function isAps(email: string, domains: string[]): boolean {
  const e = String(email || '').toLowerCase();
  return EMAIL_RE.test(e) && domains.includes(e.split('@')[1]);
}
