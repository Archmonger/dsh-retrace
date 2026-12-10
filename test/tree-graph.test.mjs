/**
 * Pure unit tests for the tree-branch graph builders (buildTreeGraph /
 * layoutTreeGraph / treeEdgePath) exported from lib/client.js. Follows the
 * client-bundle.test.mjs harness: evaluates the built bundle in a vm with
 * React stubs — no host, no DOM. Rebuild first (`npm run build`) when
 * lib/client*.js changed.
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
  return desc.factory(sandbox.require)
}

/**
 * Five records: a 1→2→3 chain (3 = delete), a host `replace` record (4) that
 * must be skipped like the list does, and seq 5 whose tree parent (99) is not
 * loaded ⇒ it must become its own root. Times 100/200/300/250/50.
 */
function fixture () {
  const records = [
    { boundarySeq: 1, kind: 'edit', createdAt: 100, turn: 1 },
    { boundarySeq: 2, kind: 'edit', createdAt: 200, turn: 2 },
    { boundarySeq: 3, kind: 'delete', createdAt: 300 },
    { boundarySeq: 4, kind: 'replace', createdAt: 250 },
    { boundarySeq: 5, kind: 'edit', createdAt: 50 },
  ]
  const tree = new Map([
    [1, { parent: null, children: [2] }],
    [2, { parent: 1, children: [3] }],
    [3, { parent: 2, children: [] }],
    [5, { parent: 99, children: [] }],
  ])
  const digests = new Map([
    [1, { what: { at: 100, new: { excerpt: 'hello' } }, turn: 1 }],
    [2, { what: { at: 200, new: { excerpt: 'edited' } }, turn: 2 }],
  ])
  return { records, tree, digests }
}

test('buildTreeGraph skips replace records and roots unloaded-parent nodes', () => {
  const { buildTreeGraph } = loadBundle()
  const { records, tree, digests } = fixture()
  const graph = buildTreeGraph({ records, tree, digests })
  // join(), not deepEqual: the bundle's arrays live in the vm realm, so their
  // prototypes differ from this realm's and deepStrictEqual would reject them.
  assert.equal(graph.nodes.map((n) => n.seq).sort((a, b) => a - b).join(','), '1,2,3,5')
  const bySeq = new Map(graph.nodes.map((n) => [n.seq, n]))
  assert.equal(bySeq.get(2).parentId, 1)
  assert.equal(bySeq.get(3).parentId, 2)
  assert.equal(bySeq.get(5).parentId, null, 'unloaded parent (99) must make seq 5 a root')
  assert.equal(bySeq.get(5).nested, true, 'the tree still reports seq 5 as nested')
  assert.equal(bySeq.get(1).current, true, 'a non-nested node is current, like the list')
  assert.equal(bySeq.get(2).current, false)
  assert.equal(bySeq.get(3).deleted, true, 'delete operations render dashed/faded')
})

test('buildTreeGraph highlights the newest chain as the current path', () => {
  const { buildTreeGraph } = loadBundle()
  const { records, tree, digests } = fixture()
  const graph = buildTreeGraph({ records, tree, digests })
  const bySeq = new Map(graph.nodes.map((n) => [n.seq, n]))
  // newest = seq 3 (time 300) ⇒ chain 3 → 2 → 1 is on the current path.
  assert.equal(bySeq.get(3).onCurrentPath, true)
  assert.equal(bySeq.get(2).onCurrentPath, true)
  assert.equal(bySeq.get(1).onCurrentPath, true)
  assert.equal(bySeq.get(5).onCurrentPath, false)
})

test('layoutTreeGraph gives leaves horizontal slots and centers parents', () => {
  const { buildTreeGraph, layoutTreeGraph } = loadBundle()
  const { records, tree, digests } = fixture()
  const layout = layoutTreeGraph(buildTreeGraph({ records, tree, digests }).nodes)
  // roots sorted by time: s5 (t=50) claims slot 0; the s1 chain has a single
  // leaf (s3) ⇒ slot 1. Parents center over their single-child chain.
  assert.equal(layout.pos.get('s5').x, 0)
  assert.equal(layout.pos.get('s5').y, 0)
  assert.equal(layout.pos.get('s3').x, 206)
  assert.equal(layout.pos.get('s3').y, 264)
  assert.equal(layout.pos.get('s2').x, 206)
  assert.equal(layout.pos.get('s2').y, 132)
  assert.equal(layout.pos.get('s1').x, 206)
  assert.equal(layout.pos.get('s1').y, 0)
  const edges = layout.edges.map((e) => `${e.from}>${e.to}${e.onPath ? '*' : ''}`).sort().join(',')
  assert.equal(edges, 's1>s2*,s2>s3*')
  assert.ok(layout.bounds.hi - layout.bounds.lo >= 176, 'bounds must cover the widest card row')
})

test('layoutTreeGraph survives a parent cycle without hanging', () => {
  const { layoutTreeGraph } = loadBundle()
  const nodes = [
    { id: 's1', seq: 1, parentId: 2, time: 1, onCurrentPath: false },
    { id: 's2', seq: 2, parentId: 1, time: 2, onCurrentPath: false },
  ]
  const layout = layoutTreeGraph(nodes)
  assert.equal(layout.pos.size, 2)
})

test('treeEdgePath emits a vertical cubic bezier', () => {
  const { treeEdgePath } = loadBundle()
  assert.equal(treeEdgePath(0, 0, 10, 100), 'M0 0 C0 50, 10 50, 10 100')
  // short vertical gap keeps the minimum control offset (26px)
  assert.equal(treeEdgePath(4, 64, 4, 80), 'M4 64 C4 90, 4 54, 4 80')
})