// SPDX-License-Identifier: GPL-3.0-or-later
// Dialogs of the Diagram menu: edit subroutine, outsource, break text lines.
import { useState } from 'react';
import { breakElementLines, maxLineLength } from '../core/lang/breakLines';
import { BUILTIN_FUNCS } from '../core/lang/analyser';
import { parseSignature } from '../core/lang/analyze';
import { defaultIncludableName, outsourceHeader, planOutsource, type OutsourceVar } from '../core/lang/outsource';
import { findById, type Element } from '../core/model';
import { useTranslator } from '../i18n';
import { selectedIds, useStore } from '../store/diagramStore';
import { usePrefs } from '../store/prefsStore';
import { actions, subTargets } from './actions';
import { Modal } from './ElementEditor';
import { bare } from './ToolDialogs';

const IDENT = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** Diagram > Edit subroutine: choice of the called or included diagrams, creates missing ones. */
export function EditSubDialog() {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const targets = subTargets();
  const missing = targets.length === 1 && !targets[0].docId;
  return (
    <Modal title={bare(t('editSub'))} onClose={() => s.setDialog(null)} cancelLabel={t('cancel')}
      okLabel={t('editSubCreate')} onOk={missing ? () => actions.openSub(targets[0]) : undefined}>
      {missing ? (
        <>
          <p className="hint">{t('editSubMissing')}</p>
          <p><code className="header-preview">{targets[0].diagram.text[0]}</code></p>
        </>
      ) : (
        <>
          <p className="hint">{t('editSubHint')}</p>
          <div className="sub-choices">
            {targets.map((x) => (
              <button key={x.docId ?? x.callee.name} type="button" className="btn" onClick={() => actions.openSub(x)}>
                <code>{x.diagram.text.join(' ')}</code><span className="hint">{t(x.docId ? 'editSubOpen' : 'editSubCreate')}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

/** Diagram > Outsource: name, parameters and results of the new subroutine. */
export function OutsourceDialog() {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const pool = s.allDocs().map((x) => x.diagram);
  // the proposal is made once: the dialog is modal, so the diagram does not change below it
  const [plan] = useState(() => planOutsource(s.diagram, selectedIds(s.selection), pool));
  const [name, setName] = useState(() => s.freeSubName());
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [incName, setIncName] = useState(() => defaultIncludableName(s.diagram));
  const [anyway, setAnyway] = useState(false);
  const close = () => s.setDialog(null);
  if (!plan) return null;
  const params = plan.params.filter((v) => !off.has(`p ${v.name}`));
  const results = plan.results.filter((v) => !off.has(`r ${v.name}`));
  const n = name.trim();
  const taken = BUILTIN_FUNCS.has(n.toLowerCase()) || pool.some((d) => {
    const sig = parseSignature(d);
    return sig.name.toLowerCase() === n.toLowerCase() && (d.diagramType !== 'sub' || sig.params.length === params.length);
  });
  // an includable that is open may be extended, any other diagram of that name not
  const inc = incName.trim();
  const incTaken = plan.sharedTypes.length > 0 && (inc.toLowerCase() === n.toLowerCase()
    || pool.some((d) => parseSignature(d).name.toLowerCase() === inc.toLowerCase() && (d.diagramType !== 'includable' || d === s.diagram)));
  const error = !IDENT.test(n) || (plan.sharedTypes.length > 0 && !IDENT.test(inc)) ? t('nameInvalid') : taken || incTaken ? t('nameTaken') : '';
  const ok = () => {
    if (error || (plan.jumps.length > 0 && !anyway)) return;
    const done = s.outsource({ name: n, params: params.map((v) => v.name), results: results.map((v) => v.name), includable: inc });
    close();
    if (done) s.notify(t('outsourced'));
  };
  const list = (legend: string, vars: OutsourceVar[], prefix: string) => (
    <fieldset className="radio-row"><legend>{legend}</legend>
      {vars.length === 0 && <span className="hint">{t('outsourceNoVars')}</span>}
      {vars.map((v) => {
        const key = `${prefix} ${v.name}`;
        return (
          <label key={key}><input type="checkbox" checked={!off.has(key)} onChange={() => {
            const next = new Set(off);
            if (!next.delete(key)) next.add(key);
            setOff(next);
          }} /> <code>{v.name}{v.type ? `: ${v.type}` : ''}</code></label>
        );
      })}
    </fieldset>
  );
  return (
    <Modal title={t('outsource')} onClose={close} cancelLabel={t('cancel')} okLabel={t('ok')}
      onOk={!error && (plan.jumps.length === 0 || anyway) ? ok : undefined}>
      {plan.jumps.length > 0 && (
        <div className="editor-warn">
          <p>{t('outsourceJumps')}</p>
          <p>{plan.jumps.map((j, i) => <code key={i} className="jump-item">{j}</code>)}</p>
          <label className="check"><input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} /> {t('outsourceAnyway')}</label>
        </div>
      )}
      <label className="field"><span>{t('outsourceName')}</span>
        <input type="text" value={name} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setName(e.target.value)}
          onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); ok(); } }} /></label>
      {list(t('outsourceParams'), plan.params, 'p')}
      {list(t('outsourceResults'), plan.results, 'r')}
      {plan.sharedTypes.length > 0 && (
        <>
          <label className="field"><span>{t('outsourceIncl')}</span>
            <input type="text" value={incName} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setIncName(e.target.value)} /></label>
          <p className="hint">{t('outsourceInclHint')} <code>{plan.sharedTypes.join(', ')}</code></p>
        </>
      )}
      {error ? <p className="hint editor-warn" role="alert">{error}</p>
        : <div className="field"><span>{t('outsourceHeader')}</span><code className="header-preview">{outsourceHeader(n, params, results)}</code></div>}
    </Modal>
  );
}

