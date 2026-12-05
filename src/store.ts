/**
 * Agent Suga's own records (Azure SQL schema `suga`, created on first start; memory when SQL_SERVER is empty):
 *   suga.usage   one row per model call — month, job, model, tokens, USD (the monthly cap reads this)
 *   suga.output  what Agent Suga produced — job, person, day, subject, text, where it went (preview / person / not sent)
 *   suga.lease   one row per job per day, so a briefing is never sent twice (several instances, restarts)
 *   suga.run     one row per job run — counts and problems, never the data
 *   suga.chat    v0.2.0: one row per chat answer — who, which app, the question, the answer, the tools used, tokens; kept 30 days
 *                (for checking answers in the pilot), then removed. Also counts each person's questions per day (daily limit).
 *   suga.kv      v0.5.0: small server-side state by key — Google review status, e-mail code (hash only), verified role sessions
 *   suga.audit   v0.5.0: one row per privileged Ask Suga request — who, role, question category, data sources, scope, outcome
 *                (never the code, never student data)
 */
import type * as sqlTypes from 'mssql';

export interface UsageRow { month: string; job: string; model: string; inputTokens: number; outputTokens: number; usd: number; at: string }
export interface OutputRow { job: string; person: string; role: string; day: string; subject: string; text: string; deliveredTo: string; status: 'SENT' | 'PREVIEW_SENT' | 'STORED' | 'FAILED'; error?: string; at: string }
export interface RunRow { job: string; day: string; status: string; detail: string; at: string }
export interface AuditRow { at: string; email: string; role: string; category: string; sources: string; scope: string; status: string }
export interface ChatRow { day: string; source: 'dashboard' | 'portal'; person: string; role: string; question: string; answer: string; tools: string; status: 'ANSWERED' | 'LIMIT' | 'BUDGET' | 'REFUSED' | 'ERROR' | 'ADMIN'; at: string }

export interface SugaStore {
  ensure(): Promise<void>;
  usageTotal(month: string): Promise<number>;
  addUsage(u: UsageRow): Promise<void>;
  saveOutput(o: OutputRow): Promise<void>;
  outputsFor(day: string): Promise<OutputRow[]>;
  claimLease(name: string, key: string, holder: string): Promise<boolean>;
  logRun(r: RunRow): Promise<void>;
  chatCount(day: string, person: string): Promise<number>;
  addChat(c: ChatRow): Promise<void>;
  purgeChat(beforeDay: string): Promise<number>;
  /** v0.5.0 */ kvGet(key: string): Promise<string | null>;
  kvSet(key: string, value: string | null): Promise<void>;
  addAudit(a: AuditRow): Promise<void>;
}

export class MemoryStore implements SugaStore {
  usage: UsageRow[] = []; outputs: OutputRow[] = []; runs: RunRow[] = []; leases = new Map<string, string>();
  async ensure(): Promise<void> { /* nothing */ }
  async usageTotal(month: string): Promise<number> { return this.usage.filter((u) => u.month === month).reduce((s, u) => s + u.usd, 0); }
  async addUsage(u: UsageRow): Promise<void> { this.usage.push(u); }
  async saveOutput(o: OutputRow): Promise<void> { this.outputs.push(o); }
  async outputsFor(day: string): Promise<OutputRow[]> { return this.outputs.filter((o) => o.day === day); }
  async claimLease(name: string, key: string, holder: string): Promise<boolean> { const k = name + '|' + key; if (this.leases.has(k)) return false; this.leases.set(k, holder); return true; }
  async logRun(r: RunRow): Promise<void> { this.runs.push(r); }
  chats: ChatRow[] = [];
  async chatCount(day: string, person: string): Promise<number> { return this.chats.filter((c) => c.day === day && c.person === person && c.status === 'ANSWERED').length; }
  async addChat(c: ChatRow): Promise<void> { this.chats.push(c); }
  async purgeChat(beforeDay: string): Promise<number> { const n = this.chats.length; this.chats = this.chats.filter((c) => c.day >= beforeDay); return n - this.chats.length; }
  kv = new Map<string, string>(); audits: AuditRow[] = [];
  async kvGet(key: string): Promise<string | null> { return this.kv.has(key) ? this.kv.get(key)! : null; }
  async kvSet(key: string, value: string | null): Promise<void> { if (value === null) this.kv.delete(key); else this.kv.set(key, value); }
  async addAudit(a: AuditRow): Promise<void> { this.audits.push(a); }
}

