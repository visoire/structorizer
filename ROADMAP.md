# Roadmap – Open & Future Items (Structorizer Web)

This document lists only what is **not yet implemented**. Reference: Structorizer Desktop
3.32-35 (menus in `gui/Menu.java`, generators, parsers, Executor, Analyser, user guide).
State checked against the code of `3.32.35-web.12` on 2026-12-24.

Already at desktop level and therefore not listed: all 11 element types, .nsd round trip,
desktop menus and key bindings, Arranger index and board (.arr/.arrz), Executor with step
mode, breakpoints, variable watch, call stack and coverage overlay, Turtleizer, code preview,
picture export (PNG, PNG multiple, EMF, PDF, SVG), find/replace, transmute, content assist,
13 languages, PWA. Since web.9-web.11 also: opening `.nsd`/`.arrz`/`.arr` by drag and drop,
comment pop-ups and the root comment in all text modes, "smart" record initializers (executor and
code export), run data that adds up over runs with a reset (Coverage), basic arrangement groups and
an Add to Home Screen guide for the iPad. Since web.12: file routines, enum types, break triggers,
all run data modes, Karel the Robot, the complete Analyser with preferences and tours, Edit subroutine,
Outsource with parameters and results, Hide declarations, DIN 66261, line breaking, several groups per
diagram, dependency arrows and pictures of the Arranger board, the Translator, batch export on the
command line and touch operation by holding.

Priority: **A** = commonly used in school lessons, **B** = useful, **C** = rarely used / niche.

---

## 1. Code export

- [ ] **A – Record and enum declarations in code export**: the generators translate record initializers but only write the type definition as a comment; the desktop generates a class/struct/record declaration per type (Java/C#/C++/Pascal ...). The same applies to the file routines (`fileOpen` ...), which need helper code in the target language.
- [ ] **B – LaTeX**: StrukTeX (`struktex`) structogram export and the four pseudocode packages of the desktop (`algorithmicx`, `algorithmic`, `algorithm2e`, `pseudocode`).
- [ ] **B – Further languages** of the desktop: Oberon, Perl, KSH, BASIC (with optional line numbers), COBOL, ARM assembler (GNU / Keil).
- [ ] **C – PapDesigner export** (DIN 66001, 1966 and 1982 variants, File › Export › PapDesigner).
- [ ] **B – Export options** (desktop Preferences › Export): instructions as comments, "no conversion of the expression/instruction contents", line numbers, character set, favourite language per file type.
- [ ] **B – Multi-file export**: an Arranger group or `.arrz` as one archive with one source file per diagram.

## 2. Source code import (code → structogram)

The desktop imports with GOLDParser grammars; the web version imports none of these yet.
The importer interface, the CLI command `parse` and the MCP tool are prepared (`main/web/src/core/import`).
- [ ] **B – Pascal / Delphi** (File › Import › Pascal Code).
- [ ] **B – C (ANSI C99)**, **Java**, **Processing** (File › Import › Source Code).
- [ ] **C – COBOL**.
- [ ] **C – Foreign NSD editors** (File › Import › Foreign NSD editor file): hus-Struktogrammer (`.stgr`), sbide (`.sbd`), StrukTeX sources.
- [ ] **C – Python import** (not in the desktop either, open request #1225).

## 3. Editor and view

- [ ] **B – Print preview** with page setup (orientation, scaling, fit to page) like the desktop print dialog.
- [ ] **C – Copy vector picture (EMF) to the clipboard** (browsers only allow PNG and text; possible only in a native wrapper).
- [ ] **C – Preferences like the desktop**: custom element colour palette (Colors ...), element names (rename "Instruction", "Call" ...), controller aliases, mouse wheel behaviour, saving options (backups, autosave on execute/close).

## 4. Arranger

- [ ] **B – Zoom of the board** (buttons and pinch); so far the board only scrolls.

## 5. Tools and distribution

- [ ] **B – Signed iPadOS / iOS build (`.ipa`)**: project additions, document-in-place editing and a workflow template exist (`main/ios`), but nothing has been compiled, signed or run on Apple hardware. Needs a Mac runner and an Apple Developer certificate.
- [ ] **B – Test pass on a real iPad** (Safari tab and Home Screen app): Apple Pencil hover and squeeze, palm rejection, file drop from the Files app, the Home Screen guide; tap and hold, dragging and the on-screen keyboard; so far tested with touch emulation in Chromium and with unit tests only.
- [ ] **C – Installers of the desktop program**: the Tauri project (`main/desktop`) builds and starts on Linux; installers, Windows and macOS builds are open.
- [ ] **C – Batch picture export on the command line** (desktop `-i`).

---

## Not planned (desktop-only, not useful in a browser)

- Java Look & Feel, GUI scaling, Windows 11 L&F workaround (the web version scales with the browser and its own zoom).
- "Update ..." / "Notify of new versions" (the hosted page is always current; releases on GitHub).
- SWF export (Flash discontinued since 2020; the menu entry explains this).
