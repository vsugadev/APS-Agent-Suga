/**
 * v0.3.0 — Agent settings (the "Admin → AI Agent" values). Kept in <knowledge base>/metadata/agent-settings.json; anything not
 * in the file uses the defaults below. Nothing here is secret (secrets stay in App Service settings / Key Vault).
 * The chat windows never hard-code the agent name: they show settings.agentName, and the texts use {name}.
 */
import * as fs from 'fs';
import * as path from 'path';

export type Lang = 'en' | 'ta';
export type Bi = { en: string; ta: string };
export interface SourceConfig {
  id: string; name: string; type: 'website' | 'local'; url: string; enabled: boolean;
  syncHours: number; maxDepth: number; maxPages: number; allowPaths: string[]; excludePaths: string[];
  audience: 'all' | 'staff' | 'parent';
  /** v0.4.0: more start pages, read the sitemap, how much this source counts in search (1 = normal) */
  startUrls?: string[]; useSitemap?: boolean; weight?: number;
}
/** v0.4.0 retrieval settings */
export interface RetrievalSettings { currentAcademicYear: string; maxContextChars: number; maxPerPage: number; queryExpansion: boolean; secondPass: boolean }
export interface LlmSettings {
  provider: 'ollama'; model: string; embeddingModel: string; temperature: number; maxTokens: number;
  topK: number; similarityThreshold: number; chunkSize: number; chunkOverlap: number;
}
/** v0.3.0 — Google review invitation shown in the chat after a few answers (once per chat). */
export interface ReviewSettings { enabled: boolean; url: string; afterAnswers: number; audience: 'parent' | 'all'; text: Bi; button: Bi }
export interface AgentSettings {
  enabled: boolean;
  agentName: string;
  languageMode: 'ask' | Lang;          // ask = English / தமிழ் buttons at the start of every chat
  greeting: Bi; fallback: Bi; noInfo: Bi; verifyStudent: Bi; staffStudent: Bi; studentSelf: Bi; languageSet: Bi; chooseLanguage: Bi;
  adminUpdateSaved: Bi; adminUpdateRefused: Bi;
  llm: LlmSettings;
  sources: SourceConfig[];
  review: ReviewSettings;
  retrieval: RetrievalSettings;
}