export class MssqlStore implements SugaStore {
  private pool: Promise<sqlTypes.ConnectionPool> | null = null;
  constructor(private server: string, private database: string, private sql: typeof sqlTypes = require('mssql')) {}
  private connect(): Promise<sqlTypes.ConnectionPool> {
    if (!this.pool) {
      const p = new this.sql.ConnectionPool({ server: this.server, database: this.database, port: 1433,
        options: { encrypt: true, trustServerCertificate: false },
        authentication: { type: 'azure-active-directory-default', options: {} } as never,
        pool: { max: 3, min: 0, idleTimeoutMillis: 60_000 }, connectionTimeout: 60_000, requestTimeout: 30_000 } as sqlTypes.config);
      this.pool = p.connect().catch((e) => { this.pool = null; throw e; });
    }
    return this.pool;
  }
  async ensure(): Promise<void> {
    const pool = await this.connect();
    await pool.request().query(
      "IF SCHEMA_ID(N'suga') IS NULL EXEC(N'CREATE SCHEMA suga');" +
      "IF OBJECT_ID(N'suga.usage', N'U') IS NULL CREATE TABLE suga.usage (id BIGINT IDENTITY PRIMARY KEY, month CHAR(7) NOT NULL, job NVARCHAR(40) NOT NULL, model NVARCHAR(80) NOT NULL, input_tokens INT NOT NULL, output_tokens INT NOT NULL, usd DECIMAL(12,6) NOT NULL, at DATETIME2(3) NOT NULL);" +
      "IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_suga_usage_month') CREATE INDEX IX_suga_usage_month ON suga.usage (month);" +
      "IF OBJECT_ID(N'suga.output', N'U') IS NULL CREATE TABLE suga.output (id BIGINT IDENTITY PRIMARY KEY, job NVARCHAR(40) NOT NULL, person NVARCHAR(200) NOT NULL, role NVARCHAR(20) NOT NULL, day CHAR(10) NOT NULL, subject NVARCHAR(300) NOT NULL, body NVARCHAR(MAX) NOT NULL, delivered_to NVARCHAR(200) NOT NULL, status NVARCHAR(20) NOT NULL, error NVARCHAR(300) NULL, at DATETIME2(3) NOT NULL);" +
      "IF OBJECT_ID(N'suga.lease', N'U') IS NULL CREATE TABLE suga.lease (name NVARCHAR(60) NOT NULL, lease_key NVARCHAR(60) NOT NULL, holder NVARCHAR(100) NOT NULL, at DATETIME2(3) NOT NULL, CONSTRAINT PK_suga_lease PRIMARY KEY (name, lease_key));" +
      "IF OBJECT_ID(N'suga.run', N'U') IS NULL CREATE TABLE suga.run (id BIGINT IDENTITY PRIMARY KEY, job NVARCHAR(40) NOT NULL, day CHAR(10) NOT NULL, status NVARCHAR(20) NOT NULL, detail NVARCHAR(1000) NOT NULL, at DATETIME2(3) NOT NULL);" +
      "IF OBJECT_ID(N'suga.chat', N'U') IS NULL CREATE TABLE suga.chat (id BIGINT IDENTITY PRIMARY KEY, day CHAR(10) NOT NULL, source NVARCHAR(10) NOT NULL, person NVARCHAR(200) NOT NULL, role NVARCHAR(20) NOT NULL, question NVARCHAR(2000) NOT NULL, answer NVARCHAR(MAX) NOT NULL, tools NVARCHAR(500) NOT NULL, status NVARCHAR(10) NOT NULL, at DATETIME2(3) NOT NULL);" +
      "IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_suga_chat_day_person') CREATE INDEX IX_suga_chat_day_person ON suga.chat (day, person);" +
      "IF OBJECT_ID(N'suga.kv', N'U') IS NULL CREATE TABLE suga.kv (k NVARCHAR(250) NOT NULL PRIMARY KEY, v NVARCHAR(MAX) NOT NULL, at DATETIME2(3) NOT NULL);" +
      "IF OBJECT_ID(N'suga.audit', N'U') IS NULL CREATE TABLE suga.audit (id BIGINT IDENTITY PRIMARY KEY, at DATETIME2(3) NOT NULL, email NVARCHAR(200) NOT NULL, role NVARCHAR(40) NOT NULL, category NVARCHAR(40) NOT NULL, sources NVARCHAR(200) NOT NULL, scope NVARCHAR(40) NOT NULL, status NVARCHAR(30) NOT NULL);");
  }
  async usageTotal(month: string): Promise<number> {
    const r = await (await this.connect()).request().input('m', this.sql.Char(7), month).query('SELECT ISNULL(SUM(usd), 0) AS t FROM suga.usage WHERE month = @m;');
    return Number(r.recordset[0].t) || 0;
  }
  async addUsage(u: UsageRow): Promise<void> {
    await (await this.connect()).request().input('m', this.sql.Char(7), u.month).input('j', this.sql.NVarChar(40), u.job).input('mo', this.sql.NVarChar(80), u.model)
      .input('i', this.sql.Int, u.inputTokens).input('o', this.sql.Int, u.outputTokens).input('u', this.sql.Decimal(12, 6), u.usd).input('a', this.sql.DateTime2(3), new Date(u.at))
      .query('INSERT INTO suga.usage (month, job, model, input_tokens, output_tokens, usd, at) VALUES (@m, @j, @mo, @i, @o, @u, @a);');
  }
  async saveOutput(o: OutputRow): Promise<void> {
    await (await this.connect()).request().input('j', this.sql.NVarChar(40), o.job).input('p', this.sql.NVarChar(200), o.person).input('r', this.sql.NVarChar(20), o.role)
      .input('d', this.sql.Char(10), o.day).input('s', this.sql.NVarChar(300), o.subject.slice(0, 300)).input('b', this.sql.NVarChar(this.sql.MAX), o.text)
      .input('t', this.sql.NVarChar(200), o.deliveredTo).input('st', this.sql.NVarChar(20), o.status).input('e', this.sql.NVarChar(300), (o.error || '').slice(0, 300) || null).input('a', this.sql.DateTime2(3), new Date(o.at))
      .query('INSERT INTO suga.output (job, person, role, day, subject, body, delivered_to, status, error, at) VALUES (@j, @p, @r, @d, @s, @b, @t, @st, @e, @a);');
  }
  async outputsFor(day: string): Promise<OutputRow[]> {
    const r = await (await this.connect()).request().input('d', this.sql.Char(10), day).query('SELECT job, person, role, day, subject, body, delivered_to, status, error, at FROM suga.output WHERE day = @d ORDER BY id;');
    return r.recordset.map((x: any) => ({ job: x.job, person: x.person, role: x.role, day: x.day, subject: x.subject, text: x.body, deliveredTo: x.delivered_to, status: x.status, error: x.error || undefined, at: new Date(x.at).toISOString() }));
  }
  async claimLease(name: string, key: string, holder: string): Promise<boolean> {
    try {
      await (await this.connect()).request().input('n', this.sql.NVarChar(60), name).input('k', this.sql.NVarChar(60), key).input('h', this.sql.NVarChar(100), holder).input('a', this.sql.DateTime2(3), new Date())
        .query('INSERT INTO suga.lease (name, lease_key, holder, at) VALUES (@n, @k, @h, @a);');
      return true;
    } catch (e) { if (/PRIMARY KEY|duplicate key|2627/i.test(String((e as Error).message))) return false; throw e; }
  }
  async logRun(r: RunRow): Promise<void> {
    await (await this.connect()).request().input('j', this.sql.NVarChar(40), r.job).input('d', this.sql.Char(10), r.day).input('s', this.sql.NVarChar(20), r.status)
      .input('t', this.sql.NVarChar(1000), r.detail.slice(0, 1000)).input('a', this.sql.DateTime2(3), new Date(r.at))
      .query('INSERT INTO suga.run (job, day, status, detail, at) VALUES (@j, @d, @s, @t, @a);');
  }
  async chatCount(day: string, person: string): Promise<number> {
    const r = await (await this.connect()).request().input('d', this.sql.Char(10), day).input('p', this.sql.NVarChar(200), person)
      .query("SELECT COUNT(*) AS n FROM suga.chat WHERE day = @d AND person = @p AND status = N'ANSWERED';");
    return Number(r.recordset[0].n) || 0;
  }
  async addChat(c: ChatRow): Promise<void> {
    await (await this.connect()).request().input('d', this.sql.Char(10), c.day).input('s', this.sql.NVarChar(10), c.source).input('p', this.sql.NVarChar(200), c.person)
      .input('r', this.sql.NVarChar(20), c.role).input('q', this.sql.NVarChar(2000), c.question.slice(0, 2000)).input('a', this.sql.NVarChar(this.sql.MAX), c.answer)
      .input('t', this.sql.NVarChar(500), c.tools.slice(0, 500)).input('st', this.sql.NVarChar(10), c.status).input('at', this.sql.DateTime2(3), new Date(c.at))
      .query('INSERT INTO suga.chat (day, source, person, role, question, answer, tools, status, at) VALUES (@d, @s, @p, @r, @q, @a, @t, @st, @at);');
  }
  async purgeChat(beforeDay: string): Promise<number> {
    const r = await (await this.connect()).request().input('d', this.sql.Char(10), beforeDay).query('DELETE FROM suga.chat WHERE day < @d;');
    return Number(r.rowsAffected && r.rowsAffected[0]) || 0;
  }
  async kvGet(key: string): Promise<string | null> {
    const r = await (await this.connect()).request().input('k', this.sql.NVarChar(250), key).query('SELECT v FROM suga.kv WHERE k = @k;');
    return r.recordset.length ? String(r.recordset[0].v) : null;
  }
  async kvSet(key: string, value: string | null): Promise<void> {
    const q = (await this.connect()).request().input('k', this.sql.NVarChar(250), key);
    if (value === null) { await q.query('DELETE FROM suga.kv WHERE k = @k;'); return; }
    await q.input('v', this.sql.NVarChar(this.sql.MAX), value).input('at', this.sql.DateTime2(3), new Date())
      .query('MERGE suga.kv WITH (HOLDLOCK) AS t USING (SELECT @k AS k) AS s ON t.k = s.k WHEN MATCHED THEN UPDATE SET v = @v, at = @at WHEN NOT MATCHED THEN INSERT (k, v, at) VALUES (@k, @v, @at);');
  }
  async addAudit(a: AuditRow): Promise<void> {
    await (await this.connect()).request().input('at', this.sql.DateTime2(3), new Date(a.at)).input('e', this.sql.NVarChar(200), a.email).input('r', this.sql.NVarChar(40), a.role.slice(0, 40))
      .input('c', this.sql.NVarChar(40), a.category.slice(0, 40)).input('s', this.sql.NVarChar(200), a.sources.slice(0, 200)).input('sc', this.sql.NVarChar(40), a.scope.slice(0, 40)).input('st', this.sql.NVarChar(30), a.status.slice(0, 30))
      .query('INSERT INTO suga.audit (at, email, role, category, sources, scope, status) VALUES (@at, @e, @r, @c, @s, @sc, @st);');
  }
}
