# APS Agent Suga

The agentic assistant of **Avvaiyar Padasalai (APS)**. It reads APS data, prepares the work and drafts the messages; a person
stays in charge of anything that changes data or reaches a family.

Report and plan: *Agent Suga — Agentic AI for Avvaiyar Padasalai* (Claude doc, 3 Dec 2026).

**Status: v0.4.0 — "Ask Suga": local RAG + local open-source model, with the website crawling, indexing and retrieval fix
(`docs/KNOWLEDGE_PIPELINE.md`). Needs an Ollama server (`OLLAMA_BASE_URL`) before it can answer.**

## New in v0.4.0 — website knowledge pipeline

- **Discovery:** start URLs + robots.txt `Sitemap:` lines + `/sitemap.xml` / `/sitemap_index.xml` (nested) + links; one address per
  page (`/` = `/index.html`, tracking parameters, `http`/`https`, trailing `/`); canonical / redirect / same-text duplicates kept once;
  retries for transient errors; one record per address (`metadata/pages.json`).
- **Extraction:** all text of the main content in reading order (also `div` / `span` layouts), tables with their header row,
  registration / portal / form links with their address; menus, cookie banners, headers, footers and site-wide repeated lines removed;
  JavaScript-only pages flagged.
- **Chunks:** one section each, tables / lists / Q + A never cut, embedded with Website / Page / Section / URL.
- **Search:** BM25 + embeddings, title / phrase boosts, **current academic year preferred** (`retrieval.currentAcademicYear`), past
  years only when asked, query expansion (English and Tamil), up to 8 chunks, a relaxed second pass before "not found".
- **Answers:** numbered sources, `[n]` citations, only real page titles + URLs (invented links removed), NO_INFO re-asked once when
  the evidence is strong; "no-hits" and "no-info" logged separately.
- **Admin commands** in the Dashboard chat (Admin / Super Admin only, role checked with the Dashboard): `/debug`, `/crawl-report`,
  `/recrawl full|incremental|failed|changed`, `/page`, `/check-knowledge` (`config/knowledge-checks.json`), `/help`.
- Questions such as "How do I register my child again?" are public (no student verification asked).

## What it does (v0.3.0)

- **Ask Suga** (the name is a setting: Ask Avvai, Ask APS, …) in the APS Dashboard (staff) and the APS Parent Portal (parents).
- **No Anthropic in any chat.** Answers come from the **local knowledge base** (avvaiyarpadasalai.org, amchats.org, the bundled
  guides, Admin priority updates) and a **local open-source model through Ollama** (`src/rag/llm.ts`). If the model is down,
  the configured fallback message is shown — there is no switch to a paid API. `ANTHROPIC_API_KEY` may be empty.
- **Source order (v0.3.1):** 1) Admin priority updates and the APS websites **www.avvaiyarpadasalai.org** and **www.amchats.org**;
  2) only when the websites have nothing on the question, the APS Dashboard / Parent Portal guides. The crawler treats `www.` and the bare
  domain as one site, so redirects between them no longer cut the crawl short.
- **Language:** each chat starts with English / தமிழ்; answers are always in the chosen language.
- **Websites** are crawled in the background every 6 hours (`src/rag/crawler.ts`, `src/rag/sync.ts`): same site only, robots.txt,
  ETag / Last-Modified / content hash, only changed pages re-indexed, a failed crawl keeps the last good copy.
- **Knowledge base** on disk (`KNOWLEDGE_BASE_PATH`, default `/home/data/suga-knowledge` on App Service): pages, chunks,
  embeddings (`bge-m3` by default), crawl status, priority updates and their audit.
- **Student questions** ("What is my kid Raja's grade?") are recognised (`src/rag/classify.ts`) and answered only with
  "verify the student first". No student data is read or indexed in this version (Phase 2 adds APS email / ID + OTP).
- **Admin priority update:** an APS Admin / Super Admin types `--Update--Prompt-Ask-Sugadev: <text>` in the Dashboard chat →
  saved as top-priority knowledge, indexed at once, audited. Anyone else is refused.
- **Google review invitation:** parents see "Avvaiyar Padasalai America would love your feedback. Post a review to our profile." with
  a link to https://g.page/r/CUwNOLbnb2InEAE/review once per chat, after their 2nd answer (setting `review`: text, link, timing,
  `audience` parent | all — staff are not asked by default).
- **Waiting:** the Dashboard and the Portal wait up to 210 s (v0.3.2 / v0.39.1 / v0.25.1) — the first answer after a quiet spell waits
  for the local model to wake up. Portal admins, support and evaluators can use the chat too (no review invitation for them).
- **Students (v0.3.3):** Dashboard students can ask too; they get APS public information (no staff guide, no review invitation), and
  questions about their own grades / attendance are pointed to their Dashboard screens (setting `studentSelf`).
- **Look:** the chat buttons in the Dashboard and the Portal show Sugadev's animated avatar (Dashboard v0.39.2, Portal v0.25.2).
- **Limits:** 10 answered questions a day per staff member, 5 per parent. The chat log keeps no question or answer text — only
  time, person, kind of question, outcome and response time.
- **Daily briefing** (v0.1.0, Anthropic) is still here, **off** by default (`SUGA_BRIEFING=off`).

Settings (agent name, greetings, messages, review invitation, model, sources): **`config/agent-settings.json` in this repository**
(v0.3.2) — edit, commit and push; GitHub Actions deploys it with the code. The old file on the App Service disk
(`<KNOWLEDGE_BASE_PATH>/metadata/agent-settings.json`) is used only when the repository file is missing. Values out of range fall back
to the defaults in `src/rag/settings.ts`; a file that is not valid JSON → defaults + a `[Settings]` warning in the log. Health: `/healthz` shows the agent name, model, knowledge counts and each source's last / next sync.

## Run locally

```
npm install
cp .env.example .env          # fill the secrets locally only — never commit .env
npm test                      # 36 automated tests (no network, no model needed)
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
| `src/rag/extract.ts` · `src/rag/crawler.ts` · `src/rag/sync.ts` | v0.4.0 URL normalising, page text, robots / sitemaps · crawler · background sync, page records, re-crawl modes |
| `src/rag/chunker.ts` · `src/rag/indexer.ts` · `src/rag/text.ts` | section chunks · embeddings · search words, academic years, query expansion |
| `src/rag/kstore.ts` · `src/rag/retrieve.ts` · `src/assist.ts` | hybrid search · retrieval passes · chat engine (context, citations, sources) |
| `src/rag/admin.ts` · `config/knowledge-checks.json` | Admin commands · known APS questions for `/check-knowledge` |
| `src/knowledge.ts` · `knowledge/` | help answers from the Dashboard Help Guide (staff) and the parent guide |
| `src/briefing.ts` | daily briefing: prompt, delivery modes (off by default) |
| `src/scheduler.ts` | once a day, one instance (lease), stops at the cap |
| `src/store.ts` | Azure SQL schema `suga` (usage, output, lease, run) or memory |
| `src/server.ts` · `src/cli.ts` | web app (`/healthz`) · command line |

## Never commit

`.env`, the Anthropic API key, `AGENT_SUGA_SECRET`, the service-account JSON, or any export of student or parent data.
