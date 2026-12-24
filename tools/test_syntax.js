#!/usr/bin/env node
'use strict';
// main.js and the window scripts need Electron to run, so at least make sure every shipped script parses.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const files = fs.readdirSync(root).filter(f => f.endsWith('.js'));
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  if (r.status !== 0) { bad++; console.error(`FAIL - ${f}\n${r.stderr}`); }
}
if (!files.length || bad) process.exit(1);
console.log(`PASS - ${files.length} scripts parse`);
