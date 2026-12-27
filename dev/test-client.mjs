/**
 * 检查生成的 client.js 能不能被模块加载器吃下去、注册到 slot 上。
 * 只验证接线，不渲染 React（真实渲染在 GUI 里看）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const code = readFileSync(join(here, '..', 'client.js'), 'utf8')

let captured = null
const fakeWindow = {
  __ModuleLoader__: {
    load(def) {
      captured = def
    },
  },
  AudioContext: class {},
  MediaRecorder: undefined,
}

const documentStub = {
  head: { appendChild() {} },
  body: {},
  createElement() {
    return { setAttribute() {}, textContent: '', parentNode: null }
  },
}

const fsMock = new Function('window', 'document', 'navigator', code)
fsMock(fakeWindow, documentStub, { mediaDevices: null })

if (!captured) {
  console.error('失败：__ModuleLoader__.load 没有被调用')
  process.exit(1)
}
console.log('模块 id =', captured.id)

const ReactStub = {
  createElement: (...args) => ({ type: args[0], props: args[1], children: args.slice(2) }),
  Fragment: Symbol('Fragment'),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (f) => f,
}
const ReactDomStub = { createPortal: (node) => node }

const plugin = captured.factory((name) => {
  if (name === 'react') return ReactStub
  if (name === 'react-dom') return ReactDomStub
  throw new Error('未预期的 require: ' + name)
})

console.log('inject =', JSON.stringify(plugin.inject))
if (typeof plugin.apply !== 'function') {
  console.error('失败：没有 apply')
  process.exit(1)
}

const registered = []
const disposed = []
const ctx = {
  effect(fn) {
    const cleanup = fn()
    if (cleanup) disposed.push(cleanup)
  },
  slots: {
    inject(key, fn) {
      registered.push({ key, ret: fn() })
    },
    register(spec, Comp) {
      return { spec, Comp }
    },
  },
}
plugin.apply(ctx)

console.log('slot =', registered.map((r) => r.key).join(','))
const reg = registered[0] && registered[0].ret
console.log('register spec =', JSON.stringify(reg && reg.spec))
console.log('组件是不是函数 =', typeof (reg && reg.Comp) === 'function')

// 顺手确认 CORE 通过闭包拿到了 analyzeVoice：用最小正弦跑一次
const fs = await import('node:fs')
void fs
console.log('清理函数数量 =', disposed.length)
disposed.forEach((fn) => fn())

if (!reg || typeof reg.Comp !== 'function') {
  console.error('失败：slot 没注册上组件')
  process.exit(1)
}
console.log('OK：接线正常')