/** The limit used last, proposed for the next time (desktop lastWordWrapLimit). */
let lastLimit = 0;

/** Diagram > (Re-)break text lines: wraps long texts at a chosen width. */
export function BreakLinesDialog() {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const ids = selectedIds(s.selection);
  const els = ids.map((id) => findById(s.diagram, id)?.el).filter((e): e is Element => !!e);
  const [onlySel, setOnlySel] = useState(els.length > 0);
  const [deep, setDeep] = useState(true);
  const longest = maxLineLength(onlySel ? els : s.diagram.children, deep || !onlySel);
  const [limit, setLimit] = useState(lastLimit || Math.min(longest, 60));
  const [keep, setKeep] = useState(limit > 0 && limit <= longest);
  const close = () => s.setDialog(null);
  const ok = () => {
    lastLimit = limit;
    const next = breakElementLines(s.diagram, onlySel ? new Set(ids) : undefined, limit, keep, deep);
    close();
    if (next === s.diagram) s.notify(t('breakLinesNone'));
    else s.commit(next);
  };
  return (
    <Modal title={bare(t('breakLines'))} onClose={close} cancelLabel={t('cancel')} okLabel={t('ok')} onOk={ok}>
      <label className="field compact"><span>{t('breakLinesMax')}</span>
        <input type="number" min={0} max={255} step={5} value={limit} onChange={(e) => {
          const v = Math.min(255, Math.max(0, Math.round(+e.target.value) || 0));
          setLimit(v);
          // a limit above the longest line only makes sense for joining broken lines (desktop)
          setKeep(v > 0 && v <= longest);
        }} /></label>
      <p className="hint">{t('breakLinesLongest')}: {longest}</p>
      {els.length > 0 && (
        <fieldset className="radio-row">
          <label><input type="radio" name="breakScope" checked={onlySel} onChange={() => setOnlySel(true)} /> {t('breakLinesSel')}</label>
          <label><input type="radio" name="breakScope" checked={!onlySel} onChange={() => setOnlySel(false)} /> {t('breakLinesAll')}</label>
        </fieldset>
      )}
      {onlySel && <label className="check"><input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} /> {t('breakLinesDeep')}</label>}
      <label className="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> {t('breakLinesKeep')}</label>
      <p className="hint">{t('breakLinesHint')}</p>
    </Modal>
  );
}
