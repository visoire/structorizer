// SPDX-License-Identifier: GPL-3.0-or-later
// File > Translator ... (desktop lu.fisch.structorizer.locales.Translator): edits the texts of the
// user interface, shows them live and exports them as a locale file for the project.
import { memo, useEffect, useMemo, useState } from 'react';
import { ensureLocale, LANGS, setTranslationEdits, translationEdits, useTranslator, type Lang, type T } from '../i18n';
import { en, type Dict } from '../i18n/en';
import { fromJson, isLangCode, textProblem, TKEYS, toJson, toLocaleFile, type Texts, type TranslationKey } from '../i18n/translation';
import { useStore } from '../store/diagramStore';
import { usePrefs } from '../store/prefsStore';
import { Modal } from './ElementEditor';
import { downloadBlob, pickFile } from './exporters';
import { bare } from './ToolDialogs';

type Filter = 'all' | 'open' | 'changed';
const FILTERS = [['all', 'trAll'], ['open', 'trOpen'], ['changed', 'trChanged']] as const;
const PROBLEM = { empty: 'trEmpty', placeholder: 'trPlaceholder', dots: 'trDots' } as const;

const builtIn = (lang: string) => LANGS.some((l) => l.id === lang);

/** One text. An invalid text stays in the field with a message, the last valid one stays in use. */
const Row = memo(function Row({ k, base, own, t, onChange }: {
  k: TranslationKey; base: string; own: string | undefined; t: T; onChange: (k: TranslationKey, v: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? own ?? base;
  const problem = textProblem(k, value);
  const edit = (raw: string) => {
    const v = raw.replace(/\r?\n/g, ' ');
    if (textProblem(k, v)) { setDraft(v); return; }
    setDraft(null);
    onChange(k, v);
  };
  return (
    <div className={'tr-row' + (own !== undefined ? ' changed' : '')} role="row">
      <div role="cell" className="tr-source"><code>{k}</code><span lang="en">{en[k]}</span></div>
      <div role="cell" className="tr-target">
        <textarea rows={Math.min(6, Math.ceil(value.length / 34) || 1)} value={value} aria-label={`${k}: ${en[k]}`} aria-invalid={!!problem}
          onChange={(e) => edit(e.target.value)} />
        {(own !== undefined || draft !== null) && (
          <button type="button" className="btn small" aria-label={`${t('undo')}: ${k}`} title={t('undo')}
            onClick={() => { setDraft(null); onChange(k, null); }}>↺</button>
        )}
        {problem && <p className="tr-problem" role="status">{t(PROBLEM[problem])}</p>}
      </div>
    </div>
  );
});

export default function TranslatorDialog() {
  const s = useStore();
  const p = usePrefs();
  const t = useTranslator(p.lang); // also renders again when the own texts change
  const edits = translationEdits();
  const [lang, setLang] = useState<string>(() => (p.lang !== 'en' ? p.lang : edits.newLang ?? 'de'));
  const [shipped, setShipped] = useState<{ lang: string; dict: Dict } | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<{ code: string; name: string } | null>(null);
  // remounts the rows after an import or reset, so that no unsaved draft hides the new text
  const [rev, setRev] = useState(0);

  useEffect(() => {
    let live = true;
    if (!builtIn(lang)) setShipped({ lang, dict: en });
    else void ensureLocale(lang as Lang).then((dict) => { if (live) setShipped({ lang, dict }); });
    return () => { live = false; };
  }, [lang]);

  const base = shipped?.lang === lang ? shipped.dict : null;
  const own: Texts = edits.sets[lang]?.texts ?? {};
  const name = LANGS.find((l) => l.id === lang)?.name ?? edits.sets[lang]?.name ?? lang;
  const live = edits.on && (builtIn(lang) ? p.lang === lang : p.lang === 'en' && edits.newLang === lang);

  const store = (next: ReturnType<typeof translationEdits>) => {
    if (!setTranslationEdits(next)) s.notify(t('filesFull'), 'error');
  };
  const storeTexts = (code: string, texts: Texts, newName?: string) => {
    const now = translationEdits();
    const sets = { ...now.sets };
    if (builtIn(code) && Object.keys(texts).length === 0) delete sets[code];
    else sets[code] = builtIn(code) ? { texts } : { name: newName ?? sets[code]?.name ?? code, texts };
    store({ ...now, sets });
  };
  const change = useMemo(() => (k: TranslationKey, v: string | null) => {
    const texts = { ...translationEdits().sets[lang]?.texts };
    if (v === null || v === (base?.[k] ?? en[k])) delete texts[k];
    else texts[k] = v;
    storeTexts(lang, texts);
    // storeTexts reads the current state itself
  }, [lang, base]);

  const passes = (k: TranslationKey, f: Filter) => {
    if (f === 'changed') return own[k] !== undefined;
    return f === 'all' || !base || (own[k] ?? base[k] ?? en[k]) === en[k];
  };
  const counts = { all: TKEYS.length, open: TKEYS.filter((k) => passes(k, 'open')).length, changed: Object.keys(own).length };
  // the list is a snapshot: a row must not vanish while its text is being typed
  const keys = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TKEYS.filter((k) => passes(k, filter)
      && (!q || [k, en[k], own[k] ?? base?.[k] ?? ''].some((x) => x.toLowerCase().includes(q))));
  }, [lang, base, filter, query, rev]);

  const setLive = (on: boolean) => {
    const now = translationEdits();
    if (on) p.set({ lang: builtIn(lang) ? (lang as Lang) : 'en' });
    store({ ...now, on, ...(on && !builtIn(lang) ? { newLang: lang, sets: { ...now.sets, [lang]: now.sets[lang] ?? { name, texts: {} } } } : {}) });
  };
  const addLanguage = () => {
    if (!adding) return;
    const code = adding.code.trim().toLowerCase().replace(/_/g, '-');
    if (!isLangCode(code) || code === 'en') return;
    if (!builtIn(code)) storeTexts(code, translationEdits().sets[code]?.texts ?? {}, adding.name.trim() || code);
    setLang(code);
    setAdding(null);
  };
  const importJson = async () => {
    const [file] = await pickFile('.json,application/json');
    if (!file) return;
    try {
      const got = fromJson(await file.text());
      const shippedTexts: Texts = builtIn(got.lang) ? await ensureLocale(got.lang as Lang) : en;
      const texts = { ...translationEdits().sets[got.lang]?.texts };
      for (const k of Object.keys(got.texts) as TranslationKey[]) {
        if (got.texts[k] === (shippedTexts[k] ?? en[k])) delete texts[k]; else texts[k] = got.texts[k];
      }
      storeTexts(got.lang, texts, got.name);
      setLang(got.lang);
      setRev((r) => r + 1);
      s.notify(`${t('trImported')}: ${Object.keys(got.texts).length}${got.skipped ? `, ${t('trSkipped')}: ${got.skipped}` : ''}`, got.skipped ? 'info' : 'success');
    } catch {
      s.notify(t('trBadFile'), 'error');
    }
  };
  const reset = () => {
    if (!window.confirm(`${t('trReset')}? (${name}: ${counts.changed})`)) return;
    const now = translationEdits();
    const sets = { ...now.sets };
    delete sets[lang];
    store({ ...now, sets, newLang: now.newLang === lang ? undefined : now.newLang });
    setRev((r) => r + 1);
    if (!builtIn(lang)) setLang('de');
  };
  const download = (text: string, file: string, type: string) => downloadBlob(new Blob([text], { type: `${type};charset=utf-8` }), file);
  const all = (): Texts => ({ ...base, ...own });

  return (
    <Modal title={bare(t('translator'))} onClose={() => s.setDialog(null)} cancelLabel={t('close')} wide>
      <p className="hint">{t('trHint')}</p>
      <div className="tr-bar">
        <label className="field compact"><span>{t('language')}</span>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {LANGS.filter((l) => l.id !== 'en').map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            {Object.entries(edits.sets).filter(([l]) => !builtIn(l)).map(([l, x]) => <option key={l} value={l}>{x.name ?? l} ({l})</option>)}
          </select></label>
        <button type="button" className="btn" aria-expanded={!!adding} onClick={() => setAdding(adding ? null : { code: '', name: '' })}>{t('trNew')}</button>
        <label className="field compact tr-search"><span>{t('find')}</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      </div>
      {adding && (
        <div className="tr-bar tr-new">
          <label className="field compact"><span>{t('trCode')}</span>
            <input type="text" value={adding.code} maxLength={12} autoCapitalize="none" autoCorrect="off" spellCheck={false}
              onChange={(e) => setAdding({ ...adding, code: e.target.value })} /></label>
          <label className="field compact"><span>{t('trName')}</span>
            <input type="text" value={adding.name} maxLength={40} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></label>
          <button type="button" className="btn primary" disabled={!isLangCode(adding.code.trim().toLowerCase().replace(/_/g, '-'))} onClick={addLanguage}>{t('ok')}</button>
        </div>
      )}
      <label className="check"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> {t(builtIn(lang) ? 'trLive' : 'trLiveNew')}</label>
      <div className="row-actions tr-actions">
        <button type="button" className="btn primary" disabled={!base} onClick={() => download(toLocaleFile(lang, all(), !builtIn(lang)), `${lang}.ts`, 'text/plain')}>{t('trExport')} (.ts)</button>
        <button type="button" className="btn" disabled={!base} onClick={() => download(toJson(lang, name, all()), `structorizer-${lang}.json`, 'application/json')}>{t('export')} (.json)</button>
        <button type="button" className="btn" onClick={() => void importJson()}>{t('import')} (.json) ...</button>
        <button type="button" className="btn danger" disabled={!edits.sets[lang]} onClick={reset}>{t('trReset')}</button>
      </div>
      <div className="tabs tr-tabs" role="tablist">
        {FILTERS.map(([f, label]) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => { setFilter(f); setRev((r) => r + 1); }}>{t(label)} ({counts[f]})</button>
        ))}
      </div>
      {base && (
        <div className="tr-table" role="table" aria-label={name} key={`${lang}:${rev}`} lang={lang}>
          {keys.map((k) => <Row key={k} k={k} base={base[k] ?? en[k]} own={own[k]} t={t} onChange={change} />)}
          {keys.length === 0 && <p className="hint">{t('noMatches')}</p>}
        </div>
      )}
    </Modal>
  );
}
