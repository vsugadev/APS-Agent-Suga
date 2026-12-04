/**
 * v0.4.0 — website crawler (Node fetch + cheerio, open source). Runs only in the background (sync.ts), never during a chat.
 * Discovery (all of them, merged):
 *   - the configured start URL(s);
 *   - robots.txt "Sitemap:" lines, /sitemap.xml and /sitemap_index.xml, nested sitemap indexes (up to 3 levels, 20 files);
 *   - links on every crawled page (same site only; www. and the bare domain are one site), up to maxDepth links deep.
 * Rules: robots.txt Allow / Disallow (longest match, "*" and "$"), allowPaths / excludePaths, files that are not pages skipped,
 * every address normalised (extract.ts normalizeUrl) so "/", "/index.html", "?utm_…" and "http://" are ONE page.
 * Fetching: browser-like User-Agent; transient errors (network, timeout, 5xx, 429) retried twice with back-off; 404 / 410 are not.
 * Duplicates: the same page under two addresses (redirect target, <link rel=canonical>, or identical text) is kept once
 * (state "duplicate", with duplicateOf).
 * Every address gets a record (discovered by, parent, HTTP status, final URL, lengths, needs rendering, error) for the crawl
 * report. One page failing never stops the crawl; the crawl is "failed" only when NO page could be read (then nothing is removed).
 */
import { sha } from './indexer';
import type { SourceConfig } from './settings';
import { extractPage, normalizeUrl, siteKey, parseRobots, robotsAllows, parseSitemap, type PageLink } from './extract';
export { extractPage, normalizeUrl, siteKey } from './extract';

export type Discovered = 'start' | 'sitemap' | 'link';
export interface PrevPage { url: string; etag?: string; lastModified?: string; hash: string; links?: string[] }
export interface PageResult {
  url: string; state: 'added' | 'changed' | 'unchanged' | 'failed' | 'duplicate' | 'skipped';
  title?: string; text?: string; hash?: string; etag?: string; lastModified?: string; links: string[]; error?: string;
  /** v0.4.0 diagnostics */
  canonical?: string; finalUrl?: string; httpStatus?: number; discoveredBy?: Discovered; parent?: string; depth?: number;
  htmlLength?: number; textLength?: number; needsRendering?: boolean; duplicateOf?: string; sitemapLastmod?: string;
  fetchedAt?: string; attempts?: number;
}
export interface CrawlResult {
  ok: boolean; pages: PageResult[]; removed: string[]; error?: string; durationMs: number;
  /** v0.4.0 */ sitemaps: { url: string; ok: boolean; pages: number; error?: string }[];
  robots: { found: boolean; disallow: number; sitemaps: number }; limitReached: boolean;
}
export type HttpGet = (url: string, headers: Record<string, string>) => Promise<{ status: number; url?: string; headers: { get(n: string): string | null }; text(): Promise<string> }>;

export const USER_AGENT = 'Mozilla/5.0 (compatible; APS-AskSuga/0.4; +https://avvaiyarpadasalai.org/)';
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|ico|bmp|tiff?|pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|mp3|wav|mp4|m4a|mov|avi|webm|css|js|mjs|json|xml|rss|atom|woff2?|ttf|eot|exe|dmg|apk)$/i;
const NOT_PAGES = /\/(wp-json|xmlrpc\.php|feed|wp-content\/uploads|cdn-cgi)(\/|$)|[?&](replytocom|share|print)=/i;

export const defaultGet: HttpGet = async (url, headers) => {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20_000);
  try {
    return await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9,ta;q=0.8', ...headers }, redirect: 'follow', signal: ctl.signal }) as any;
  } finally { clearTimeout(t); }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const transient = (status: number) => status === 429 || status >= 500;

/** GET with retries for transient problems only (network error, timeout, 5xx, 429). */
async function fetchRetry(get: HttpGet, url: string, headers: Record<string, string>, backoffMs: number) {
  let last: unknown, attempts = 0;
  for (let i = 0; i < 3; i++) {
    attempts++;
    try {
      const r = await get(url, headers);
      if (!transient(r.status) || i === 2) return { r, attempts };
      last = new Error('HTTP ' + r.status);
    } catch (e) { last = e; if (i === 2) break; }
    if (backoffMs) await sleep(backoffMs * (i + 1));
  }
  throw Object.assign(new Error(String((last as Error)?.message || last || 'fetch failed').slice(0, 160)), { attempts });
}

