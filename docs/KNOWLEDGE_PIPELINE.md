# Ask Suga — website knowledge pipeline (v0.4.0)

How Ask Suga finds, reads, indexes and uses the APS websites, what was wrong before v0.4.0, and how to check it on the live app.

## 1. Why answers were wrong or missing (v0.3.x root causes)

| # | Root cause | Effect seen |
|---|---|---|
| 1 | The extractor kept only `h1–h4, p, li, tr, blockquote, dt, dd`. Text inside `div` / `span` / `td`-only layouts was lost. | ay.html's fee ("$150.00") and "1.5 hours per week" never reached the index → "I couldn't find that". |
| 2 | No idea of the school year. Every past-year page (2021-22 … 2025-26) competed with the current one. | Wrong class times ("Saturday and Sunday 9 AM – 2 PM", an old year) instead of the 2026-27 schedule. |
| 3 | `/` and `/index.html` (and `http` / `https`, `?utm_…`, trailing `/`) were different pages. | The same home page indexed twice; duplicates pushed better pages out of the top 5. |
| 4 | No sitemap, no canonical, no retry, no per-page record; a failed start page stopped the source. | Pages linked only from a menu or only in a sitemap were missed; no way to see what was crawled. |
| 5 | Over-eager removal of `header`, `aside`, `form`, `button`, `.menu`, `.nav` everywhere, including inside the content. | Registration links ("Returning students → Parent Portal", "New students → form") disappeared. |
| 6 | Chunks were "every 1,200 characters", without the page title, section or URL. | Table headers cut from their rows; the model did not know which page or year a chunk came from. |
| 7 | Search = cosine + 15 % word overlap, no IDF, no title boost, top 5. | Short exact questions ("fee", "AY26-27", "Nilai 5") ranked behind long, loosely related pages. |
| 8 | One search pass, then "NO_INFO"; sources showed site names only; no diagnostics. | "I don't know" even when the page existed; nothing for an Admin to debug with. |

## 2. What v0.4.0 does

**Discovery** (`src/rag/crawler.ts`): the start URL plus `startUrls` (settings), robots.txt `Sitemap:` lines, `/sitemap.xml`,
`/sitemap_index.xml` and nested indexes (3 levels, 20 files), and links on every page (same site; `www.` = bare domain), up to
`maxDepth` links deep and `maxPages` pages. robots.txt Allow / Disallow (longest match, `*`, `$`), `allowPaths` / `excludePaths`,
files (PDF, images, …) and feeds skipped. Browser-like User-Agent; network errors, timeouts, 5xx and 429 retried twice with back-off;
404 / 410 not retried.

**One address per page** (`normalizeUrl` in `src/rag/extract.ts`): no `#fragment`, tracking parameters removed, other parameters
sorted, host lower case, default port removed, `//` collapsed, `index.html|php|aspx`, `default.*`, `home.*` folded to the folder,
no trailing `/`, `http` → `https` on the same site. The redirect target, `<link rel=canonical>` and identical text mark
**duplicates** (kept once, recorded as DUPLICATE).

**Extraction** (`extractPage`): removes scripts, hidden elements, cookie / consent banners, navigation, social links, the site header
and footer outside the main content, and link-only blocks (menus) — but keeps link lists about registration, forms, the portal,
fees, syllabus, calendar and schedule. Picks the main content block, then reads it **in order**: headings → `#` lines, tables →
`| a | b |` rows with the header row first, list items → `- `, important links keep their address
(`APS Parent Portal (https://…)`), FAQ structured data → `Q: / A:`. Lines repeated on most pages of a site (menus or footers built
from `div`s) are removed before indexing. A page with little text, a large HTML and several scripts is flagged
**needsRendering** (built by JavaScript).

**Chunking** (`src/rag/chunker.ts`): one chunk = one section (heading path, e.g. "School Year 2026–2027 > Class Schedule");
tables, lists, Q + A and paragraphs are never cut; a long table is split by rows and every part repeats the header row; tiny
sections join the next one. Each chunk is embedded **with** "Website / Page / Section / URL" lines; unchanged chunks keep their
embedding when a page is re-indexed.

