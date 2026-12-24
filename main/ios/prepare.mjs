#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Adapts the project made by "npx cap add ios": Info.plist entries and SceneDelegate.swift.
// Can be run again. Usage: node main/ios/prepare.mjs [path of the generated ios folder]
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(path.resolve(process.argv[2] ?? path.join(here, '..', 'web', 'ios')), 'App', 'App');
const plist = path.join(app, 'Info.plist');
const delegate = path.join(app, 'SceneDelegate.swift');
if (!existsSync(plist)) { console.error(`${plist} not found: run "npx cap add ios" in main/web first`); process.exit(1); }
if (!existsSync(delegate) || !/CAPBridgeViewController\(\)|DiagramFiles/.test(readFileSync(delegate, 'utf8'))) {
  console.error('SceneDelegate.swift is not the one of Capacitor 8: adapt main/ios/SceneDelegate.swift to this version');
  process.exit(1);
}

const START = '\t<!-- Structorizer: start -->\n';
const END = '\t<!-- Structorizer: end -->\n';
const additions = /<plist version="1\.0">\s*<dict>\n([\s\S]*)<\/dict>\s*<\/plist>/.exec(readFileSync(path.join(here, 'Info.additions.plist'), 'utf8'))[1];
let xml = readFileSync(plist, 'utf8');
if (xml.includes(START)) xml = xml.slice(0, xml.indexOf(START)) + xml.slice(xml.indexOf(END) + END.length);
const at = xml.lastIndexOf('</dict>');
writeFileSync(plist, xml.slice(0, at) + START + additions + END + xml.slice(at));
copyFileSync(path.join(here, 'SceneDelegate.swift'), delegate);
console.log(`Prepared ${app}`);
