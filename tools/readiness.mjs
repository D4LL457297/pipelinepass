// The page's deployment readiness check, from the command line, on a folder:
//   node tools/readiness.mjs FOLDER [lang] [fw] [--json]
// Walks the folder as the page does (same pruning and limits), then prints readiness() for the given stack.
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path';
const require = createRequire(import.meta.url);
const K = require('../gen.js');
export function scan(root) {
  return K.scanProject(
    rel => fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter(e => e.isDirectory() || e.isFile()).map(e => [e.name, e.isDirectory()]),
    p => ({ size: fs.statSync(path.join(root, p)).size, text: () => fs.readFileSync(path.join(root, p), 'utf8') }));
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [dir, lang, fw] = process.argv.slice(2).filter(a => a !== '--json');
  const r = K.readiness({ lang: lang || 'node', fw: fw || '' }, { lang: lang || null }, await scan(dir));
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else {
    const I = { ready: '✅', config: '⚠️ ', missing: '❌', unsupported: '⛔', info: 'ℹ️ ' };
    for (const x of r.checks) console.log(I[x.status], x.group.padEnd(8), x.label, x.detail ? '- ' + x.detail.slice(0, 150) : '');
    if (r.first) console.log('first likely blocker (' + r.first.step + '):', r.first.label);
    console.log('verdict:', r.verdict); r.actions.forEach(a => console.log('  →', a.text));
  }
}
