import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
const helpers = app.slice(app.indexOf('function topModalOverlay('), app.indexOf('// True if any visible text/textarea'))

function modalEnvironment() {
  const overlays = []
  const trigger = { isConnected: true, focus() { this.focused = true } }
  const document = {
    activeElement: trigger,
    body: { style: {} },
    querySelectorAll: () => overlays.filter(o => !o.hidden && o.classList.contains('active')),
  }
  const env = vm.createContext({ document, getComputedStyle: el => ({ zIndex: el.style.zIndex || '1000' }), unsavedInputFields: () => [], t: key => key })
  vm.runInContext(helpers, env)
  function overlay() {
    const classes = new Set()
    const el = { hidden: true, style: {}, isConnected: true, getClientRects: () => [{}],
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
      setAttribute() {}, hasAttribute: () => false, querySelector: () => null, querySelectorAll: () => [], contains: () => false, focus() {},
    }
    overlays.push(el)
    return el
  }
  return { env, document, trigger, overlay }
}

test('opening a hidden dialog makes it visible, and closing it restores the trigger', () => {
  const { env, overlay, trigger } = modalEnvironment()
  const dialog = overlay()
  env.openModal(dialog)
  assert.equal(dialog.hidden, false)
  assert.equal(dialog.classList.contains('active'), true)
  env.closeModal(dialog)
  assert.equal(dialog.hidden, true)
  assert.equal(trigger.focused, true)
})

test('nested dialogs preserve scroll lock and the most recently opened dialog is on top', () => {
  const { env, overlay, document } = modalEnvironment()
  const earlierInDom = overlay()
  const laterInDom = overlay()
  env.openModal(laterInDom)
  env.openModal(earlierInDom)
  assert.equal(env.topModalOverlay(), earlierInDom)
  env.closeModal(earlierInDom)
  assert.equal(document.body.style.overflow, 'hidden')
  env.closeModal(laterInDom)
  assert.equal(document.body.style.overflow, '')
})

test('the model donut resolves theme colors before passing them to Canvas', () => {
  const colors = []
  const ctx = new Proxy({}, { set(target, key, value) { if (key === 'strokeStyle' || key === 'fillStyle') colors.push(value); target[key] = value; return true }, get: (target, key) => target[key] || (() => {}) })
  const canvas = { style: {}, getContext: () => ctx }
  const elements = { tuModelDistSection: {}, tuModelDistTable: {}, tuModelPieCanvas: canvas }
  const env = vm.createContext({ document: { documentElement: {}, getElementById: id => elements[id] }, window: {},
    getComputedStyle: () => ({ getPropertyValue: key => key === '--bg-card' ? ' #fcfaf5 ' : '' }),
    tuGetModelColor: () => '#a05030', tuCalcCostUSD: () => 0, tuFormatCostUSD: () => '$0', escapeHtml: v => v, t: v => v,
  })
  vm.runInContext(app.slice(app.indexOf('function renderTuModelDist('), app.indexOf('// Token Monitor: MCP tool usage grid')), env)
  env.renderTuModelDist([{ model: 'test', count: 1 }])
  assert.ok(colors.every(c => !c.includes('var(')))
  assert.ok(colors.includes('#fcfaf5'))
})
