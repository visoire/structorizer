// SPDX-License-Identifier: GPL-3.0-or-later
// Smaller dialogs of the Debug, Preferences and File menus.
import { useState } from 'react';
import { findById } from '../core/model';
import { CHECKS, isCheckOn, type CheckGroup } from '../core/lang/checks';
import { useTranslator, type TKey } from '../i18n';
import { useStore } from '../store/diagramStore';
import { useExecStore } from '../store/execStore';
import { browserFs, useFiles } from '../store/fileStore';
import { usePrefs } from '../store/prefsStore';
import { Modal } from './ElementEditor';
import { downloadBlob, pickFile } from './exporters';

export const bare = (label: string) => label.replace(/\s*\.\.\.$/, '');

/** Debug > Specify break trigger ... (desktop Ctrl+Alt+B) */
export function BreakTriggerDialog() {
  const s = useStore();
  const ex = useExecStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const id = s.selection?.t === 'el' ? s.selection.id : '';
  const el = id ? findById(s.diagram, id)?.el : undefined;
  const [count, setCount] = useState(ex.triggers.get(id) ?? 0);
  const close = () => s.setDialog(null);
  return (
    <Modal title={bare(t('breakTrigger'))} onClose={close} cancelLabel={t('cancel')} okLabel={t('ok')}
      onOk={el ? () => { ex.setTrigger(id, count); close(); } : undefined}>
      {el && <p className="hint"><code>{el.text[0] || t('kind.forever')}</code></p>}
      <label className="field compact"><span>{t('breakTriggerCount')}</span>
        <input type="number" min={0} max={1000000} value={count} onChange={(e) => setCount(Math.max(0, Math.round(+e.target.value) || 0))} /></label>
      <p className="hint">{t('breakTriggerHint')}</p>
    </Modal>
  );
}

/** Debug > Files ...: the virtual file system behind fileOpen() and the other file routines. */
export function FilesDialog() {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  useFiles((f) => f.rev);
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const files = browserFs.list();
  const store = (name: string, content: string) => {
    if (!browserFs.write(name, content)) s.notify(t('filesFull'), 'error');
  };
  const add = async () => {
    for (const f of await pickFile('.txt,.csv,.dat,.json,text/*', true)) store(f.name, await f.text());
  };
  return (
    <Modal title={bare(t('files'))} onClose={() => s.setDialog(null)} cancelLabel={t('close')} wide>
      <p className="hint">{t('filesHint')}</p>
      {files.length === 0 ? <p className="hint">{t('filesEmpty')}</p> : (
        <table className="keys files">
          <tbody>
            {files.map((f) => (
              <tr key={f.name}>
                <td><button type="button" className="linklike" onClick={() => { setOpen(f.name); setText(browserFs.read(f.name) ?? ''); }}><code>{f.name}</code></button></td>
                <td className="hint">{f.size}</td>
                <td className="row-actions">
                  <button type="button" className="btn small" onClick={() => downloadBlob(new Blob([browserFs.read(f.name) ?? ''], { type: 'text/plain;charset=utf-8' }), f.name.split('/').pop()!)}>{t('downloadCode')}</button>
                  <button type="button" className="btn small" onClick={() => { browserFs.remove(f.name); if (open === f.name) setOpen(null); }}>{t('delete')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open !== null && (
        <label className="field"><span><code>{open}</code></span>
          <textarea rows={8} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => store(open, text)} /></label>
      )}
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => void add()}>{t('import')} ...</button>
      </div>
    </Modal>
  );
}

/** Preferences > Analyser ...: switches every check on or off (desktop AnalyserPreferences). */
export function AnalyserDialog() {
  const s = useStore();
  const p = usePrefs();
  const t = useTranslator(p.lang);
  const [tab, setTab] = useState<CheckGroup>('algorithmic');
  const toggle = (code: string) => {
    const on = !isCheckOn(code, { checks: p.analyserChecks });
    p.set({ analyserChecks: { ...p.analyserChecks, [code]: on }, ...(code === 'A34' && on ? { tourStep: 1 } : {}) });
  };
  return (
    <Modal title={bare(t('analyserPrefs'))} onClose={() => s.setDialog(null)} cancelLabel={t('close')} wide>
      <label className="check"><input type="checkbox" checked={p.analyserWarnings} onChange={() => p.toggle('analyserWarnings')} /> {t('analyseStructogram')}</label>
      <label className="check"><input type="checkbox" checked={p.analyserMarks} onChange={() => p.toggle('analyserMarks')} /> {t('analyserMarks')}</label>
      <div className="tabs" role="tablist">
        {(['algorithmic', 'syntax', 'naming', 'tutoring'] as const).map((g) => (
          <button key={g} type="button" role="tab" aria-selected={tab === g} onClick={() => setTab(g)}>{t(`chkTab.${g}`)}</button>
        ))}
      </div>
      <div className="check-list">
        {CHECKS.filter((x) => x.group === tab).map((x) => (
          <label key={x.code} className="check">
            <input type="checkbox" checked={isCheckOn(x.code, { checks: p.analyserChecks })} onChange={() => toggle(x.code)} />
            <span className="analyser-code">{x.code}</span> {t(`chk.${x.code}` as TKey)}
          </label>
        ))}
      </div>
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => p.set({ analyserChecks: {} })}>{t('prefsReset')}</button>
      </div>
    </Modal>
  );
}
