/**
 * v0.3.0 — website crawler (Node fetch + cheerio, open source). Runs only in the background (sync.ts), never during a chat.
 *  - starts at the source URL, follows links on the same site only, up to maxDepth links deep and maxPages pages;
 *  - honours allowPaths / excludePaths and robots.txt ("User-agent: *" Disallow lines);
 *  - asks with If-None-Match / If-Modified-Since, and compares a hash of the text, so unchanged pages are not re-indexed;
 *  - keeps headings, paragraphs, lists and table rows; drops scripts, styles, navigation, headers, footers, forms, cookie banners.
 * If the start page cannot be read, the crawl is "failed" and nothing is removed (the last good copy stays).
 */
import * as cheerio from 'cheerio';
import { sha } from './indexer';
import type { SourceConfig } from './settings';

export interface PrevPage { url: string; etag?: string; lastModified?: string; hash: string; links?: string[] }
export interface PageResult { url: string; state: 'added' | 'changed' | 'unchanged' | 'failed'; title?: string; text?: string; hash?: string; etag?: string; lastModified?: string; links: string[]; error?: string }
export interface CrawlResult { ok: boolean; pages: PageResult[]; removed: string[]; error?: string; durationMs: number }
export type HttpGet = (url: string, headers: Record<string, string>) => Promise<{ status: number; url?: string; headers: { get(n: string): string | null }; text(): Promise<string> }>;
/** v0.3.1: example.org and www.example.org are the same site (many sites redirect one to the other). */
export const siteKey = (u: string) => { const x = new URL(u); return x.protocol + '//' + x.hostname.replace(/^www\./i, '').toLowerCase(); };

export const USER_AGENT = 'APS-AskSuga-Crawler/0.3 (+https://avvaiyarpadasalai.org/)';
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|ico|pdf|docx?|xlsx?|pptx?|zip|mp3|mp4|mov|avi|css|js|json|xml|woff2?|ttf)$/i;

export const defaultGet: HttpGet = async (url, headers) => {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20_000);
  try { return await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html', ...headers }, redirect: 'follow', signal: ctl.signal }) as any; }
  finally { clearTimeout(t); }
};

/** Canonical form of a link: absolute, no #fragment, no tracking parameters, no trailing slash difference. */
export function normalizeUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href, base);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    for (const k of Array.from(u.searchParams.keys())) if (/^(utm_|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k);
    if (u.pathname !== '/' && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString();
  } catch { return null; }
}

/** Readable text from a page: "# title", "## headings", paragraphs, "- list items", "a | b | c" table rows. */
export function extractPage(html: string, url: string): { title: string; text: string; links: string[] } {
  const $ = cheerio.load(html);
  const links: string[] = [];
  $('a[href]').each((_i, a) => { const n = normalizeUrl(String($(a).attr('href') || ''), url); if (n) links.push(n); });
  const title = ($('title').first().text() || $('h1').first().text() || url).replace(/\s+/g, ' ').trim().slice(0, 200);
  $('script,style,noscript,template,iframe,svg,form,nav,header,footer,aside,button,[role=navigation],[aria-hidden=true],.menu,.nav,.navbar,.cookie,.cookies,#cookie-notice,.cmplz-cookiebanner,.screen-reader-text,.skip-link').remove();
  const root = $('main').length ? $('main').first() : $('article').length ? $('article').first() : $('body');
  const lines: string[] = [];
  root.find('h1,h2,h3,h4,p,li,tr,blockquote,dt,dd').each((_i, el) => {
    const tag = (el as any).tagName ? String((el as any).tagName).toLowerCase() : '';
    if ((tag === 'p' || tag === 'li') && $(el).parents('li,tr').length) return; // counted with its parent
    let t: string;
    if (tag === 'tr') t = $(el).find('th,td').map((_j, c) => $(c).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean).join(' | ');
    else t = $(el).text().replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (/^h[1-4]$/.test(tag)) lines.push('\n' + '#'.repeat(Math.max(2, Number(tag[1]))) + ' ' + t);
    else if (tag === 'li') lines.push('- ' + t);
    else lines.push(t);
  });
  let text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!lines.length) text = root.text().replace(/\s+/g, ' ').trim(); // pages built without semantic tags
  return { title, text: text.slice(0, 200_000), links: Array.from(new Set(links)) };
}

