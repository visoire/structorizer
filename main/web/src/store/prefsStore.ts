// SPDX-License-Identifier: GPL-3.0-or-later
// User preferences, stored only in this browser (localStorage). Desktop: Preferences menu + View toggles.
import { useMemo } from 'react';
import { create } from 'zustand';
import { isCheckOn } from '../core/lang/checks';
import { DEFAULT_KAREL_WORLD } from '../core/exec/karel';
import type { LangId } from '../core/gen/generators';
import { DEFAULT_KEYWORDS, type Keywords } from '../core/model';
import { DEFAULT_LANG, ensureLocale, normalizeLang, type Lang } from '../i18n';

export type Theme = 'system' | 'light' | 'dark';
export type PanelTab = 'code' | 'index';
export type PanelPosition = 'right' | 'left';
export type ExecPosition = 'bottom' | 'top' | 'left' | 'right';

export interface Prefs {
  lang: Lang;
  theme: Theme;
  /** Draw the diagram itself dark in dark mode (exports always stay light). */
  darkDiagram: boolean;
  // View menu (desktop names)
  showComments: boolean;
  highlightVars: boolean;
  cOperators: boolean;
  switchTextComments: boolean;
  commentsPlusText: boolean;
  hideDeclarations: boolean;
  /** FOR loops without the closing bar, as in DIN 66261. */
  din: boolean;
  analyserWarnings: boolean;
  /** Analyser checks that differ from their default (code -> on/off). */
  analyserChecks: Record<string, boolean>;
  /** Draw warning triangles in the diagram. */
  analyserMarks: boolean;
  /** Arrows between callers and subroutines/includables on the Arranger board. */
  boardArrows: boolean;
  /** Progress of the hello-world tour (Analyser check A34). */
  tourStep: number;
  // side panel (Arranger index / Code preview) & Executor layout
  panelOpen: boolean;
  panelTab: PanelTab;
  panelWidth: number;
  panelPosition: PanelPosition;
  execPosition: ExecPosition;
  execHeight: number;
  execWidth: number;
  turtleWidth: number;
  turtleHeight: number;
  turtleDocked: boolean;
  turtleGrid: boolean;
  /** Start world of the controller "Karel the Robot" (text form of core/exec/karel.ts). */
  karelWorld: string;
  // code export
  codeLang: LangId;
  involveSubroutines: boolean;
  // structures / parser
  defaultKeywords: Keywords;
  simplifiedToolbar: boolean;
  confirmDelete: boolean;
  // fonts (local only) and export look
  uiFont: FontId;
  customUiFont: string;
  diagramFont: FontId;
  customDiagramFont: string;
  diagramFontSize: number;
  exportColors: boolean;
  exportTransparent: boolean;
}

type FontId = 'system' | 'arial' | 'verdana' | 'serif' | 'mono' | 'rounded' | 'custom';

const KEY = 'structorizer-web:prefs';

export const DEFAULT_PREFS: Prefs = {
  lang: 'en',
  theme: 'system',
  darkDiagram: true,
  showComments: true,
  highlightVars: true,
  cOperators: false,
  switchTextComments: false,
  commentsPlusText: false,
  hideDeclarations: false,
  din: true,
  analyserWarnings: true,
  analyserChecks: {},
  analyserMarks: true,
  boardArrows: true,
  tourStep: 1,
  panelOpen: true,
  panelTab: 'code',
  panelWidth: 380,
  panelPosition: 'right',
  execPosition: 'bottom',
  execHeight: 220,
  execWidth: 380,
  turtleWidth: 420,
  turtleHeight: 360,
  turtleDocked: false,
  turtleGrid: true,
  karelWorld: DEFAULT_KAREL_WORLD,
  codeLang: 'python',
  involveSubroutines: true,
  defaultKeywords: { ...DEFAULT_KEYWORDS },
  simplifiedToolbar: false,
  confirmDelete: false,
  uiFont: 'system',
  customUiFont: '',
  diagramFont: 'system',
  customDiagramFont: '',
  diagramFontSize: 14,
  exportColors: true,
  exportTransparent: false,
};

function load(): Prefs {
  const base = { ...DEFAULT_PREFS, lang: DEFAULT_LANG };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<Prefs>;
    return {
      ...base,
      ...p,
      lang: p.lang !== undefined ? normalizeLang(p.lang) : DEFAULT_LANG,
      defaultKeywords: { ...DEFAULT_KEYWORDS, ...(p.defaultKeywords ?? {}) },
    };
  } catch {
    return base;
  }
}

interface PrefsState extends Prefs {
  set: (p: Partial<Prefs>) => void;
  toggle: (k: { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs]) => void;
  reset: () => void;
  /** Import preferences from a JSON file content (desktop: "Load from file"). */
  importJson: (json: string) => void;
  exportJson: () => string;
}

export const usePrefs = create<PrefsState>((set, get) => ({
  ...load(),
  set: (p) => {
    if (p.lang !== undefined) {
      const lang = normalizeLang(p.lang);
      void ensureLocale(lang);
      set({ ...p, lang });
      return;
    }
    set(p);
  },
  toggle: (k) => set({ [k]: !get()[k] } as Partial<Prefs>),
  reset: () => set({ ...DEFAULT_PREFS, lang: get().lang }),
  importJson: (json) => {
    const p = JSON.parse(json) as Partial<Prefs>;
    const clean: Partial<Prefs> = {};
    for (const k of Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) {
      if (k === 'lang' && 'lang' in p && p.lang !== undefined) {
        const lang = normalizeLang(p.lang);
        void ensureLocale(lang);
        clean.lang = lang;
      } else if (k in p && typeof p[k] === typeof DEFAULT_PREFS[k]) {
        (clean as Record<string, unknown>)[k] = p[k];
      }
    }
    set(clean);
  },
  exportJson: () => {
    const s = get();
    const out: Partial<Prefs> = {};
    for (const k of Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]) (out as Record<string, unknown>)[k] = s[k];
    return JSON.stringify(out, null, 2);
  },
}));

// persist every change (try/catch: storage may be blocked)
usePrefs.subscribe((s) => {
  try {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(DEFAULT_PREFS)) out[k] = (s as unknown as Record<string, unknown>)[k];
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch { /* ignore */ }
});

/** Analyser settings in the form `analyseDiagram` takes. */
export const useCheckOptions = () => {
  const checks = usePrefs((p) => p.analyserChecks);
  const tourStep = usePrefs((p) => p.tourStep);
  return useMemo(() => ({ checks, tourStep }), [checks, tourStep]);
};

/** The user did what step `n` of the hello-world tour asks for. */
export function tourDone(n: number): void {
  const p = usePrefs.getState();
  if (isCheckOn('A34', { checks: p.analyserChecks }) && p.tourStep === n) p.set({ tourStep: n + 1 });
}

/** Effective theme for the system setting. */
export function resolvedTheme(t: Theme): 'light' | 'dark' {
  if (t !== 'system') return t;
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
