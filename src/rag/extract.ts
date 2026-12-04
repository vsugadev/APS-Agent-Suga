/**
 * v0.4.0 — page reading for the crawler: URL normalisation, text extraction, robots.txt and sitemaps.
 *
 * Text extraction (the main fix of v0.4.0). v0.3 kept only h1-h4 / p / li / tr / blockquote / dt / dd, so text written straight into
 * <div>, <span>, <td> or <font> — common on hand-made static sites such as avvaiyarpadasalai.org — was lost whenever a page also had
 * a heading. Now every visible text block is kept, in reading order:
 *   - headings become "## …" lines (h1 → "# "), list items "- …", tables "| a | b |" rows with the header row first;
 *   - menus are removed by what they ARE (link-heavy blocks, <nav>, site <header>/<footer> outside the main content, cookie
 *     banners, hidden elements), not by broad class names, so real business text inside a header/aside is kept;
 *   - links in the content keep their address: "Returning students (https://…)" — answers can point to the right form;
 *   - FAQ data in JSON-LD (FAQPage) is added as "Q: … A: …"; the meta description is used when a page has almost no text;
 *   - canonical <link> and redirects are reported, and a page whose real text is tiny but whose HTML is large and script-heavy is
 *     flagged needsRendering (content probably drawn by JavaScript).
 */
import * as cheerio from 'cheerio';

const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_ga|_gl|ref|ref_src|igshid|yclid)$/i;
const INDEX_FILE = /\/(index|default|home)\.(html?|php|aspx?)$/i;

/** host without "www." — example.org and www.example.org are one site; http and https too. */
export const siteKey = (u: string) => new URL(u).hostname.replace(/^www\./i, '').toLowerCase();

/**
 * One spelling per page: absolute; no #fragment; no tracking parameters; other parameters sorted; lower-case host; no default port;
 * no duplicate slashes; no trailing slash (except the site root); /index.html, /index.php, /default.aspx → the folder.
 * preferHttps: an http:// link to an https site becomes https:// (the same page).
 */
export function normalizeUrl(href: string, base: string, preferHttps = true): string | null {
  try {
    const raw = String(href || '').trim();
    if (!raw || /^(mailto|tel|javascript|data|sms|whatsapp):/i.test(raw)) return null;
    const u = new URL(raw, base);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (preferHttps && u.protocol === 'http:' && new URL(base).protocol === 'https:' && siteKey(u.toString()) === siteKey(base)) u.protocol = 'https:';
    u.hash = ''; u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
    const params = Array.from(u.searchParams.entries()).filter(([k]) => !TRACKING.test(k)).sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
    u.search = params.length ? '?' + new URLSearchParams(params).toString() : '';
    let p = u.pathname.replace(/\/{2,}/g, '/');
    p = p.replace(INDEX_FILE, '/');
    if (p !== '/' && p.endsWith('/')) p = p.replace(/\/+$/, '');
    u.pathname = p || '/';
    return u.toString();
  } catch { return null; }
}

export interface PageLink { url: string; text: string }
export interface Extracted {
  title: string; h1: string; description: string; canonical: string | null; text: string; links: PageLink[];
  htmlLength: number; needsRendering: boolean; lang: string;
}

const clean = (s: string) => String(s || '').replace(/ /g, ' ').replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'blockquote', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'ul', 'ol', 'li', 'center', 'address', 'pre', 'details', 'summary', 'form', 'fieldset', 'body', 'hr', 'tbody', 'thead']);