export const DEFAULT_SETTINGS: AgentSettings = {
  enabled: true,
  agentName: 'Ask Suga',
  languageMode: 'ask',
  greeting: {
    en: 'Vanakkam! Welcome to {name}.\n\nI can help you find information from Avvaiyar Padasalai, American Charitable Tamil Society and other approved sources.',
    ta: 'வணக்கம்! {name}-க்கு வரவேற்கிறோம்.\n\nஅவ்வையார் பாடசாலை, அமெரிக்கன் சாரிட்டபிள் தமிழ் சொசைட்டி மற்றும் அங்கீகரிக்கப்பட்ட பிற தகவல்களிலிருந்து உங்களுக்கு உதவ முடியும்.',
  },
  chooseLanguage: { en: 'How would you like me to respond?', ta: 'நான் எந்த மொழியில் பதில் சொல்ல வேண்டும்?' },
  languageSet: { en: 'I will respond in English. What would you like to know?', ta: 'நான் தமிழில் பதில் சொல்கிறேன். உங்களுக்கு என்ன தெரிய வேண்டும்?' },
  fallback: { en: 'Sorry, {name} cannot answer right now. Please try again later.', ta: 'மன்னிக்கவும், {name} இப்போது பதில் தர முடியவில்லை. சிறிது நேரம் கழித்து முயற்சிக்கவும்.' },
  noInfo: { en: "I couldn't find that in APS's approved information. Please contact the APS office for help.", ta: 'அந்தத் தகவல் APS-இன் அங்கீகரிக்கப்பட்ட தகவல்களில் இல்லை. உதவிக்கு APS அலுவலகத்தைத் தொடர்பு கொள்ளவும்.' },
  verifyStudent: {
    en: "To protect your student's information, I need to verify the student first.\n\nPlease provide the Student APS Email Address or APS ID.",
    ta: 'உங்கள் மாணவரின் தகவலைப் பாதுகாக்க, முதலில் மாணவரைச் சரிபார்க்க வேண்டும்.\n\nமாணவரின் APS மின்னஞ்சல் முகவரி அல்லது APS ID-ஐத் தரவும்.',
  },
  studentSelf: {
    en: 'Your own classes, attendance, homework and grades are on your Dashboard screens (Classes, Attendance, Examination). I answer general questions about APS here.',
    ta: 'உங்கள் வகுப்புகள், வருகை, வீட்டுப்பாடம், மதிப்பெண்கள் உங்கள் Dashboard திரைகளில் (Classes, Attendance, Examination) உள்ளன. இங்கு APS பற்றிய பொதுவான கேள்விகளுக்குப் பதில் தருகிறேன்.',
  },
  staffStudent: {
    en: "Student details are on your Dashboard screens (open the student's class). I don't answer student-specific questions here yet.",
    ta: 'மாணவர் விவரங்கள் உங்கள் Dashboard திரைகளில் உள்ளன (மாணவரின் வகுப்பைத் திறக்கவும்). இங்கு மாணவர் சார்ந்த கேள்விகளுக்கு இன்னும் பதில் தருவதில்லை.',
  },
  adminUpdateSaved: { en: 'Priority update saved. It is used for answers from now on.', ta: 'முன்னுரிமை அறிவிப்பு சேமிக்கப்பட்டது. இனி பதில்களில் இது பயன்படுத்தப்படும்.' },
  adminUpdateRefused: { en: 'Only APS administrators can add priority updates.', ta: 'APS நிர்வாகிகள் மட்டுமே முன்னுரிமை அறிவிப்புகளைச் சேர்க்க முடியும்.' },
  review: {
    enabled: true, url: 'https://g.page/r/CUwNOLbnb2InEAE/review', afterAnswers: 2, audience: 'parent',
    text: { en: 'Avvaiyar Padasalai America would love your feedback. Post a review to our profile.', ta: 'அவ்வையார் பாடசாலை அமெரிக்கா உங்கள் கருத்தை அறிய விரும்புகிறது. எங்கள் Google பக்கத்தில் ஒரு மதிப்பாய்வை இடுங்கள்.' },
    button: { en: 'Write a Google review', ta: 'Google மதிப்பாய்வு எழுதுங்கள்' },
  },
  retrieval: { currentAcademicYear: '2026-27', maxContextChars: 6000, maxPerPage: 3, queryExpansion: true, secondPass: true },
  llm: { provider: 'ollama', model: 'gemma3:4b', embeddingModel: 'bge-m3', temperature: 0.2, maxTokens: 500, topK: 8, similarityThreshold: 0.45, chunkSize: 1200, chunkOverlap: 150 },
  sources: [
    { id: 'aps-site', name: 'Avvaiyar Padasalai', type: 'website', url: 'https://www.avvaiyarpadasalai.org/', enabled: true, syncHours: 6, maxDepth: 4, maxPages: 300, allowPaths: [], excludePaths: ['/wp-admin', '/wp-login', '/cart', '/checkout', '/my-account'], audience: 'all',
      startUrls: ['https://www.avvaiyarpadasalai.org/ay.html', 'https://www.avvaiyarpadasalai.org/syllabus.html', 'https://www.avvaiyarpadasalai.org/calendar.html'], useSitemap: true, weight: 1 },
    { id: 'amchats-site', name: 'American Charitable Tamil Society', type: 'website', url: 'https://www.amchats.org/', enabled: true, syncHours: 6, maxDepth: 4, maxPages: 300, allowPaths: [], excludePaths: ['/wp-admin', '/wp-login', '/cart', '/checkout', '/my-account'], audience: 'all',
      startUrls: [], useSitemap: true, weight: 0.85 },
    { id: 'parent-guide', name: 'APS Parent Portal guide', type: 'local', url: 'parent-help.md', enabled: true, syncHours: 6, maxDepth: 0, maxPages: 1, allowPaths: [], excludePaths: [], audience: 'parent' },
    { id: 'staff-guide', name: 'APS Dashboard Help Guide', type: 'local', url: 'staff-help.md', enabled: true, syncHours: 6, maxDepth: 0, maxPages: 1, allowPaths: [], excludePaths: [], audience: 'staff' },
  ],
};

const num = (v: unknown, d: number, min: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : d; };
const str = (v: unknown, d: string, max = 2000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d);
const bi = (v: any, d: Bi): Bi => ({ en: str(v && v.en, d.en), ta: str(v && v.ta, d.ta) });
const paths = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.startsWith('/')).slice(0, 50) : []);