function robotsRules(txt: string): string[] {
  const out: string[] = []; let applies = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...rest] = line.split(':'); const v = rest.join(':').trim();
    if (/^user-agent$/i.test(k)) applies = v === '*';
    else if (applies && /^disallow$/i.test(k) && v) out.push(v);
  }
  return out;
}

export async function crawlSite(src: SourceConfig, prev: Map<string, PrevPage>, get: HttpGet = defaultGet, opts: { delayMs?: number; now?: () => number } = {}): Promise<CrawlResult> {
  const now = opts.now || Date.now, started = now(), delay = opts.delayMs ?? 300;
  const start = normalizeUrl(src.url, src.url);
  if (!start) return { ok: false, pages: [], removed: [], error: 'bad start URL', durationMs: 0 };
  const origin = new URL(start).origin, site = siteKey(start);
  let disallow: string[] = [];
  try { const r = await get(origin + '/robots.txt', {}); if (r.status === 200) disallow = robotsRules(await r.text()); } catch { /* no robots.txt */ } // (redirects followed)
  const allowed = (u: string) => {
    const p = new URL(u);
    if ((p.protocol !== 'https:' && p.protocol !== 'http:') || siteKey(u) !== site || SKIP_EXT.test(p.pathname)) return false;
    if (disallow.some((d) => p.pathname.startsWith(d))) return false;
    if (src.excludePaths.some((x) => p.pathname.startsWith(x))) return false;
    if (src.allowPaths.length && u !== start && !src.allowPaths.some((x) => p.pathname.startsWith(x))) return false;
    return true;
  };
  const seen = new Set<string>([start]), queue: { url: string; depth: number }[] = [{ url: start, depth: 0 }], pages: PageResult[] = [];
  while (queue.length && pages.length < src.maxPages) {
    const { url, depth } = queue.shift()!;
    if (pages.length && delay) await new Promise((r) => setTimeout(r, delay));
    const old = prev.get(url), headers: Record<string, string> = {};
    if (old && old.etag) headers['If-None-Match'] = old.etag;
    if (old && old.lastModified) headers['If-Modified-Since'] = old.lastModified;
    let res: PageResult;
    try {
      const r = await get(url, headers);
      if (r.status === 304 && old) res = { url, state: 'unchanged', hash: old.hash, etag: old.etag, lastModified: old.lastModified, links: old.links || [] };
      else if (r.status !== 200) res = { url, state: 'failed', links: [], error: 'HTTP ' + r.status };
      else if (!/html/i.test(r.headers.get('content-type') || 'text/html')) res = { url, state: 'failed', links: [], error: 'not HTML' };
      else {
        // links are read against the address the page really came from (after a redirect, e.g. to www.)
        const page = extractPage(await r.text(), r.url && /^https?:\/\//.test(r.url) ? r.url : url), hash = sha(page.title + '\n' + page.text);
        res = { url, state: !old ? 'added' : old.hash === hash ? 'unchanged' : 'changed', title: page.title, text: page.text, hash,
          etag: r.headers.get('etag') || undefined, lastModified: r.headers.get('last-modified') || undefined, links: page.links };
      }
    } catch (e) { res = { url, state: 'failed', links: [], error: String((e as Error).message || e).slice(0, 120) }; }
    if (url === start && res.state === 'failed') return { ok: false, pages: [res], removed: [], error: 'start page: ' + res.error, durationMs: now() - started };
    pages.push(res);
    if (depth < src.maxDepth) for (const l of res.links) if (!seen.has(l) && allowed(l)) { seen.add(l); queue.push({ url: l, depth: depth + 1 }); }
  }
  // a page we had before but did not reach this time is removed — unless it only failed (then the old copy stays)
  const reached = new Set(pages.map((p) => p.url));
  const removed = Array.from(prev.keys()).filter((u) => !reached.has(u) && !(pages.length >= src.maxPages));
  return { ok: true, pages, removed, durationMs: now() - started };
}
