// SPDX-License-Identifier: GPL-3.0-or-later
// Dialogs for the arrangement groups: groups of a diagram, new group from a selection, rename, group info.
import { useState } from 'react';
import { congruentGroups, GROUP_COLORS, groupReport, signatureText } from '../core/arrange';
import { useTranslator } from '../i18n';
import { useStore } from '../store/diagramStore';
import { usePrefs } from '../store/prefsStore';
import { actions } from './actions';
import { docRefs } from './boardActions';
import { Modal } from './ElementEditor';
import { bare } from './ToolDialogs';

type Target = NonNullable<ReturnType<typeof useStore.getState>['groupDialog']>;

export function GroupDialog({ g }: { g: Target }) {
  if (g.mode === 'info') return <GroupInfo name={g.group} />;
  if (g.mode === 'assign') return <AssignDialog docId={g.docId} />;
  return <NameDialog g={g} />;
}

const useGroupNames = () => {
  const groups = useStore((s) => s.groups);
  return [...new Set(Object.values(groups).flat())].sort((a, b) => a.localeCompare(b));
};

/** Group ...: a diagram may belong to several groups. */
function AssignDialog({ docId }: { docId: string }) {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const names = useGroupNames();
  const [on, setOn] = useState<string[]>(s.groups[docId] ?? []);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const doc = s.allDocs().find((d) => d.id === docId);
  const close = () => s.openGroupDialog(null);
  const ok = () => {
    const err = actions.checkGroupName(name, null);
    if (err !== null) { setError(err); return; }
    s.setDocGroups(docId, [...on, name]);
    close();
  };
  return (
    <Modal title={`${bare(t('groupAssign'))}: ${doc ? signatureText(doc.diagram) : ''}`} onClose={close} cancelLabel={t('cancel')} okLabel={t('ok')} onOk={ok}>
      {names.length > 0 && (
        <div className="check-list group-checks">
          {names.map((n) => (
            <label key={n} className="check">
              <input type="checkbox" checked={on.includes(n)} onChange={(e) => setOn(e.target.checked ? [...on, n] : on.filter((x) => x !== n))} />
              <span className="group-dot" style={{ background: s.groupStyles[n]?.color }} aria-hidden="true" /> {n}
            </label>
          ))}
          <button type="button" className="btn small" disabled={on.length === 0} onClick={() => setOn([])}>{t('groupNone')}</button>
        </div>
      )}
      <NameField label={t('groupNew')} value={name} onChange={(v) => { setName(v); setError(''); }} onEnter={ok} error={error} />
    </Modal>
  );
}

/** Name of a new group (Ctrl+G) or new name of a group. */
function NameDialog({ g }: { g: Extract<Target, { mode: 'new' | 'rename' }> }) {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const names = useGroupNames();
  const [name, setName] = useState(g.mode === 'rename' ? g.group : '');
  const [error, setError] = useState('');
  const close = () => s.openGroupDialog(null);
  const same = g.mode === 'new' ? congruentGroups(g.docIds, s.groups) : [];
  const docs = g.mode === 'new' ? s.allDocs().filter((d) => g.docIds.includes(d.id)) : [];
  const ok = () => {
    if (!name.trim()) { if (g.mode === 'rename') close(); return; }
    // an existing name asks whether both groups shall be merged
    const err = actions.checkGroupName(name, g.mode === 'rename' ? g.group : '');
    if (err !== null) { setError(err); return; }
    if (g.mode === 'rename') s.renameGroup(g.group, name); else s.addToGroup(g.docIds, name);
    close();
  };
  return (
    <Modal title={g.mode === 'rename' ? t('groupRename') : bare(t('groupSelection'))} onClose={close} cancelLabel={t('cancel')} okLabel={t('ok')} onOk={ok}>
      {docs.length > 0 && <p className="hint">{docs.map((d) => signatureText(d.diagram)).join(', ')}</p>}
      {same.length > 0 && <p className="hint editor-warn">{t('groupCongruent')} {same.join(', ')}</p>}
      <NameField label={g.mode === 'rename' ? t('groupRenamePrompt') : t('groupNew')} value={name} onChange={(v) => { setName(v); setError(''); }}
        onEnter={ok} error={error} suggestions={g.mode === 'new' ? names : []} />
    </Modal>
  );
}

