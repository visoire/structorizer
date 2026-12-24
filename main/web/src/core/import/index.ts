// SPDX-License-Identifier: GPL-3.0-or-later
// Registry of the source code importers.
import { CLIKE_IMPORTERS } from './clike';
import { STRUCTURED_IMPORTERS } from './structured';
import type { SourceImporter } from './types';

export type { ImportOptions, ImportResult, SourceImporter } from './types';

export const IMPORTERS: readonly SourceImporter[] = [...STRUCTURED_IMPORTERS, ...CLIKE_IMPORTERS];

/** Importer for a file name, or undefined when the extension is unknown. */
export function importerFor(fileName: string): SourceImporter | undefined {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  return IMPORTERS.find((i) => i.extensions.includes(ext));
}
