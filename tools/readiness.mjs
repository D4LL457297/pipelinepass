// The page's deployment readiness check, from the command line, on a folder:
//   node tools/readiness.mjs FOLDER [lang] [fw] [--json]
// Walks the folder as the page does (same pruning and limits), then prints readiness() for the given stack.
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path';
const require = createRequire(import.meta.url);
const K = require('../gen.js');
export function scan(root) {
  const files = {}, paths = []; let bytes = 0, truncated = false;
  const walk = (rel, depth) => {
    let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!K.RD_PRUNE.test(e.name) && depth < K.RD_LIMITS.depth) walk(p, depth + 1); continue; }
      if (!e.isFile()) continue;
      if (paths.length >= K.RD_LIMITS.paths) { truncated = true; return; }
      paths.push(p);
      const size = fs.statSync(path.join(root, p)).size;
      if (!K.readinessWants(p, size)) continue;
      if (Object.keys(files).length >= K.RD_LIMITS.files || bytes + size > K.RD_LIMITS.bytes) { truncated = true; continue; }
      files[p] = fs.readFileSync(path.join(root, p), 'utf8'); bytes += size;
    }
  };
  walk('', 0);
  return { files, paths, truncated };
}
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [dir, lang, fw] = process.argv.slice(2).filter(a => a !== '--json');
  const r = K.readiness({ lang: lang || 'node', fw: fw || '' }, { lang: lang || null }, scan(dir));
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else {
    const I = { ready: '✅', config: '⚠️ ', missing: '❌', unsupported: '⛔', info: 'ℹ️ ' };
    for (const x of r.checks) console.log(I[x.status], x.group.padEnd(8), x.label, x.detail ? '- ' + x.detail.slice(0, 150) : '');
    console.log('verdict:', r.verdict); r.actions.forEach(a => console.log('  →', a.text));
  }
}
