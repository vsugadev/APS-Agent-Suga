# Agent Suga — set-up (one time)

Order: Dashboard first (it must offer the read API), then Agent Suga.

## 1. Secrets (Key Vault `kv-apsdashboardapu7zau2j`)

1. **AGENT-SUGA-SECRET** — a new random value of at least 32 characters, from a secure generator (Windows PowerShell:
   `$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)`).
   The Dashboard and Agent Suga use the same value.
2. **AGENT-SUGA-PORTAL-SECRET** — a second random value made the same way. Only the Parent Portal and Agent Suga have it (parents' chat
   requests are signed with it; it can never speak for staff).
3. **ANTHROPIC-API-KEY** — from console.anthropic.com, on an account owned by APS. In the Anthropic console also set a
   **monthly spend limit of $25** — a second guard behind Agent Suga's own cap.
4. The existing **GOOGLE-SERVICE-ACCOUNT-JSON** is reused (only needed if the daily briefing is switched on).

## 2. Dashboard (v0.37.0)

App settings (Dashboard v0.38.0):
- `AGENT_SUGA_SECRET` = `@Microsoft.KeyVault(VaultName=kv-apsdashboardapu7zau2j;SecretName=AGENT-SUGA-SECRET)`
- `AGENT_SUGA_URL` = `https://aps-agent-suga-hdf7cxdtg7hyejay.eastus-01.azurewebsites.net`
→ Apply. The **Ask Agent Suga** button then appears for Admin, Head Master / VP and teachers (never students). Without both settings
the button does not appear and the read API answers NOT_CONFIGURED.

## 2b. Parent Portal (v0.24.0)

App settings: `AGENT_SUGA_URL` = `https://aps-agent-suga-hdf7cxdtg7hyejay.eastus-01.azurewebsites.net`, `AGENT_SUGA_PORTAL_SECRET` = Key Vault reference to
**AGENT-SUGA-PORTAL-SECRET** → Apply. Signed-in parents then see **Agent Suga-விடம் கேளுங்கள்** (bottom right).

## 3. Agent Suga web app

1. Azure portal → the existing App Service plan → **Create web app** `aps-agent-suga` (Linux, Node 24 LTS, same plan and
   region as the Dashboard — no new compute cost). Turn on **system-assigned managed identity**, and **Always On**
   (Configuration → General settings): without it the app sleeps and the 06:45 briefing never runs.
2. Key Vault → Access (RBAC): give the new identity **Key Vault Secrets User**.
3. Azure SQL: let the identity in (Query editor, as the Entra admin):
   ```sql
   CREATE USER [aps-agent-suga] FROM EXTERNAL PROVIDER;
   CREATE SCHEMA suga AUTHORIZATION [aps-agent-suga];
   GRANT CREATE TABLE TO [aps-agent-suga];
   ```
   (Agent Suga creates its four tables in `suga` on first start. It has no rights on the Dashboard's or Portal's tables.)
4. App settings (Configuration → Application settings):

   | Name | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DASHBOARD_URL` | `https://aps-dashboard-ap.azurewebsites.net` |
   | `AGENT_SUGA_SECRET` | Key Vault reference (same secret as the Dashboard) |
   | `ANTHROPIC_API_KEY` | Key Vault reference |
   | `GOOGLE_SERVICE_ACCOUNT_JSON` | Key Vault reference (same as the Dashboard) |
   | `SQL_SERVER` / `SQL_DATABASE` | same as the Dashboard |
   | `AGENT_SUGA_PORTAL_SECRET` | Key Vault reference (AGENT-SUGA-PORTAL-SECRET) |
   | `SUGA_CHAT_LIMIT_STAFF` / `SUGA_CHAT_LIMIT_PARENT` | `10` / `5` (questions per person per day) |
   | `SUGA_BRIEFING` | `off` (the chat does not need it) |
   | `SUGA_MONTHLY_BUDGET_USD` | `25` |
   | `SUGA_PRICES` | check the Anthropic pricing page; e.g. `{"claude-haiku-4-5":[1,5],"claude-sonnet-4-5":[3,15]}` |

5. GitHub: new repository for this folder; the same OIDC identity `id-aps-github` gets a federated credential for this repository's
   `production` environment and **Website Contributor** on `aps-agent-suga`; secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
   `AZURE_SUBSCRIPTION_ID`, variable `AZURE_WEBAPP_NAME` = `aps-agent-suga`. Copy `docs/azure-deploy.yml.txt` to `.github/workflows/azure-deploy.yml` (the same file; kept in `docs` because that folder could not be written remotely), then push → it deploys.

## 3b. Ask Suga v0.3.0 — local model and knowledge base

1. **Ollama** (open source) must be reachable from Agent Suga. Where it runs is still to be decided (`docs/DEVELOPMENT_PLAN.md`,
   "Hosting the local model"). On that machine: install Ollama, then
   ```
   ollama pull gemma3:4b     # answers (setting llm.model)
   ollama pull bge-m3        # multilingual embeddings, English + Tamil (setting llm.embeddingModel)
   ```
   Check Tamil answers with a few real questions before choosing the model for good; both names are settings.