**Search** (`src/rag/kstore.ts`, `src/rag/retrieve.ts`): BM25 keyword score (title + section heading count double; exact APS terms
such as `AY26-27`, `Nilai 5`, `Grade 3`, `APS ID`, `$150` are single tokens; light stemming: classes → class, registration →
register) + semantic similarity (bge-m3) when the embedding model is up, then boosts: question words in the page title / section,
exact two-word phrases, the **asked or current academic year** (+), pages only about past years (−), source weight
(avvaiyarpadasalai.org 1.0, amchats.org 0.85), Admin priority updates (always first). Query expansion adds related words with a low
weight ("register again" → enroll, renew, returning; "timings" → schedule, Friday, PM …; Tamil trigger words too). Up to `topK` (8)
chunks, at most 3 per page, within 6,000 characters, plus the next part of a split section. Order of passes: websites → guides →
websites (relaxed) → guides (relaxed); only then "not found".

**Answer** (`src/assist.ts`): context items are numbered and labelled `[n] Website | Page | Section | URL`; the model must use only
them, prefer the current year, cite `[n]`, and not write web addresses. A "NO_INFO" despite strong evidence is asked once more with
the top 3 items. Any web address in the answer that is not in the context and any `[n]` that does not exist are removed; the answer
ends with the **real** title and URL of the cited pages. The log tells `no-hits` (retrieval found nothing) from `no-info` (found, but
no answer in it).

## 3. Crawl records and freshness

`<KNOWLEDGE_BASE_PATH>/metadata/pages.json` — one record per address: status (DISCOVERED, CRAWLED, EXTRACTED, INDEXED, FAILED,
SKIPPED, DUPLICATE), canonical, final URL, title, HTTP status, discovered by (start / sitemap / link) and parent page, depth, first
seen, last crawled, last indexed, HTML and text length, chunks, embedded chunks, content hash, Last-Modified, academic years, error.
`documents.json` keeps per page: source, URL, canonical, title, crawled at, indexed at, content hash, ETag / Last-Modified, academic
years and the indexed text. Incremental crawls send ETag / If-Modified-Since and compare the content hash: unchanged pages are not
re-indexed. Pages indexed by v0.3 are read again in full on the first v0.4 crawl (old addresses such as `/index.html` are dropped).

## 4. Admin commands (Ask Suga chat in the APS Dashboard, Admin / Super Admin only)

The role is checked by Agent Suga with the Dashboard (server-side) — a role, e-mail or button from the browser is never trusted.
Teachers, students and every Parent Portal user get "Admin commands are only for APS administrators in the APS Dashboard." Commands
do not count towards the daily question limit and show no secrets, student data or server paths.

| Command | Shows / does |
|---|---|
| `/help` | the list |
| `/debug <question>` (or `/debug staff <question>`) | search mode, pass, current year, expanded words, the chunks found with score parts (semantic, keyword, title, phrase, year, source weight) |
| `/crawl-report [source id]` | per source: last / next run, pages by status, last run counts, robots.txt, sitemaps, chunks / embedded, failed pages with errors, JavaScript-only pages, skipped reasons, progress of a running crawl |
| `/recrawl [full\|incremental\|failed\|changed] [source id]` | starts a re-crawl in the background; one at a time (a second one is refused while one runs). full = ignore ETag / hash and re-index everything; incremental / changed = changed pages only; failed = retry failed pages and embed chunks without embeddings |
| `/page <part of URL or title>` | one page: status, HTTP, found by, canonical / duplicate, lengths, chunks, embedded, academic years, sections, start of the indexed text |
| `/check-knowledge` | runs `config/knowledge-checks.json` (16 real APS questions with the expected page and words) against retrieval and lists PASS / FAIL |

## 5. Settings (`config/agent-settings.json`)

- `retrieval.currentAcademicYear` (`"2026-27"`) — **change it when the school year changes**; `maxContextChars` 6000,
  `maxPerPage` 3, `queryExpansion` true, `secondPass` true.
- `llm.topK` 8, `llm.similarityThreshold` 0.45, `llm.chunkSize` 1200.
- per website source: `startUrls` (ay.html, syllabus.html, calendar.html for avvaiyarpadasalai.org), `useSitemap`, `weight`,
  `maxDepth` 4, `maxPages` 300, `allowPaths`, `excludePaths`, `syncHours` 6.

## 6. Known limitations

- No headless browser: pages built only by JavaScript are flagged in `/crawl-report` ("Built by JavaScript") but not rendered.
  The two APS websites are server-rendered HTML, so this is not needed today; adding Playwright later would only touch the crawler.
- avvaiyarpadasalai.org has no usable robots.txt / sitemap at the time of writing; the crawler then relies on the start URLs and links.
- PDFs and images are not read.
- The crawl and the questions were tested against a fixture site in the automated tests (no real website is contacted from tests).
  The real crawl is verified on Azure with `/crawl-report` and `/check-knowledge` (also run by `docs/ask-suga-round.ps1`).
