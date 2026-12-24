// SPDX-License-Identifier: GPL-3.0-or-later
// Registry of the export languages that live in files of their own.
import type { GenOptions, GenResult, LangInfo } from './base';
import type { Diagram } from '../model/types';
import { CLASSIC_LANGS } from './classic';
import { DOCUMENT_LANGS } from './documents';

export interface ExtraLang {
  info: LangInfo;
  create(opts: GenOptions): { generate(d: Diagram): GenResult };
}

export const EXTRA_LANGS: readonly ExtraLang[] = [...CLASSIC_LANGS, ...DOCUMENT_LANGS];
