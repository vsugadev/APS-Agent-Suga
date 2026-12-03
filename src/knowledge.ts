/**
 * Help answers from the guides (no model call): the APS Dashboard Help Guide for staff, the parent guide for parents.
 * Each guide is split at its "##" / "###" headings; a question picks the sections that share the most words with it.
 * Files: knowledge/staff-help.md (copy of APS_Dashboard_Help_Guide.md) and knowledge/parent-help.md.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface Section { title: string; text: string }
const cache = new Map<string, Section[]>();
const STOP = new Set(['the', 'and', 'for', 'how', 'what', 'when', 'where', 'can', 'does', 'with', 'from', 'this', 'that', 'are', 'you', 'your', 'have', 'who', 'why', 'not', 'into', 'about', 'which', 'will', 'there', 'their', 'them', 'they', 'do', 'is', 'to', 'of', 'in', 'on', 'a', 'an', 'my', 'i', 'it', 'or', 'be', 'by', 'at', 'as', 'me']);
export const KNOWLEDGE_DIR = path.join(__dirname, '..', '..', 'knowledge');

export function splitSections(md: string): Section[] {
  const out: Section[] = []; let cur: Section | null = null;
  for (const line of md.split(/\r?\n/)) {
    const m = /^#{2,3}\s+(.*)$/.exec(line);
    if (m) { if (cur && cur.text.trim()) out.push(cur); cur = { title: m[1].trim(), text: '' }; continue; }
    if (cur) cur.text += line + '\n';
  }
  if (cur && cur.text.trim()) out.push(cur);
  return out;
}
const words = (s: string) => String(s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w));

export function loadGuide(file: string, dir = KNOWLEDGE_DIR): Section[] {
  const key = path.join(dir, file);
  if (!cache.has(key)) { let md = ''; try { md = fs.readFileSync(key, 'utf8'); } catch { md = ''; } cache.set(key, splitSections(md)); }
  return cache.get(key)!;
}

export function searchGuide(sections: Section[], query: string, max = 2, maxChars = 2500): { title: string; text: string }[] {
  const q = Array.from(new Set(words(query)));
  if (!q.length) return [];
  const scored = sections.map((s) => {
    const t = words(s.title), b = words(s.text);
    let score = 0; for (const w of q) { if (t.includes(w)) score += 3; score += Math.min(3, b.filter((x) => x === w).length); }
    return { s, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, max);
  return scored.map(({ s }) => ({ title: s.title, text: s.text.trim().slice(0, maxChars) + (s.text.trim().length > maxChars ? '…' : '') }));
}