export async function crawlSite(src: SourceConfig, prev: Map<string, PrevPage>, get: HttpGet = defaultGet,
  opts: { delayMs?: number; now?: () => number; backoffMs?: number; force?: boolean; onPage?: (fetched: number, queued: number, url: string) => void } = {}): Promise<CrawlResult> {
  const now = opts.now || Date.now, started = now(), delay = opts.delayMs ?? 300, backoff = opts.backoffMs ?? (delay ? 1500 : 0);
  const first = normalizeUrl(src.url, src.url);
  // extra start pages must be on the same site as the source address
  const starts = first ? Array.from(new Set([first, ...(src.startUrls || []).map((u) => normalizeUrl(u, first)).filter((u): u is string => !!u && siteKey(u) === siteKey(first))])) : [];
  const noRobots = { found: false, disallow: 0, sitemaps: 0 };
  if (!starts.length) return { ok: false, pages: [], removed: [], error: 'bad start URL', durationMs: 0, sitemaps: [], robots: noRobots, limitReached: false };
  const start = starts[0], origin = new URL(start).origin, site = siteKey(start);

  // ---- robots.txt
  let robots = { disallow: [] as string[], allow: [] as string[], sitemaps: [] as string[] }, robotsFound = false;
  try { const { r } = await fetchRetry(get, origin + '/robots.txt', {}, backoff); if (r.status === 200) { robots = parseRobots(await r.text()); robotsFound = true; } } catch { /* no robots.txt */ }
  const robotsInfo = { found: robotsFound, disallow: robots.disallow.length, sitemaps: robots.sitemaps.length };

  /** null = may be crawled, otherwise the reason it is skipped */
  const blocked = (u: string): string | null => {
    let p: URL; try { p = new URL(u); } catch { return 'bad address'; }
    if (p.protocol !== 'https:' && p.protocol !== 'http:') return 'not a web page';
    if (siteKey(u) !== site) return 'other site';
    if (SKIP_EXT.test(p.pathname)) return 'file, not a page';
    if (NOT_PAGES.test(p.pathname + p.search)) return 'not a content page';
    if (!robotsAllows(p.pathname + p.search, robots)) return 'robots.txt';
    if (src.excludePaths.some((x) => p.pathname.startsWith(x))) return 'excluded path';
    if (src.allowPaths.length && !starts.includes(u) && !src.allowPaths.some((x) => p.pathname.startsWith(x))) return 'outside allowed paths';
    return null;
  };

  // ---- sitemaps (robots "Sitemap:" lines first, then the usual places), nested indexes followed
  const sitemaps: CrawlResult['sitemaps'] = [];
  const smPages = new Map<string, string | undefined>();
  if (src.useSitemap !== false) {
    const smQueue: { url: string; level: number }[] = [], smSeen = new Set<string>();
    for (const s of [...robots.sitemaps, origin + '/sitemap.xml', origin + '/sitemap_index.xml']) {
      const n = normalizeUrl(s, origin, false); if (n && !smSeen.has(n) && siteKey(n) === site) { smSeen.add(n); smQueue.push({ url: n, level: 0 }); }
    }
    while (smQueue.length && sitemaps.length < 20) {
      const { url, level } = smQueue.shift()!;
      try {
        const { r } = await fetchRetry(get, url, {}, backoff);
        if (r.status !== 200) { sitemaps.push({ url, ok: false, pages: 0, error: 'HTTP ' + r.status }); continue; }
        const body = await r.text();
        if (!/<(urlset|sitemapindex)[\s>]/i.test(body)) { sitemaps.push({ url, ok: false, pages: 0, error: 'not a sitemap' }); continue; }
        const sm = parseSitemap(body);
        let n = 0;
        for (const p of sm.pages) { const u = normalizeUrl(p.url, url); if (u && !blocked(u) && !smPages.has(u)) { smPages.set(u, p.lastmod); n++; } }
        sitemaps.push({ url, ok: true, pages: n });
        if (level < 3) for (const c of sm.children) { const cu = normalizeUrl(c, url, false); if (cu && !smSeen.has(cu) && siteKey(cu) === site) { smSeen.add(cu); smQueue.push({ url: cu, level: level + 1 }); } }
      } catch (e) { sitemaps.push({ url, ok: false, pages: 0, error: String((e as Error).message).slice(0, 80) }); }
    }
  }

  // ---- crawl: start URLs, then sitemap pages, then links found on pages (breadth first)
  type Q = { url: string; depth: number; by: Discovered; parent?: string; lastmod?: string };
  const seen = new Set<string>(), queue: Q[] = [];
  const enqueue = (q: Q) => { if (seen.has(q.url)) return; seen.add(q.url); queue.push(q); };
  for (const s of starts) enqueue({ url: s, depth: 0, by: 'start' });
  for (const [u, lastmod] of smPages) enqueue({ url: u, depth: 1, by: 'sitemap', lastmod });

  const pages: PageResult[] = [], skipped: PageResult[] = [];
  const byKey = new Map<string, string>(); // final / canonical address → the first page's url
  const byHash = new Map<string, string>(); // text hash → the first page's url
  let fetched = 0, limitReached = false;
  while (queue.length) {
    if (fetched >= src.maxPages) { limitReached = true; break; }
    const q = queue.shift()!, url = q.url;
    if (fetched && delay) await sleep(delay);
    fetched++;
    opts.onPage?.(fetched, queue.length, url);
    const old = prev.get(url), headers: Record<string, string> = {};
    if (old && !opts.force) { if (old.etag) headers['If-None-Match'] = old.etag; if (old.lastModified) headers['If-Modified-Since'] = old.lastModified; }
    const base: PageResult = { url, state: 'failed', links: [], discoveredBy: q.by, parent: q.parent, depth: q.depth, sitemapLastmod: q.lastmod, fetchedAt: new Date(now()).toISOString() };
    let res: PageResult, links: PageLink[] = [];
    try {
      const { r, attempts } = await fetchRetry(get, url, headers, backoff);
      const finalUrl = r.url && /^https?:\/\//.test(r.url) ? normalizeUrl(r.url, url) || url : url;
      Object.assign(base, { httpStatus: r.status, finalUrl, attempts });
      if (r.status === 304 && old) {
        res = { ...base, state: 'unchanged', hash: old.hash, etag: old.etag, lastModified: old.lastModified, links: old.links || [] };
        byKey.set(url, url); byKey.set(finalUrl, url); if (old.hash) byHash.set(old.hash, url); // so its duplicates are still found
      }
      else if (r.status !== 200) res = { ...base, error: 'HTTP ' + r.status };
      else if (!/html/i.test(r.headers.get('content-type') || 'text/html')) res = { ...base, state: 'skipped', error: 'not HTML (' + String(r.headers.get('content-type')).slice(0, 40) + ')' };
      else if (siteKey(finalUrl) !== site) res = { ...base, state: 'skipped', error: 'redirects to another site' };
      else {
        const page = extractPage(await r.text(), finalUrl);
        links = page.links;
        const hash = sha(page.title + '\n' + page.text);
        const canonical = page.canonical && siteKey(page.canonical) === site ? page.canonical : undefined;
        res = { ...base, state: !old ? 'added' : old.hash === hash && !opts.force ? 'unchanged' : 'changed', title: page.title, text: page.text, hash,
          etag: r.headers.get('etag') || undefined, lastModified: r.headers.get('last-modified') || undefined, links: links.map((l) => l.url),
          canonical, htmlLength: page.htmlLength, textLength: page.text.length, needsRendering: page.needsRendering };
        if (page.needsRendering) res.error = 'page text is built by JavaScript (little text without a browser)';
        // the same page under another address?
        const dupOf = [finalUrl !== url ? byKey.get(finalUrl) : undefined, canonical && canonical !== url ? byKey.get(canonical) : undefined, page.text.length > 50 ? byHash.get(hash) : undefined].find(Boolean);
        if (dupOf) res = { ...res, state: 'duplicate', duplicateOf: dupOf, text: undefined };
        else { byKey.set(url, url); byKey.set(finalUrl, url); if (canonical) byKey.set(canonical, url); if (page.text.length > 50) byHash.set(hash, url); }
        // a canonical address not seen yet is crawled too (it is the page's real address)
        if (canonical && canonical !== url && !seen.has(canonical) && !blocked(canonical)) enqueue({ url: canonical, depth: q.depth, by: 'link', parent: url });
      }
    } catch (e) { res = { ...base, error: String((e as Error).message || e).slice(0, 160), attempts: (e as any).attempts }; }
    pages.push(res);
    if (res.state !== 'duplicate' && q.depth < src.maxDepth) {
      for (const l of (links.length ? links.map((x) => x.url) : res.links)) {
        if (seen.has(l)) continue;
        const why = blocked(l);
        if (why) {
          if (why !== 'other site' && why !== 'file, not a page' && why !== 'not a web page' && skipped.length < 200 && !skipped.some((s) => s.url === l)) skipped.push({ url: l, state: 'skipped', links: [], error: why, discoveredBy: 'link', parent: url, depth: q.depth + 1 });
          continue;
        }
        enqueue({ url: l, depth: q.depth + 1, by: 'link', parent: url });
      }
    }
  }
  const readable = pages.filter((p) => p.state !== 'failed' && p.state !== 'skipped');
  if (!readable.length) {
    const sf = pages.find((p) => p.url === start && p.state === 'failed');
    return { ok: false, pages, removed: [], error: sf ? 'start page: ' + sf.error : 'no page could be read', durationMs: now() - started, sitemaps, robots: robotsInfo, limitReached };
  }
  // a page we had before but did not reach this time is removed — unless the crawl stopped at the page limit or a start page failed
  const reached = new Set(pages.filter((p) => p.state !== 'duplicate').map((p) => p.url));
  const startFailed = pages.some((p) => starts.includes(p.url) && p.state === 'failed');
  const removed = limitReached || startFailed ? [] : Array.from(prev.keys()).filter((u) => !reached.has(u));
  return { ok: true, pages: pages.concat(skipped), removed, durationMs: now() - started, sitemaps, robots: robotsInfo, limitReached };
}
