// Builds a PDF of the signed-in user's journals and mirrors and opens the iOS share sheet.
//
// Mirror rows in production span many schema generations (challenging_verse vs
// invitation_to_growth, string vs object fields, themes as string, legacy Day 1
// observations arrays, two screen_4 layouts). The renderer below handles the known
// fields explicitly and falls back to printing any remaining text it finds, so no
// variant renders as broken markup. Empty journals and mirrors are skipped.

import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase } from '../supabase/client';

const PAGE_SIZE = 1000;

type Row = Record<string, any>;

// ─── Data ────────────────────────────────────────────────────────────────────

async function fetchAll(table: string, columns: string, userId: string, extra?: (q: any) => any): Promise<Row[]> {
  if (!supabase) throw new Error('Supabase not initialized');
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from(table)
      .select(columns)
      .eq('custom_user_id', userId)
      .order('created_at', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (extra) query = extra(query);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

export async function fetchExportData(userId: string) {
  const [journals, mirrors] = await Promise.all([
    fetchAll('journals', 'id, created_at, content, prompt_text', userId),
    fetchAll(
      'mirrors',
      'id, created_at, mirror_type, screen_1_themes, screen_2_biblical, screen_3_observations, screen_4_suggestions',
      userId,
      (q) => q.eq('status', 'completed')
    ),
  ]);
  return {
    journals: journals.filter((j) => isNonEmptyString(j.content)),
    mirrors: mirrors
      .map((m) => ({ ...m, html: renderMirrorBody(m) }))
      .filter((m) => m.html.length > 0),
  };
}

// ─── Text helpers ────────────────────────────────────────────────────────────

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function escapeHtml(v: string): string {
  return v
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function p(v: unknown, cls = ''): string {
  return isNonEmptyString(v) ? `<p${cls ? ` class="${cls}"` : ''}>${escapeHtml(v.trim())}</p>` : '';
}

function h(level: 3 | 4, v: unknown): string {
  return isNonEmptyString(v) ? `<h${level}>${escapeHtml(v.trim())}</h${level}>` : '';
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v === 'string' && /^\s*[[{]/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

// Keys that are AI-generated headings or noise rather than content.
const SKIP_KEYS = new Set(['title', 'subtitle']);
const NOISE_KEY = /^application_\d+$/;

// Prints any text in an unknown value, recursively.
function renderGeneric(v: unknown, handled: Set<string> = new Set()): string {
  v = parseMaybeJson(v);
  if (isNonEmptyString(v)) return p(v);
  if (Array.isArray(v)) return v.map((item) => renderGeneric(item)).join('');
  if (v && typeof v === 'object') {
    return Object.entries(v as Row)
      .filter(([k]) => !handled.has(k) && !SKIP_KEYS.has(k) && !NOISE_KEY.test(k))
      .map(([k, val]) => {
        const body = renderGeneric(val);
        return body ? h(4, humanize(k)) + body : '';
      })
      .join('');
  }
  return '';
}

function humanize(key: string): string {
  const s = key.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function section(title: string, body: string): string {
  return body ? `<section>${h(3, title)}${body}</section>` : '';
}

// ─── Mirror sections ─────────────────────────────────────────────────────────

function renderThemes(raw: unknown): string {
  const s = parseMaybeJson(raw);
  if (isNonEmptyString(s)) return p(s);
  if (!s || typeof s !== 'object') return '';
  const obj = s as Row;
  let out = '';
  const themes = parseMaybeJson(obj.themes);
  if (Array.isArray(themes)) {
    for (const t of themes) {
      if (isNonEmptyString(t)) {
        out += p(t);
      } else if (t && typeof t === 'object') {
        const name = isNonEmptyString(t.name) ? escapeHtml(t.name.trim()) : '';
        const freq = isNonEmptyString(t.frequency) ? ` <span class="muted">(${escapeHtml(t.frequency.trim())})</span>` : '';
        const desc = p(t.description);
        if (name || desc) out += `<div class="item">${name ? `<p class="strong">${name}${freq}</p>` : ''}${desc}</div>`;
      }
    }
  } else {
    out += renderGeneric(themes);
  }
  if (isNonEmptyString(obj.insight)) out += h(4, 'Insight') + p(obj.insight);
  out += renderGeneric(obj, new Set(['themes', 'insight']));
  return out;
}

function renderVerse(label: string, raw: unknown, noteKeys: string[]): string {
  const v = parseMaybeJson(raw);
  if (isNonEmptyString(v)) return h(4, label) + p(v);
  if (!v || typeof v !== 'object') return '';
  const obj = v as Row;
  const note = noteKeys.map((k) => obj[k]).find(isNonEmptyString);
  const body =
    p(obj.reference, 'strong') +
    (isNonEmptyString(obj.text) ? `<blockquote>${escapeHtml(obj.text.trim())}</blockquote>` : '') +
    p(note);
  return body ? h(4, label) + body : '';
}

function renderBiblical(raw: unknown): string {
  const s = parseMaybeJson(raw);
  if (isNonEmptyString(s)) return p(s);
  if (!s || typeof s !== 'object') return '';
  const obj = s as Row;
  let out = '';

  const story = parseMaybeJson(obj.parallel_story);
  if (isNonEmptyString(story)) {
    out += h(4, isNonEmptyString(obj.character) ? obj.character : 'Parallel story') + p(story);
  } else if (story && typeof story === 'object') {
    const st = story as Row;
    const body = p(st.story) + p(st.connection);
    if (body) out += h(4, isNonEmptyString(st.character) ? st.character : 'Parallel story') + body;
  }

  out += renderVerse('Encouraging verse', obj.encouraging_verse, ['application', 'why_it_fits']);
  out += renderVerse('Invitation to growth', obj.invitation_to_growth ?? obj.challenging_verse, ['invitation', 'application']);

  out += renderGeneric(
    obj,
    new Set(['parallel_story', 'character', 'encouraging_verse', 'invitation_to_growth', 'challenging_verse'])
  );
  return out;
}

const OBSERVATION_LABELS: [string, string][] = [
  ['self_perception', 'How you see yourself'],
  ['god_perception', 'How you see God'],
  ['others_perception', 'How you see others'],
  ['blind_spots', 'Blind spots'],
  ['growth_areas', 'Growth areas'],
  ['growth_pattern', 'Growth pattern'],
];

function renderObservations(raw: unknown): string {
  const s = parseMaybeJson(raw);
  if (isNonEmptyString(s)) return p(s);
  if (!s || typeof s !== 'object') return '';
  const obj = s as Row;
  let out = '';
  for (const [key, label] of OBSERVATION_LABELS) {
    const v = parseMaybeJson(obj[key]);
    if (isNonEmptyString(v)) {
      out += h(4, label) + p(v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Row;
      const body = p(o.observation) + renderGeneric(o, new Set(['observation']));
      if (body) out += h(4, label) + body;
    }
  }
  out += renderGeneric(obj, new Set(OBSERVATION_LABELS.map(([k]) => k)));
  return out;
}

function renderMirrorBody(m: Row): string {
  return (
    section('Themes', renderThemes(m.screen_1_themes)) +
    section('Biblical reflection', renderBiblical(m.screen_2_biblical)) +
    section('Observations', renderObservations(m.screen_3_observations)) +
    section('Suggestions', renderGeneric(m.screen_4_suggestions))
  );
}

// ─── Document ────────────────────────────────────────────────────────────────

const STYLES = `
  @page { margin: 54px 54px; }
  body { font-family: -apple-system, 'Helvetica Neue', sans-serif; color: #273047; font-size: 12pt; line-height: 1.5; }
  .cover { text-align: center; padding-top: 220px; page-break-after: always; }
  .cover h1 { font-size: 32pt; margin: 0 0 12px; }
  .cover p { color: #505970; margin: 4px 0; }
  h2.part { font-size: 22pt; border-bottom: 2px solid #0866E2; padding-bottom: 6px; margin: 0 0 24px; page-break-before: always; }
  h2.part.first { page-break-before: auto; }
  .entry { margin-bottom: 28px; }
  .date { font-weight: 700; font-size: 13pt; margin: 0 0 4px; }
  .prompt { font-style: italic; color: #505970; margin: 0 0 8px; }
  .content { white-space: pre-wrap; margin: 0; }
  .mirror { page-break-before: always; }
  .mirror.first { page-break-before: auto; }
  .mirror h2 { font-size: 18pt; margin: 0 0 16px; }
  section { margin-bottom: 16px; }
  h3 { font-size: 14pt; color: #0866E2; margin: 18px 0 6px; }
  h4 { font-size: 12pt; margin: 12px 0 4px; }
  p { margin: 0 0 8px; white-space: pre-wrap; }
  .strong { font-weight: 700; }
  .muted { color: #505970; font-weight: 400; }
  .item { margin-bottom: 10px; }
  blockquote { margin: 4px 0 8px; padding-left: 12px; border-left: 3px solid #F3A941; font-style: italic; }
`;

export function buildHtml(
  name: string,
  journals: Row[],
  mirrors: (Row & { html: string })[]
): string {
  const journalHtml = journals
    .map(
      (j) => `<div class="entry">
        <p class="date">${escapeHtml(formatDate(j.created_at))}</p>
        ${isNonEmptyString(j.prompt_text) ? `<p class="prompt">${escapeHtml(j.prompt_text.trim())}</p>` : ''}
        <p class="content">${escapeHtml(j.content.trim())}</p>
      </div>`
    )
    .join('');

  const mirrorHtml = mirrors
    .map(
      (m, i) => `<div class="mirror${i === 0 ? ' first' : ''}">
        <h2>${m.mirror_type === 'day_1' ? 'Day 1 Mirror' : 'Mirror'} · ${escapeHtml(formatDate(m.created_at))}</h2>
        ${m.html}
      </div>`
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLES}</style></head><body>
    <div class="cover">
      <h1>My Oxbow Journal</h1>
      <p>${escapeHtml(name)}</p>
      <p>Exported ${escapeHtml(formatDate(new Date().toISOString()))}</p>
      <p>${journals.length} journal${journals.length === 1 ? '' : 's'} · ${mirrors.length} mirror${mirrors.length === 1 ? '' : 's'}</p>
    </div>
    ${journals.length ? `<h2 class="part first">Journals</h2>${journalHtml}` : ''}
    ${mirrors.length ? `<h2 class="part${journals.length ? '' : ' first'}">Mirrors</h2>${mirrorHtml}` : ''}
  </body></html>`;
}

function safeFileName(name: string | null | undefined): string {
  const cleaned = (name ?? '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return cleaned ? `Oxbow-Journal-${cleaned}.pdf` : 'Oxbow-Journal.pdf';
}

// Returns false when the user has nothing to export.
export async function exportAndShare(userId: string, displayName: string | null): Promise<boolean> {
  const { journals, mirrors } = await fetchExportData(userId);
  if (journals.length === 0 && mirrors.length === 0) return false;

  const html = buildHtml(displayName?.trim() || 'Oxbow Journal', journals, mirrors);
  const { uri } = await Print.printToFileAsync({ html });

  const target = `${FileSystem.cacheDirectory}${safeFileName(displayName)}`;
  await FileSystem.deleteAsync(target, { idempotent: true });
  await FileSystem.moveAsync({ from: uri, to: target });

  await Sharing.shareAsync(target, {
    mimeType: 'application/pdf',
    UTI: 'com.adobe.pdf',
    dialogTitle: 'Save your Oxbow Journal',
  });
  return true;
}
