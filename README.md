# APS Agent Suga

The agentic assistant of **Avvaiyar Padasalai (APS)**. It reads APS data, prepares the work and drafts the messages; a person
stays in charge of anything that changes data or reaches a family.

Report and plan: *Agent Suga — Agentic AI for Avvaiyar Padasalai* (Claude doc, 3 Dec 2026).

**Status: v0.2.0 — chat for staff (APS Dashboard v0.38.0) and parents (APS Parent Portal v0.24.0); daily briefing kept, off. Not deployed.**

| Decided 3 Dec 2026 | |
|---|---|
| Shape (3 Dec 2026) | An interactive chat in the Dashboard (Admin, VP, HM, teacher) and the Parent Portal (parents) |
| Parents may see | Their household (Portal) and their own children's class data: classes, attendance, grades, homework |
| Data the model may see | Class data: grades, attendance, Google Meet sign-in and activity, homework submissions, Google Classroom details. Never contact details, addresses or payments (`src/redact.ts`). |
| Budget | $25 a month, hard cap (`src/budget.ts`), with daily question limits (staff 10, parents 5) |
| Pilot | Admin, Head Master / VP, teachers |

## What it does (v0.2.0)

- **Chat in the APS Dashboard** (Admin, Super Admin, Head Master / VP, teachers): an **Ask Agent Suga** button (bottom right, above
  the Dashboard chat button) opens a chat panel. Questions about classes, live status, attendance, homework and grades, tickets,
  leave, Temp Teachers, sync status, or how to do something in the Dashboard. Every read runs **as that person** through the
  Dashboard's signed read API, so answers contain only what their own screens show. Tamil or English.
- **Chat in the APS Parent Portal** (parents): the same panel, Tamil first. Answers from the family's household (registration,
  payment status, class time, evaluation) and each of **their own** children's Dashboard view (classes, attendance, grades,
  homework). The Portal decides the family; the Dashboard refuses any e-mail that is not a student.
- **Read-only:** the chat cannot change anything; for a change it names the screen to use.
- **Limits:** 10 questions a day per staff member, 5 per parent (`SUGA_CHAT_LIMIT_STAFF` / `_PARENT`); hard monthly cap of $25
  (`SUGA_MONTHLY_BUDGET_USD`). Each answer is logged for 30 days (`suga.chat`) for the pilot review, then removed.
- **Daily briefing** (v0.1.0) is still here, **off** by default (`SUGA_BRIEFING=off`).

## Run locally

```
npm install
cp .env.example .env          # fill the secrets locally only — never commit .env
npm test                      # 14 automated tests
npm run brief -- someone@avvaiyarpadasalai.org          # prints one briefing (real Dashboard + model, counts toward the cap)
npm run brief -- someone@avvaiyarpadasalai.org --send   # also emails it (preview mode: to SUGA_PREVIEW_TO)
npm run start:local           # http://localhost:8090/healthz + the daily schedule
```

## Code

| File | What |
|---|---|
| `src/config.ts` | settings (App Service / Key Vault), defaults, warnings |
| `src/dashboard.ts` | signed client of the Dashboard read API; fixture for tests |
| `src/model.ts` | Anthropic Messages API (no tools: the model only writes text) |
| `src/budget.ts` | the monthly cap: worst case checked before every call, real usage recorded |
| `src/redact.ts` | the data rule: contact / address / payment fields dropped, phones / streets / links masked, size limits |
| `src/facts.ts` | what each role's briefing reads |
| `src/chat.ts` · `src/chatApi.ts` | v0.2.0 chat: tools per role, limits, cap, log · signed POST /api/chat (one secret per app) |
| `src/knowledge.ts` · `knowledge/` | help answers from the Dashboard Help Guide (staff) and the parent guide |
| `src/briefing.ts` | daily briefing: prompt, delivery modes (off by default) |
| `src/scheduler.ts` | once a day, one instance (lease), stops at the cap |
| `src/store.ts` | Azure SQL schema `suga` (usage, output, lease, run) or memory |
| `src/server.ts` · `src/cli.ts` | web app (`/healthz`) · command line |

## Never commit

`.env`, the Anthropic API key, `AGENT_SUGA_SECRET`, the service-account JSON, or any export of student or parent data.