2. Agent Suga app settings: `OLLAMA_BASE_URL` (e.g. `http://10.0.0.4:11434` on a private network) and, only if the Ollama host is
   behind a gateway that needs one, `OLLAMA_API_KEY` (Key Vault reference). Never expose Ollama to the internet without
   protection.
3. Knowledge base: nothing to do — `/home/data/suga-knowledge` is created on first start (App Service `/home` survives restarts and
   deploys). The first crawl starts one minute after start; `/healthz` → `knowledge.sources` shows each site's last / next sync.
4. `ANTHROPIC_API_KEY` is no longer needed for the chat (only for the daily briefing, which is off).
5. Settings: `config/agent-settings.json` in the repository (v0.3.2) — edit, commit, push. `/healthz` → `"settings":"repository"` confirms it
   is used. The deploy workflow must include the `config` folder (docs/azure-deploy.yml.txt → .github/workflows/azure-deploy.yml).

## 3c. Ask Suga v0.4.0 — website knowledge pipeline (nothing new to set up)

- No new app setting or secret. Deploy as usual (GitHub Actions); the `config` folder now also carries `knowledge-checks.json`.
- After the deploy the first crawl starts within a minute and reads every page again in full (pages indexed by v0.3 are
  re-indexed with the new extraction and chunks). It takes a few minutes; embeddings need Ollama (it wakes from zero first).
- Each new school year: set `retrieval.currentAcademicYear` in `config/agent-settings.json` (e.g. `"2027-28"`), update the expected
  values in `config/knowledge-checks.json`, push, then `/recrawl full` in the Dashboard chat as Admin.
- Check: Dashboard as Admin → Ask Suga → `/crawl-report` (pages by status, failed pages, sitemaps), `/check-knowledge` (all PASS),
  `/debug What are the class timings?` (ay.html first). Or run `docs/ask-suga-round.ps1`. Details: `docs/KNOWLEDGE_PIPELINE.md`.

## 3d. Ask Suga v0.5.0 — Google review step + operational answers (Dashboard v0.45.0, Parent Portal v0.26.0)

App settings on the Agent Suga web app (all optional — these are the defaults):

| Setting | Default | What it does |
|---|---|---|
| `ASK_SUGA_GOOGLE_REVIEW_ENABLED` | `true` | After the language is chosen, EVERY user (staff and parents) must confirm "Yes, I submitted my review" before asking. Stored in `suga.kv`, so refresh / new tab / direct calls cannot skip it. `false` = off |
| `GOOGLE_REVIEW_URL` | `https://g.page/r/CUwNOLbnb2InEAE/review` | The official APS Google review link |
| `GOOGLE_REVIEW_GATE_VERSION` | `2026-12` | Change it (e.g. `2027-06`) to ask everyone again |
| `ASK_SUGA_PRIVILEGED_ROLES` | `SUPER_ADMIN,ADMIN,BOD,HM,VP` | Who may ask operational questions (Dashboard staff only; the Dashboard decides the role) |
| `ASK_SUGA_OTP_ENABLED` | `true` | A 6-digit code to the person's own APS e-mail before operational answers (10 min, 5 tries, 15 min lock, 3 codes / 15 min; 8-hour verified session). Needs `GOOGLE_SERVICE_ACCOUNT_JSON` (gmail.send) |

