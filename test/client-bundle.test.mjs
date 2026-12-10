/**
 * Client-bundle smoke test: evaluates lib/client.bundle.js in a vm with React
 * stubs and verifies the module surface the host consumes.
 *
 * Catches bundle-build breakage (syntax errors, missing exports, dead
 * references at module scope) without a browser. Rebuild the bundle first
 * (`npm run build`) when lib/client*.js changed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadBundle () {
  const code = readFileSync(new URL('../lib/client.bundle.js', import.meta.url), 'utf8')
  let desc = null
  const win = { __ModuleLoader__: { load (d) { desc = d } } }
  const reactStub = new Proxy({ __esModule: true }, {
    get (t, p) {
      if (p in t) return t[p]
      if (p === 'default') return reactStub
      return function stub () { return { $$typeof: Symbol.for('react.element'), props: {}, key: null, ref: null } }
    },
  })
  const sandbox = {
    window: win,
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    fetch: () => Promise.reject(new Error('no network in smoke test')),
    crypto,
    performance,
  }
  sandbox.require = (id) => {
    if (id === 'react' || id === 'react-dom') return reactStub
    return {}
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'client.bundle.js' })
  assert.ok(desc, 'window.__ModuleLoader__.load was never called')
  assert.equal(desc.id, 'dsh-simple-chat-edit')
  return desc.factory(sandbox.require)
}

test('client bundle evaluates and exports the host surface', () => {
  const exp = loadBundle()
  for (const name of ['apply', 'inject', 'name', 'zh', 'en', 'isSubagentSessionView', 'inlineActionsPlacement', 'opFailureText', 'rollbackFailureText']) {
    assert.ok(name in exp, `missing export: ${name}`)
  }
  assert.equal(typeof exp.apply, 'function')
  assert.ok(Array.isArray(exp.inject), 'inject should be the cordis inject list')
  assert.equal(exp.name, 'dsh-simple-chat-edit')
})

test('branch-view i18n keys exist in both dictionaries', () => {
  const exp = loadBundle()
  for (const key of ['branch.readonly', 'branch.backToLatest', 'ring.prev', 'ring.next', 'ring.label']) {
    assert.equal(typeof exp.zh[key], 'string', `zh missing ${key}`)
    assert.equal(typeof exp.en[key], 'string', `en missing ${key}`)
    assert.ok(exp.zh[key].length > 0 && exp.en[key].length > 0, `${key} empty`)
  }
  // The retired text-preview key must stay gone.
  assert.ok(!('ring.preview' in exp.zh) && !('ring.preview' in exp.en), 'ring.preview should have been removed')
})