function NameField({ label, value, onChange, onEnter, error, suggestions = [] }: {
  label: string; value: string; onChange: (v: string) => void; onEnter: () => void; error: string; suggestions?: string[];
}) {
  return (
    <>
      <label className="field"><span>{label}</span>
        <input type="text" value={value} spellCheck={false} autoComplete="off" list={suggestions.length ? 'group-names' : undefined}
          onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } }} /></label>
      {suggestions.length > 0 && <datalist id="group-names">{suggestions.map((n) => <option key={n} value={n} />)}</datalist>}
      {error && <p className="hint editor-warn" role="alert">{error}</p>}
    </>
  );
}

/** Group info (desktop Arranger index): look, members and completeness of a group. */
function GroupInfo({ name }: { name: string }) {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const close = () => s.openGroupDialog(null);
  const style = s.groupStyles[name];
  if (!style) return null;
  const docs = docRefs();
  const report = groupReport(name, docs);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const label = (id: string) => signatureText(byId.get(id)!.diagram);
  const complete = report.outside.length === 0 && report.missing.length === 0;
  return (
    <Modal title={name} onClose={close} cancelLabel={t('close')}>
      <fieldset className="colors group-colors">
        <legend>{t('color')}</legend>
        {GROUP_COLORS.map((c) => (
          <button key={c} type="button" className={'swatch' + (c === style.color ? ' on' : '')} style={{ background: c }} aria-label={c}
            aria-pressed={c === style.color} onClick={() => s.setGroupStyle(name, { color: c })} />
        ))}
      </fieldset>
      <label className="check"><input type="checkbox" checked={!style.hidden} onChange={(e) => s.setGroupStyle(name, { hidden: !e.target.checked })} /> {t('groupShowFrame')}</label>
      <h3 className="group-info-head">{t('groupMembers')} ({report.members.length})</h3>
      <ul className="group-info">
        {report.members.map((id) => (
          <li key={id}>
            <span className={'arr-icon ' + byId.get(id)!.diagram.diagramType} aria-hidden="true" />
            <span className="arr-name">{label(id)}</span>
            {(s.groups[id] ?? []).filter((g) => g !== name).map((g) => (
              <span key={g} className="group-chip"><span className="group-dot" style={{ background: s.groupStyles[g]?.color }} aria-hidden="true" />{g}</span>
            ))}
            <button type="button" className="icon-btn" aria-label={`${t('groupRemoveMember')}: ${label(id)}`} title={t('groupRemoveMember')}
              onClick={() => { if (report.members.length === 1) close(); s.removeFromGroup(id, name); }}>
              <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          </li>
        ))}
      </ul>
      {complete && <p className="hint">{t('groupComplete')}</p>}
      {report.outside.length > 0 && (
        <>
          <h3 className="group-info-head">{t('groupOutside')}</h3>
          <ul className="group-info">
            {report.outside.map((id) => (
              <li key={id}>
                <span className={'arr-icon ' + byId.get(id)!.diagram.diagramType} aria-hidden="true" />
                <span className="arr-name">{label(id)}</span>
                <button type="button" className="icon-btn" aria-label={`${t('groupAssign')} ${label(id)} → ${name}`} title={`→ ${name}`} onClick={() => s.addToGroup([id], name)}>
                  <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h10M7 2v10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {report.missing.length > 0 && (
        <>
          <h3 className="group-info-head warn">{t('groupMissing')}</h3>
          <ul className="group-info">
            {report.missing.map((m) => (
              <li key={m.kind + m.signature}>
                <span className={'arr-icon ' + (m.kind === 'call' ? 'sub' : 'includable')} aria-hidden="true" />
                <span className="arr-name">{m.signature}</span><span className="arr-file">{m.from.map(label).join(', ')}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {report.conflicts.length > 0 && <p className="hint editor-warn">{t('sigConflict')}: {report.conflicts.map((c) => c.signature).join(', ')}</p>}
      <div className="group-info-actions">
        <button type="button" className="btn small" onClick={() => s.openGroupDialog({ mode: 'rename', group: name })}>{t('groupRename')}</button>
        <button type="button" className="btn small" onClick={() => actions.exportGroupArrz(name)}>{t('groupSave')}</button>
        <button type="button" className="btn small" onClick={() => { close(); actions.dissolveGroup(name); }}>{t('groupDissolve')}</button>
      </div>
    </Modal>
  );
}
