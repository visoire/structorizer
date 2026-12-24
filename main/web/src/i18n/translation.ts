// SPDX-License-Identifier: GPL-3.0-or-later
// Own translations made in the Translator: validation, the locale file format and the JSON format.
import { en, type Dict } from './en';

export type TranslationKey = keyof Dict;
export type Texts = Partial<Dict>;

export const TKEYS = Object.keys(en) as TranslationKey[];

export type TextProblem = 'empty' | 'placeholder' | 'dots';

/** The rules of tests/i18n.test.ts: a text that breaks them is neither shown nor exported. */
export function textProblem(key: TranslationKey, value: string): TextProblem | null {
  if (!value.trim()) return 'empty';
  // "@o" and "&File" are menu mnemonics of the desktop language files, they mean nothing here
  if (/@([a-z]|\{)/.test(value) || /(?:^|\s)&[A-Za-z]/.test(value)) return 'placeholder';
  // "Open ...": the dots announce a dialog, and code strips them for its title
  if (en[key].endsWith('...') && !value.endsWith('...')) return 'dots';
  return null;
}

/** Keeps the known keys with valid texts. */
export function cleanTexts(raw: unknown): { texts: Texts; skipped: number } {
  const texts: Texts = {};
  let skipped = 0;
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (Object.hasOwn(en, k) && typeof v === 'string' && !textProblem(k as TranslationKey, v)) texts[k as TranslationKey] = v;
      else skipped++;
    }
  }
  return { texts, skipped };
}

/** Language codes as the locale files use them: de, pt-br, zh-tw. */
export const isLangCode = (s: string): boolean => /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s);

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
const RESERVED = new Set(['as', 'do', 'if', 'in', 'is', 'of', 'new', 'for', 'let', 'try', 'var']);

/** Name of the exported constant: de, ptBr, zhTw. */
export function localeConst(lang: string): string {
  const id = lang.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  return RESERVED.has(id) ? `${id}Dict` : id;
}

/** A complete `src/i18n/locales/<lang>.ts`; texts without translation stay English. */
export function toLocaleFile(lang: string, texts: Texts, newLanguage = false): string {
  const name = localeConst(lang);
  const rows = TKEYS.map((k) => `  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : quote(k)}: ${quote(texts[k] ?? en[k])},`);
  return [
    ...(newLanguage ? ['// New language: register it in Lang, LANGS and LOADERS of src/i18n/index.ts.'] : []),
    "import type { Dict } from '../en';",
    '',
    `export const ${name}: Dict = {`,
    ...rows,
    '};',
    '',
  ].join('\n');
}

const FORMAT = 'structorizer-translation';

export function toJson(lang: string, name: string, texts: Texts): string {
  const all = Object.fromEntries(TKEYS.map((k) => [k, texts[k] ?? en[k]]));
  return JSON.stringify({ format: FORMAT, lang, name, texts: all }, null, 2) + '\n';
}

export interface ImportedTranslation { lang: string; name: string; texts: Texts; skipped: number }

/** Reads a file of toJson(). Unknown keys and invalid texts are counted, not taken over. */
export function fromJson(json: string): ImportedTranslation {
  const raw = JSON.parse(json) as { format?: unknown; lang?: unknown; name?: unknown; texts?: unknown } | null;
  if (raw?.format !== FORMAT || typeof raw.lang !== 'string' || !isLangCode(raw.lang)) throw new Error('No translation file');
  return { lang: raw.lang, name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.lang, ...cleanTexts(raw.texts) };
}
