# Ask Suga — development plan (local RAG + secure student information)

Three short phases. Each phase ends with its own tests, a release, and a short check on the live apps.
The spec this plan follows: "FINAL FEATURE: Configurable AI Agent / Ask Suga with Local RAG + Secure Student Information".

## Ground rules (every phase)

- **No Anthropic in any chat.** Public and student questions are answered by a local open-source model (Ollama). If the local
  model is down, the configured fallback message is shown — never a silent switch to Anthropic. `ANTHROPIC_API_KEY` may be empty.
- **Reuse what exists:** sign-in (Dashboard Google sign-in, Parent Portal accounts), the Parent Portal's parent ↔ student records
  and its email sender, the Dashboard's signed read API for classes, attendance and Google Classroom. No second login system,
  no second student database, no second Classroom integration.
- **Student data never goes into the knowledge index.** It is read live, per question, from the authoritative system, only after
  verification, and only the fields needed.
- Every permission check happens on the server. Nothing from the browser (student id, email, role) is trusted.

## Phase 1 — Local knowledge assistant (Agent Suga v0.3.0, Dashboard v0.39.0, Parent Portal v0.25.0) — built 3 Dec 2026, tests pass; not deployed

Goal: public questions answered from APS's own websites and guides by a local model, in the language the person chose.

1. Agent settings with defaults (agent name **Ask Suga**, greetings, fallback / no-information messages in English and Tamil,
   language mode, model settings, sources). Nothing in the chat window hard-codes the name.
2. Knowledge sources: avvaiyarpadasalai.org and amchats.org by default (more can be added in the settings file), plus the bundled
   help guides.
3. Website crawler (Node fetch + cheerio, both open source): same-site links only, depth / page limits, allowed and excluded paths,
   robots.txt, ETag / Last-Modified / content hash so only changed pages are re-indexed, removed pages dropped. Runs in the
   background every 6 hours; never during a chat. A failed crawl keeps the last good copy.
4. Local knowledge store on the App Service disk (`/home/data/suga-knowledge`): page text, chunks, embeddings and crawl status.
   Search = multilingual embeddings (default `bge-m3` through Ollama) + keyword match, so it still works if embeddings are down.
5. Local LLM through Ollama (default `gemma3:4b`; model, temperature, max tokens, top K, threshold, chunk size are settings).
6. Language: every new chat starts with **English / தமிழ்**; the answer is always in the chosen language, whatever language the
   question is in.
7. Question classifier: PUBLIC_KNOWLEDGE / STUDENT_SPECIFIC / ADMIN_UPDATE / UNKNOWN (rules, plus the local model for unclear
   cases). In this phase a student question gets "I need to verify the student first" — **no student data at all**.
8. Admin priority update: `--Update--Prompt-Ask-Sugadev: …` typed by an APS Admin / Super Admin in the Dashboard chat is saved as
   top-priority knowledge, indexed at once, and audited. Anyone else is refused.
9. Chat windows (Dashboard and Portal): language buttons, the configured name and greeting, sources under answers.

**Decision needed before going live:** where Ollama runs (see "Hosting the local model" below).

## Phase 1b — Website knowledge pipeline fix (Agent Suga v0.4.0) — built 4 Dec 2026, 36 tests pass; deploy with docs/ask-suga-round.ps1 -Deploy

Crawl diagnostics and per-page records, sitemaps / robots / canonical / duplicates / retries, extraction of div layouts and tables,
section chunks with context, hybrid search with academic-year ranking and query expansion, second retrieval pass, cited real sources,
Admin commands (`/debug`, `/crawl-report`, `/recrawl`, `/page`, `/check-knowledge`). Details: `docs/KNOWLEDGE_PIPELINE.md`.

## Phase 2 — Verified student information (Parent Portal v0.26.0, Agent Suga v0.5.0)

1. Student question → "Please give the student's APS email or APS ID" (verification panel in the chat).
2. The Parent Portal looks the student up in its own records and checks that the signed-in parent is a registered parent of
   that student. A name alone is never enough; a lookup never reveals whether a student exists.
