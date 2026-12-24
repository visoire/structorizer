// @vitest-environment jsdom
// Translator (File > Translator): validation, live texts, file formats; bridge to the native wrappers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureLocale, LANGS, liveEditLang, setTranslationEdits, translationEdits, translator } from '../src/i18n';
import { en } from '../src/i18n/en';
import { cleanTexts, fromJson, isLangCode, localeConst, textProblem, TKEYS, toJson, toLocaleFile } from '../src/i18n/translation';
import { adoptNativeFile, bindNativeFiles, hasNativeSave, nativeSave } from '../src/ui/nativeBridge';

afterEach(() => setTranslationEdits({ on: false, sets: {} }));

describe('translation texts', () => {
  it('rejects empty texts, desktop mnemonics and lost dots', () => {
    expect(textProblem('save', 'Spara')).toBeNull();
    expect(textProblem('save', '  ')).toBe('empty');
    expect(textProblem('save', '@o Spara')).toBe('placeholder');
    expect(textProblem('save', '&Spara')).toBe('placeholder');
    expect(textProblem('save', 'Spara & stäng')).toBeNull();
    expect(textProblem('open', 'Öppna')).toBe('dots');
    expect(textProblem('open', 'Öppna ...')).toBeNull();
    // the English texts obey the rules themselves
    expect(TKEYS.filter((k) => textProblem(k, en[k]))).toEqual([]);
  });

  it('accepts every shipped translation', async () => {
    for (const { id } of LANGS) {
      const dict = await ensureLocale(id);
      expect(TKEYS.filter((k) => dict[k] !== undefined && textProblem(k, dict[k])), id).toEqual([]);
    }
  });

  it('drops unknown keys and invalid texts', () => {
    expect(cleanTexts({ save: 'Spara', nope: 'x', open: 'Öppna', toString: 'x', redo: 5 })).toEqual({ texts: { save: 'Spara' }, skipped: 4 });
    expect(cleanTexts(null)).toEqual({ texts: {}, skipped: 0 });
  });
});

describe('own texts in the running program', () => {
  it('replaces single texts of a language and can be switched off', async () => {
    await ensureLocale('de');
    const before = translator('de')('save');
    setTranslationEdits({ on: true, sets: { de: { texts: { save: 'Sichern' } } } });
    expect(translator('de')('save')).toBe('Sichern');
    expect(translator('de')('redo')).toBe('Wiederholen');
    expect(translator('en')('save')).toBe('Save');
    expect(JSON.parse(localStorage.getItem('structorizer-web:translation')!).sets.de.texts).toEqual({ save: 'Sichern' });
    setTranslationEdits({ ...translationEdits(), on: false });
    expect(translator('de')('save')).toBe(before);
  });

  it('shows a new language in place of English', () => {
    setTranslationEdits({ on: true, newLang: 'sv', sets: { sv: { name: 'Svenska', texts: { save: 'Spara' } } } });
    expect(liveEditLang('en')).toBe('sv');
    expect(translator('en')('save')).toBe('Spara');
    expect(translator('en')('redo')).toBe('Redo');
    expect(liveEditLang('fr')).toBeNull();
  });

  it('ignores damaged stored texts at start', async () => {
    localStorage.setItem('structorizer-web:translation', '{"on":true,"newLang":"xx","sets":{"de":{"texts":{"save":"","undo":"Zurück"}},"../x":{"texts":{}}}}');
    vi.resetModules();
    const fresh = await import('../src/i18n');
    expect(fresh.translationEdits()).toEqual({ on: true, sets: { de: { texts: { undo: 'Zurück' } } } });
    expect(fresh.translator('de')('undo')).toBe('Zurück');
  });
});

describe('translation files', () => {
  it('writes a locale file that contains every key', () => {
    const file = toLocaleFile('pt-br', { save: "Salvar 'já' \\", 'm.file': 'Arquivo' });
    expect(file).toMatch(/^import type \{ Dict \} from '\.\.\/en';\n\nexport const ptBr: Dict = \{\n/);
    expect(file).toContain("  'm.file': 'Arquivo',\n");
    // evaluate the object literal: escapes and key quoting are correct
    const dict = new Function(`return {${file.slice(file.indexOf('= {') + 3, file.lastIndexOf('};'))}}`)() as Record<string, string>;
    expect(dict).toEqual({ ...en, save: "Salvar 'já' \\", 'm.file': 'Arquivo' });
    expect(toLocaleFile('sv', {}, true)).toMatch(/^\/\/ New language/);
  });

  it('knows language codes and names the constant like the shipped files', () => {
    expect(['de', 'pt-br', 'zh-tw', 'gsw'].every(isLangCode)).toBe(true);
    expect(['', 'D', 'deutsch', 'de/..', 'de-'].some(isLangCode)).toBe(false);
    expect(localeConst('zh-tw')).toBe('zhTw');
    expect(localeConst('is')).toBe('isDict');
  });

  it('reads its JSON files and refuses others', () => {
    const got = fromJson(toJson('sv', 'Svenska', { save: 'Spara' }));
    expect(got).toMatchObject({ lang: 'sv', name: 'Svenska', skipped: 0 });
    expect(got.texts.save).toBe('Spara');
    expect(Object.keys(got.texts)).toHaveLength(TKEYS.length);
    expect(fromJson('{"format":"structorizer-translation","lang":"sv","texts":{"save":"","redo":"Gör om"}}')).toEqual({ lang: 'sv', name: 'sv', texts: { redo: 'Gör om' }, skipped: 1 });
    expect(() => fromJson('{"lang":"de"}')).toThrow();
    expect(() => fromJson('no json')).toThrow();
  });
});

describe('native wrappers', () => {
  const w = window as unknown as { __structorizerOpen?: unknown[]; webkit?: unknown };
  afterEach(() => { delete w.__structorizerOpen; delete w.webkit; });

  it('opens waiting and later files and saves them in place', async () => {
    const got: File[] = [];
    w.__structorizerOpen = [{ name: 'a.nsd', base64: btoa('<a/>'), token: 'T1' }];
    const stop = bindNativeFiles((f) => got.push(...f));
    w.__structorizerOpen.push({ name: 'b.nsd', base64: btoa('<b/>') });
    window.dispatchEvent(new Event('structorizer:open'));
    stop();
    expect(got.map((f) => f.name)).toEqual(['a.nsd', 'b.nsd']);

    expect(hasNativeSave()).toBe(false);
    const sent: { name: string; base64: string; token?: string }[] = [];
    w.webkit = { messageHandlers: { structorizerSave: { postMessage: async (m: (typeof sent)[0]) => { sent.push(m); return { name: m.name, token: m.token ?? 'T2' }; } } } };
    expect(hasNativeSave()).toBe(true);
    const docA = {}, docB = {};
    adoptNativeFile(docA, got[0]);
    adoptNativeFile(docB, got[1]);
    // jsdom's Blob has no arrayBuffer()
    const blob = (s: string) => ({ arrayBuffer: async () => new TextEncoder().encode(s).buffer }) as unknown as Blob;
    await nativeSave(blob('ä'), 'a.nsd', docA);
    await nativeSave(blob('x'), 'b.nsd', docB);
    await nativeSave(blob('x'), 'b.nsd', docB);
    await nativeSave(blob('x'), 'a.nsd', docA, true);
    expect(sent.map((m) => m.token)).toEqual(['T1', undefined, 'T2', undefined]);
    expect(sent[0].base64).toBe('w6Q=');
  });
});