export function extractPage(html: string, url: string): Extracted {
  const $ = cheerio.load(html);
  const htmlLength = html.length;
  const scriptCount = $('script').length;
  const title = clean($('title').first().text() || $('meta[property="og:title"]').attr('content') || '').slice(0, 200);
  const description = clean($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '').slice(0, 600);
  const lang = String($('html').attr('lang') || '').slice(0, 10);
  const canonHref = $('link[rel="canonical"]').attr('href');
  const canonical = canonHref ? normalizeUrl(canonHref, url) : null;
  // FAQ structured data (read before scripts are removed)
  const faq: string[] = [];
  $('script[type="application/ld+json"]').each((_i, s) => {
    try {
      const walk = (o: any): void => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(walk); return; }
        if (o['@type'] === 'Question' && o.name) { const a = o.acceptedAnswer && (o.acceptedAnswer.text || o.acceptedAnswer.name); if (a) faq.push('Q: ' + clean(cheerio.load(String(o.name)).text()) + '\nA: ' + clean(cheerio.load(String(a)).text())); }
        Object.values(o).forEach(walk);
      };
      walk(JSON.parse($(s).contents().text()));
    } catch { /* not JSON */ }
  });
  // every link on the page (for discovery), with its text
  const links: PageLink[] = [];
  $('a[href]').each((_i, a) => { const n = normalizeUrl(String($(a).attr('href') || ''), url); if (n) links.push({ url: n, text: clean($(a).text()).slice(0, 120) }); });

  // ---- remove what is never content
  $('script,style,noscript,template,iframe,svg,canvas,object,embed,link,meta,input,select,textarea,button,option').remove();
  $('[hidden],[aria-hidden="true"],[style*="display:none"],[style*="display: none"],.sr-only,.screen-reader-text,.visually-hidden,.skip-link').remove();
  $('[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],.cmplz-cookiebanner,#gdpr,.gdpr').remove();
  $('nav,[role="navigation"],[role="search"],.breadcrumb,.breadcrumbs,.share,.social,.social-links,.sharedaddy').remove();
  // the main content block: the candidate holding most of the page's text
  const bodyLen = clean($('body').text()).length || 1;
  let root: any = $('body');
  for (const sel of ['main', '[role="main"]', 'article', '#content', '#main', '#main-content', '.main-content', '.entry-content', '.page-content', '.post-content', '.content']) {
    const c = $(sel).first();
    if (c.length && clean(c.text()).length >= bodyLen * 0.5) { root = c; break; }
  }
  // site header / footer outside the main content block (inside it they may hold real text)
  if (root.is('body')) $('body > header, body > footer, body > div > header, body > div > footer, [role="banner"], [role="contentinfo"]').remove();
  else $('header,footer,[role="banner"],[role="contentinfo"]').filter((_i, e) => !$(e).closest(root).length).remove();
  // link-heavy blocks = menus / link farms (≥ 3 links and ≥ 75 % of the text is link text, short overall)
  root.find('ul,ol,div,section,aside,table,p').each((_i: number, e: any) => {
    const el = $(e), t = clean(el.text()), n = el.find('a').length;
    if (n < 3 || t.length > 600) return;
    const lt = clean(el.find('a').text()).length;
    // keep link lists that ARE the content people ask about (registration forms, portal, fees, syllabus, calendar)
    const important = el.find('a').toArray().some((a) => /regist|enrol|admission|form|portal|login|fee|pay|syllabus|calendar|schedule/i.test(($(a).attr('href') || '') + ' ' + $(a).text()));
    if (t.length && lt / t.length >= 0.75 && !important) el.remove();
  });

  // ---- walk the content in reading order
  const lines: string[] = [];
  let buf = '';
  const flush = (prefix = '') => { const t = clean(buf); buf = ''; if (t) lines.push(prefix + t); };
  const table = (el: any) => {
    const rows: string[][] = [];
    $(el).find('tr').each((_i, tr) => { const cells = $(tr).children('th,td').map((_j, c) => clean($(c).text()).replace(/\|/g, '/')).get(); if (cells.some(Boolean)) rows.push(cells); });
    if (!rows.length) return;
    const cap = clean($(el).find('caption').first().text());
    if (cap) lines.push(cap);
    for (const r of rows) lines.push('| ' + r.join(' | ') + ' |');
  };
  const walk = (node: any, inLi = false): void => {
    if (node.type === 'text') { buf += node.data; return; }
    if (node.type !== 'tag') return;
    const tag = String(node.name || '').toLowerCase();
    if (/^h[1-6]$/.test(tag)) { flush(inLi ? '- ' : ''); const t = clean($(node).text()); if (t) lines.push((tag === 'h1' ? '# ' : '#'.repeat(Math.min(4, Number(tag[1]))) + ' ') + t); return; }
    if (tag === 'table') { flush(inLi ? '- ' : ''); table(node); return; }
    if (tag === 'br') { buf += '\n'; return; }
    if (tag === 'img') { const alt = clean($(node).attr('alt') || ''); if (alt.length > 15) buf += ' ' + alt + ' '; return; }
    if (tag === 'a') {
      const href = normalizeUrl(String($(node).attr('href') || ''), url), t = clean($(node).text());
      buf += ' ' + t + (href && t && t.length > 2 && !/^https?:/i.test(t) && (/\.(pdf|docx?)$/i.test(href) || siteKey(href) !== siteKey(url) || /form|regist|enrol|portal|login/i.test(href + ' ' + t)) ? ' (' + href + ')' : '') + ' ';
      return;
    }
    const block = BLOCK.has(tag);
    if (block) flush(inLi ? '- ' : '');
    const li = tag === 'li' || tag === 'dd' || inLi;
    for (const c of node.children || []) walk(c, tag === 'li' || tag === 'dd' ? true : inLi);
    if (block) flush(li ? '- ' : '');
  };
  walk(root.get(0));
  flush();
  // tidy: drop exact repeats next to each other, join very short fragments
  const out: string[] = [];
  for (const l of lines) { const t = l.replace(/^-\s+-\s+/, '- '); if (out.length && out[out.length - 1] === t) continue; out.push(t); }
  if (faq.length) out.push('## Frequently asked questions', ...faq);
  let text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const realText = text.replace(/^#.*$/gm, '').replace(/\s+/g, ' ').trim();
  if (realText.length < 120 && description) text = (text ? text + '\n' : '') + description;
  const h1 = clean($('h1').first().text()).slice(0, 200);
  const needsRendering = realText.length < 200 && htmlLength > 8000 && scriptCount >= 3;
  return { title: title || h1 || url, h1, description, canonical, text: text.slice(0, 200_000), links: dedupeLinks(links), htmlLength, needsRendering, lang };
}

