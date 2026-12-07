// Build the browser client bundle for dsh-simple-chat-edit.
//
// DSH Desktop loads the client half of a plugin through `window.__ModuleLoader__`
// from `exports["./client"]` (see package.json). The artifact is a CJS bundle of
// lib/client.js (React externalised — the host provides it) wrapped in the
// ModuleLoader shell. This script reproduces that artifact byte-for-byte in shape.
//
// Usage: node scripts/build-client.mjs
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const result = await build({
  entryPoints: [resolve(root, 'lib/client.js')],
  bundle: true,
  minify: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2020',
  external: ['react', 'react-dom'],
  write: false,
  logLevel: 'warning',
})

const bundle = result.outputFiles[0].text

const shell = `window.__ModuleLoader__.load({
\tid: ${JSON.stringify(pkg.name)},
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
${bundle}
\t\tObject.defineProperty(module.exports, Symbol.toStringTag, { value: "Module" });
\t\treturn module.exports;
\t}
});
`

const out = resolve(root, 'lib/client.bundle.js')
writeFileSync(out, shell, 'utf8')
console.log(`built ${out} (${shell.length} bytes)`)