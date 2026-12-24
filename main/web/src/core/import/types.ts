// SPDX-License-Identifier: GPL-3.0-or-later
import type { Diagram, Keywords } from '../model/types';

export interface ImportOptions {
  /** Keywords the imported diagrams use (INPUT, OUTPUT, return ...). Default: DEFAULT_KEYWORDS. */
  keywords?: Keywords;
  fileName?: string;
}

export interface ImportResult {
  /** The main program first (if there is one), then subroutines and includables. */
  diagrams: Diagram[];
  /** Things that could not be translated, each with its line number. */
  warnings: string[];
}

/** Reads source code or a foreign diagram file. A file that cannot be read at all throws an Error. */
export interface SourceImporter {
  id: string;
  name: string;
  /** Lower-case file extensions without dot. */
  extensions: string[];
  parse(text: string, options?: ImportOptions): ImportResult;
}