Operational questions ("How was today's class?", "Which students missed more than 4 classes?", "Is any teacher not attending classes this
week?", "Give status on this week's 13 classes", "Show Google Classroom activity", "Any major problems?", "How can I improve my class?")
are answered from the Dashboard AS THAT PERSON (Dashboard v0.45.0 `getAttendanceInsights` + `getAssignmentHealthCard`): a limited Head
Master / VP sees only their class groups. The answer is built by code from those numbers (never by the model) and every privileged request
is written to `suga.audit` (role, category, data sources, scope, outcome — never the code, never the question text or student data).

Order: deploy Dashboard v0.45.0 first (BOD on the agent API, the insights read, the review buttons in the chat window), then Parent Portal
v0.26.0 (review buttons for parents), then Agent Suga v0.5.0 (the gate turns on with it).

## 4. Check (chat)

- v0.3.0: open the chat → greeting + **English / தமிழ்** → ask "When does enrollment start?" → an answer with "Source: …".
  "What is my kid's attendance?" → "verify the student first" (no data). As Admin in the Dashboard:
  `--Update--Prompt-Ask-Sugadev: <text>` → "Priority update saved".


- `https://aps-agent-suga-hdf7cxdtg7hyejay.eastus-01.azurewebsites.net/healthz` → `{"ok":true,…,"chat":true,…}`; log: `Agent Suga v0.2.0 listening … chat on (10 … 5 …)`.
- Dashboard: sign in as a teacher → **Ask Agent Suga** (bottom right) → ask "Which classes do I teach?".
- Parent Portal: sign in as a parent → **Agent Suga-விடம் கேளுங்கள்** → ask about the child's class time.
- A refused request shows in the Agent Suga log as `[Chat] request refused: <code>` (BAD_SIGNATURE = the secrets differ).

## 4b. Check (daily briefing, only if switched on)

- `https://aps-agent-suga-hdf7cxdtg7hyejay.eastus-01.azurewebsites.net/healthz` → `{"ok":true,…,"briefing":"preview","budget":{…}}`.
- Log: `[Suga] Agent Suga v0.1.0 listening … briefing preview at 06:45 …` and no `[Config]` warnings.
- Next morning after 06:45: one `[PREVIEW for …]` email per pilot person in the admin@ inbox, and
  `[Briefing] <date>: sent N, …` in the log.
- When the previews are right: `SUGA_BRIEFING` = `on` → each person gets their own.

## Cost

Chat: one answer costs about $0.01–0.03 with the small model (1–4 model calls). With the daily limits and the $25 cap that is
roughly 1,000 answers a month for the whole school; when the cap is reached the chat says it is paused until next month.

Briefing:

Each briefing reads at most about 45,000 characters of Dashboard data (about 15,000 tokens) and writes at most 900 tokens: about
**$0.02** at the default small-model price, usually much less. 30 people every day ≈ $18 a month at most. The cap stops the rest
of a day's briefings when $25 would be passed, and the log says so.

v0.5.1: the review message carries the link as a button and as a clickable link; clicking it (or answering "Yes") unlocks the next question.

## v0.6.0 — weekly class review and student summary (needs APS Dashboard Azure v0.52.0)

- **"How was this week's Tamil class?"** (also "how did the week go", "last week's classes", "இந்த வாரம் …"): Admin, Super Admin, BOD,
  Head Master / VP and **teachers** (their own classes). Four Dashboard reads made as the person who asked: attendance
  (`getAttendanceInsights`), Google Classroom (`getAssignmentMonitoring` for the class week), coverage (`getClassCoverageTracking`) and
  temp teachers (`getTempTeacherData`). Answer: overall numbers, class by class (problems first), students needing attention (absent this
  week and / or 2+ missing assignments), Google Classroom detail, teacher coverage, what went well / wrong, recommended actions.
- **"What is student ADHIRAN KARTHICK's current grade and attendance %?"** (typos such as "grand", "attdance" understood; name, APS ID or
  APS e-mail): one read `getStudentSummary` (Dashboard v0.52.0, the Student Transcript's numbers): attendance %, Google Classroom grades by
  category, Tamil Thadam. Only students of classes the person may see; several matches → names to choose from, no numbers.
- Teachers get only these two questions (the other operational questions stay leadership-only). App setting
  `ASK_SUGA_TEACHER_QUESTIONS=off` turns teachers off again. The e-mail code check (`ASK_SUGA_OTP_ENABLED`) applies to teachers too.
- Built by code from the Dashboard numbers — never the model; a source that cannot be read says "Data unavailable".
- **Management analysis (v0.6.0):**
  - "List the students who have not joined the Tamil class for more than 5 weeks continuously" → `getContinuousAbsence` — the SAME rule
    as the Wednesday Continuous Student Absence check (held classes only; leave and cancelled classes skipped; starts at more than 4 weeks).
    Leadership and teachers (own students).
  - "Which teacher's class time is less than 1.5 hours?" → teachers' own Meet minutes (school year + this week) and scheduled length. Leadership.
  - "Which teacher is not able to grade the students' homework?" → Assignment Monitoring per teacher (overdue first, homework counted). Leadership.
  - "Analyse and tell me how to improve the Tamil classes" → findings from attendance, absence, Google Classroom, class time and grading,
    plus practical suggestions for interactive classes. Leadership and teachers.
  - "Show yesterday's Daily Class Summary & Review / management report" (a date, "12/6", "December 6", or "monthly report for November")
    → `getDailySummaryReport`: the report saved in the Daily Summary spreadsheet (the same one e-mailed to the board); the full Tamil
    text when asked in Tamil. Management only (Admin, BOD, HM / VP). Azure must be allowed to read that spreadsheet: Script Property
    `DAILY_SUMMARY_SPREADSHEET_ID` set (Ask Suga says so if it is not).
- **E-mail code (v0.6.0):** the message shows the person's full APS address and what to do when the code does not arrive (Spam /
  Promotions; a group address may hold it; ask again for a new code). Each sent code is logged as `[Gate] verification code e-mailed
  (ROLE, Gmail message <id>)` — never the code. Use that id to search the Google Admin console → Reporting → Email Log Search, or the
  Sent folder of donotreply@.
- **No silent "sent" (v0.6.0):** without `GOOGLE_SERVICE_ACCOUNT_JSON` Agent Suga used to fall back to a test mailer that answered "sent"
  without sending — the code message appeared but no e-mail left donotreply@. Now the send fails, Ask Suga says the code could not be
  sent, and the start-up log warns `GOOGLE_SERVICE_ACCOUNT_JSON not set — Ask Suga cannot e-mail verification codes`.
  **Set `GOOGLE_SERVICE_ACCOUNT_JSON` in the Agent Suga app settings** (the same Key Vault reference as the APS Dashboard app).