function dedupeLinks(l: PageLink[]): PageLink[] { const seen = new Map<string, PageLink>(); for (const x of l) if (!seen.has(x.url) || (!seen.get(x.url)!.text && x.text)) seen.set(x.url, x); return Array.from(seen.values()); }

/** robots.txt: Disallow / Allow lines for "*" (and for our crawler), and every Sitemap line. */
export function parseRobots(txt: string, agent = 'asksuga'): { disallow: string[]; allow: string[]; sitemaps: string[] } {
  const disallow: string[] = [], allow: string[] = [], sitemaps: string[] = []; let applies = false, lastWasAgent = false;
  for (const raw of String(txt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === 'sitemap') { if (/^https?:\/\//i.test(v)) sitemaps.push(v); continue; }
    if (k === 'user-agent') { const me = v === '*' || v.toLowerCase().includes(agent); applies = lastWasAgent ? applies || me : me; lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (!applies) continue;
    if (k === 'disallow' && v) disallow.push(v);
    if (k === 'allow' && v) allow.push(v);
  }
  return { disallow, allow, sitemaps };
}
/** robots rule check: the longest matching rule wins; Allow wins a tie. Supports "*" (any characters) and a final "$" (end). */
export function robotsAllows(path: string, r: { disallow: string[]; allow: string[] }): boolean {
  const toRe = (rule: string) => {
    const end = rule.endsWith('$'), body = end ? rule.slice(0, -1) : rule;
    return new RegExp('^' + body.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (end ? '$' : ''));
  };
  let best = -1, ok = true;
  for (const d of r.disallow) if (toRe(d).test(path) && d.length > best) { best = d.length; ok = false; }
  for (const a of r.allow) if (toRe(a).test(path) && a.length >= best) { best = a.length; ok = true; }
  return ok;
}

/** A sitemap file: page addresses, and child sitemaps when it is a sitemap index. */
export function parseSitemap(xml: string): { pages: { url: string; lastmod?: string }[]; children: string[] } {
  const s = String(xml || ''), isIndex = /<sitemapindex[\s>]/i.test(s), pages: { url: string; lastmod?: string }[] = [], children: string[] = [];
  const blocks = s.match(/<(url|sitemap)\b[\s\S]*?<\/\1>/gi) || [];
  for (const b of blocks) {
    const loc = (b.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/i) || [])[1]; if (!loc) continue;
    const u = loc.replace(/&amp;/g, '&').trim(), lastmod = (b.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i) || [])[1];
    if (isIndex || /^<sitemap\b/i.test(b)) children.push(u); else pages.push({ url: u, lastmod });
  }
  return { pages, children };
}
