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
- `AGENT_SUGA_URL` = `https://aps-agent-suga.azurewebsites.net`
→ Apply. The **Ask Agent Suga** button then appears for Admin, Head Master / VP and teachers (never students). Without both settings
the button does not appear and the read API answers NOT_CONFIGURED.

## 2b. Parent Portal (v0.24.0)

App settings: `AGENT_SUGA_URL` = `https://aps-agent-suga.azurewebsites.net`, `AGENT_SUGA_PORTAL_SECRET` = Key Vault reference to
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

## 4. Check (chat)

- `https://aps-agent-suga.azurewebsites.net/healthz` → `{"ok":true,…,"chat":true,…}`; log: `Agent Suga v0.2.0 listening … chat on (10 … 5 …)`.
- Dashboard: sign in as a teacher → **Ask Agent Suga** (bottom right) → ask "Which classes do I teach?".
- Parent Portal: sign in as a parent → **Agent Suga-விடம் கேளுங்கள்** → ask about the child's class time.
- A refused request shows in the Agent Suga log as `[Chat] request refused: <code>` (BAD_SIGNATURE = the secrets differ).

## 4b. Check (daily briefing, only if switched on)

- `https://aps-agent-suga.azurewebsites.net/healthz` → `{"ok":true,…,"briefing":"preview","budget":{…}}`.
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
