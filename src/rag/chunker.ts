/**
 * v0.4.0 — section-based chunking (replaces "every 1,200 characters").
 *  - the page is read as a tree of headings (# / ## / ### / ####); each chunk belongs to ONE section and carries its heading path
 *    ("School Year 2026–2027 > Class Schedule");
 *  - blocks are never cut: a table (header row + rows), a list, a question with its answer, a paragraph;
 *  - a block bigger than the chunk size is split at row / item / sentence boundaries, and a table part repeats the header row;
 *  - tiny sections are joined with the next section of the same page (their heading is kept as a line), so a heading never ends up
 *    alone and a short answer stays with its question.
 * The website / page / section / URL lines are NOT stored in the chunk text; they are added when the chunk is embedded and when it
 * is given to the model (contextHeader), so the stored text stays clean for keyword search.
 */
export interface SectionChunk { section: string; text: string; part: number }

type Block = { kind: 'table' | 'list' | 'qa' | 'para'; lines: string[] };

function blocksOf(lines: string[]): Block[] {
  const out: Block[] = [];
  for (const l of lines) {
    const t = l.trim(); if (!t) continue;
    const kind: Block['kind'] = t.startsWith('|') ? 'table' : /^[-*•]\s/.test(t) ? 'list' : /^Q:\s/i.test(t) ? 'qa' : 'para';
    const last = out[out.length - 1];
    if (last && ((kind === 'table' && last.kind === 'table') || (kind === 'list' && last.kind === 'list') || (last.kind === 'qa' && kind !== 'qa' && kind !== 'table'))) { last.lines.push(t); continue; }
    out.push({ kind, lines: [t] });
  }
  return out;
}

/** Splits one block that is larger than max at natural boundaries; table parts repeat the header row. */
function splitBlock(b: Block, max: number): string[] {
  const whole = b.lines.join('\n');
  if (whole.length <= max) return [whole];
  const parts: string[] = [];
  if (b.kind === 'table' || b.kind === 'list') {
    const head = b.kind === 'table' ? b.lines[0] : '';
    let cur = head ? [head] : [];
    for (const l of (head ? b.lines.slice(1) : b.lines)) {
      if (cur.join('\n').length + l.length + 1 > max && cur.length > (head ? 1 : 0)) { parts.push(cur.join('\n')); cur = head ? [head] : []; }
      cur.push(l);
    }
    if (cur.length > (head ? 1 : 0)) parts.push(cur.join('\n'));
    return parts;
  }
  const sentences = whole.match(/[^.!?।\n]+[.!?।]?\s*|\n/g) || [whole];
  let cur = '';
  for (const s of sentences) { if (cur.length + s.length > max && cur.trim()) { parts.push(cur.trim()); cur = ''; } cur += s; }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function chunkSections(text: string, title: string, max = 1200): SectionChunk[] {
  // 1) sections with heading paths
  const sections: { path: string[]; lines: string[]; level: number }[] = [];
  const stack: { level: number; title: string }[] = [];
  let cur = { path: [] as string[], lines: [] as string[], level: 0 };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = /^(#{1,4})\s+(.*)$/.exec(raw.trim());
    if (m) {
      if (cur.lines.length || !sections.length) sections.push(cur);
      const level = m[1].length, h = m[2].trim().slice(0, 160);
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, title: h });
      cur = { path: stack.map((s) => s.title), lines: [], level };
      continue;
    }
    cur.lines.push(raw);
  }
  sections.push(cur);
  // 2) join tiny sections into the next one (a tiny section keeps its heading as a line; an empty parent heading is already in
  //    the child's path)
  const joined: { path: string[]; lines: string[] }[] = [];
  let carry: string[] = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i], body = s.lines.join('\n').trim();
    if (body.length < 120 && i < sections.length - 1) {
      if (body) carry = carry.concat(s.path.length ? ['### ' + s.path[s.path.length - 1]] : [], s.lines);
      continue;
    }
    joined.push({ path: s.path, lines: carry.concat(s.lines) }); carry = [];
  }
  if (carry.length) { if (joined.length) joined[joined.length - 1].lines.push(...carry); else joined.push({ path: [], lines: carry }); }
  // 3) blocks → chunks within each section
  const out: SectionChunk[] = [];
  for (const s of joined) {
    const section = s.path.length ? s.path.join(' > ') : title;
    const blocks = blocksOf(s.lines);
    if (!blocks.length) continue;
    let curText = '', part = 0;
    const push = () => { if (curText.trim()) out.push({ section, text: curText.trim(), part: part++ }); curText = ''; };
    for (const b of blocks) {
      for (const piece of splitBlock(b, max)) {
        if (curText && curText.length + piece.length + 1 > max) push();
        curText += (curText ? '\n' : '') + piece;
      }
    }
    push();
  }
  return out;
}

/** The lines that tell the model (and the embedding) where a chunk comes from. */
export function contextHeader(website: string, page: string, section: string, url: string): string {
  return ['Website: ' + website, 'Page: ' + page, section && section !== page ? 'Section: ' + section : '', url ? 'URL: ' + url : ''].filter(Boolean).join('\n');
}