3. OTP: 6 digits from a secure generator, stored only as a hash, sent with the Portal's existing email sender to the parent
   email already on the student's record (never to an address typed in the chat). 10-minute expiry, 5 tries, 60-second resend
   wait, resend limit, lock-out — all settings.
4. Verified student session: server side only, tied to the parent's Portal session, 30 minutes (setting). Follow-up questions
   ("what about his attendance?") use it; after expiry, verify again.
5. Student answers from the authoritative systems only, through the Dashboard's signed child read (current class / Nilai,
   teacher, attendance, Google Classroom assignments and grades), minimal fields, then phrased by the local model.
   Per-field permissions (grade, class, attendance, Classroom, assignments, assignment grades, teacher).
6. Audit of every verification and every student-data question (who, which student, what kind of data, success, time) — no OTPs,
   no full questions.
7. Staff questions about their own Dashboard data come back here, answered from the Dashboard's read API + the local model.
8. Security tests: name only, ID without OTP, wrong / expired OTP, too many tries, expired session, another family's student,
   tampered request → all refused.

## Phase 3 — More sources, Admin pages, documentation (Dashboard v0.40.0, Agent Suga v0.6.0)

1. Google Drive folders (the existing service account) synced on a schedule into the local store.
2. Uploaded and local files: PDF, DOCX, TXT, MD, CSV, XLSX, HTML → parse, chunk, embed, index.
3. Dashboard **Admin → AI Agent** page: Agent Settings, Knowledge Sources, Crawl Monitor, Google Drive, Uploaded Files, Priority
   Updates, Student Privacy, Student Access Logs, AI Configuration, System Health.
4. Promote-file / prompt documentation update and the final PASS/FAIL report.

## Hosting the local model

The App Service plan that runs the Dashboard is too small to run a language model next to the apps. Options to decide on:

| Option | Notes |
|---|---|
| Azure Container Apps running the Ollama image | Pay while running; can scale to zero (first answer after idle is slow while the model loads). |
| A small Azure VM with Ollama | Always ready; fixed monthly cost. |
| A computer at APS / a volunteer's machine, exposed through a secure tunnel | Lowest cost; depends on that machine being on. |

Agent Suga only needs `OLLAMA_BASE_URL` (plus an access key or private network for the chosen option). Model choice affects
Tamil quality and speed; it is a setting, so it can be changed after testing.

## Where we stopped (3 Dec 2026)

Done:
- Phase 1 built and tested (Agent Suga v0.3.0: 19 tests; Dashboard v0.39.0: 207; Parent Portal v0.25.0: 120), plus the Google review
  invitation for parents (after the 2nd answer, once per chat).
- Ollama in Azure created by `docs/ollama-azure.ps1`: `aps-ollama` (Container Apps, rg-aps-dashboard), address
  `https://aps-ollama.wonderfulcliff-1c1f2304.eastus.azurecontainerapps.io`, only Agent Suga's 25 outbound IPs allowed,
  models on file share `ollama-models` (storage account `apsollama134885`).

Next session:
1. Download the models into aps-ollama (`docs/OLLAMA_AZURE.md` step 3) — remember `--min-replicas 0` at the end.
2. Agent Suga: `OLLAMA_BASE_URL` = the address above; push v0.3.0 (`git rm src/chat.ts test/chat.test.ts` first).
3. Push Dashboard v0.39.0 and Parent Portal v0.25.0 (test site).
4. Check `/healthz` (version 0.3.0, knowledge syncing) and ask a real question in English and Tamil; judge answer speed and Tamil quality.
5. Then Phase 2 (student verification with APS email / ID + OTP).

## Phase 1 finish - one round of deploy + test (4 Dec 2026)

Releases: Agent Suga v0.3.2, Dashboard v0.39.1, Parent Portal v0.25.1 (all tests pass: 23 / 207 / 122).
Run `docs/ask-suga-round.ps1 -Deploy` (pushes the three apps, waits for the new versions, then checks items 4-11 and prints
PASS / WARN / FAIL), then the five browser checks it lists at the end.