/** Merges a stored / edited object with the defaults and keeps every value within safe limits. */
export function normalizeSettings(raw: any): AgentSettings {
  const d = DEFAULT_SETTINGS, r = raw && typeof raw === 'object' ? raw : {}, l = r.llm || {};
  const srcIn: any[] = Array.isArray(r.sources) ? r.sources : d.sources;
  const sources: SourceConfig[] = [];
  for (const s of srcIn) {
    if (!s || typeof s !== 'object') continue;
    const type = s.type === 'local' ? 'local' : 'website';
    const url = String(s.url || '').trim();
    if (type === 'website' && !/^https:\/\/[^\s/]+/i.test(url)) continue;            // websites: https only
    if (type === 'local' && !/^[\w.-]+\.(md|txt|html?)$/i.test(url)) continue;         // local: a file name in the knowledge folder
    const id = String(s.id || '').replace(/[^\w-]/g, '').slice(0, 40) || 'src-' + sources.length;
    if (sources.some((x) => x.id === id)) continue;
    sources.push({ id, name: str(s.name, id, 80), type, url, enabled: s.enabled !== false,
      syncHours: num(s.syncHours, 6, 1, 168), maxDepth: num(s.maxDepth, 3, 0, 6), maxPages: num(s.maxPages, 300, 1, 2000),
      allowPaths: paths(s.allowPaths), excludePaths: paths(s.excludePaths), audience: s.audience === 'staff' || s.audience === 'parent' ? s.audience : 'all',
      ...(type === 'website' ? { startUrls: (Array.isArray(s.startUrls) ? s.startUrls : []).filter((u: unknown) => typeof u === 'string' && /^https:\/\/[^\s/]+/i.test(u)).slice(0, 50),
        useSitemap: s.useSitemap !== false, weight: num(s.weight, 1, 0.1, 2) } : {}) });
  }
  return {
    enabled: r.enabled !== false,
    agentName: str(r.agentName, d.agentName, 40),
    languageMode: r.languageMode === 'en' || r.languageMode === 'ta' ? r.languageMode : 'ask',
    greeting: bi(r.greeting, d.greeting), fallback: bi(r.fallback, d.fallback), noInfo: bi(r.noInfo, d.noInfo),
    verifyStudent: bi(r.verifyStudent, d.verifyStudent), staffStudent: bi(r.staffStudent, d.staffStudent), studentSelf: bi(r.studentSelf, d.studentSelf),
    languageSet: bi(r.languageSet, d.languageSet), chooseLanguage: bi(r.chooseLanguage, d.chooseLanguage),
    adminUpdateSaved: bi(r.adminUpdateSaved, d.adminUpdateSaved), adminUpdateRefused: bi(r.adminUpdateRefused, d.adminUpdateRefused),
    llm: { provider: 'ollama', model: str(l.model, d.llm.model, 80), embeddingModel: str(l.embeddingModel, d.llm.embeddingModel, 80),
      temperature: num(l.temperature, d.llm.temperature, 0, 1.5), maxTokens: num(l.maxTokens, d.llm.maxTokens, 50, 4000),
      topK: num(l.topK, d.llm.topK, 1, 20), similarityThreshold: num(l.similarityThreshold, d.llm.similarityThreshold, 0, 1),
      chunkSize: num(l.chunkSize, d.llm.chunkSize, 300, 6000), chunkOverlap: num(l.chunkOverlap, d.llm.chunkOverlap, 0, 1000) },
    sources,
    review: (() => {
      const v = r.review || {}, dv = d.review, url = String(v.url || '').trim();
      return { enabled: v.enabled !== false, url: /^https:\/\/[^\s"'<>]+$/i.test(url) ? url.slice(0, 500) : dv.url, afterAnswers: num(v.afterAnswers, dv.afterAnswers, 1, 20),
        audience: v.audience === 'all' ? 'all' : 'parent', text: bi(v.text, dv.text), button: bi(v.button, dv.button) };
    })(),
    retrieval: (() => {
      const v = r.retrieval || {}, dv = d.retrieval, y = String(v.currentAcademicYear || '').trim();
      return { currentAcademicYear: /^20\d{2}-\d{2}$/.test(y) ? y : dv.currentAcademicYear, maxContextChars: num(v.maxContextChars, dv.maxContextChars, 1500, 20000),
        maxPerPage: num(v.maxPerPage, dv.maxPerPage, 1, 10), queryExpansion: v.queryExpansion !== false, secondPass: v.secondPass !== false };
    })(),
  };
}

/** "2026-27" → "ay2026_27" (the academic-year token used by search) */
export const yearToken = (y: string) => { const m = /^(20\d{2})-(\d{2})$/.exec(y); return m ? 'ay' + m[1] + '_' + m[2] : ''; };

/** {name} → the configured agent name. */
export const text = (s: AgentSettings, b: Bi, lang: Lang) => b[lang].split('{name}').join(s.agentName);

/** v0.3.2: config/agent-settings.json in the repository (deployed with the code through GitHub) is THE settings file. */
export const REPO_SETTINGS = path.join(__dirname, '..', '..', '..', 'config', 'agent-settings.json');

export class SettingsFile {
  private cur: AgentSettings;
  /** Where the settings came from: 'repository', 'disk' (older setups), or 'defaults' (no file / unreadable file). */
  source: 'repository' | 'disk' | 'defaults' = 'defaults';
  problem = '';
  /** @param file the old place on the App Service disk; used only when the repository file is missing. */
  constructor(private file: string | null, private repoFile: string | null = null) { this.cur = this.read(); }
  private read(): AgentSettings {
    this.problem = '';
    for (const [f, src] of [[this.repoFile, 'repository'], [this.file, 'disk']] as const) {
      if (!f || !fs.existsSync(f)) continue;
      try { const s = normalizeSettings(JSON.parse(fs.readFileSync(f, 'utf8'))); this.source = src; return s; }
      catch (e) { this.problem = path.basename(f) + ' (' + src + ') is not valid JSON - defaults used: ' + String((e as Error).message).slice(0, 80); this.source = 'defaults'; return normalizeSettings({}); }
    }
    this.source = 'defaults';
    return normalizeSettings({});
  }
  get(): AgentSettings { return this.cur; }
  reload(): AgentSettings { this.cur = this.read(); return this.cur; }
  save(next: unknown): AgentSettings {
    const s = normalizeSettings(next);
    if (this.file) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s, null, 2)); fs.renameSync(tmp, this.file); }
    this.cur = s; return s;
  }
}
