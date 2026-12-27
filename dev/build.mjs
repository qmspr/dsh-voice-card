/**
 * 构建脚本：把 dev/voice-core.mjs 的 DSP 内联进 dev/ui-main.js 的占位处，
 * 生成可安装的 client.js（单文件，浏览器端不需要任何本地依赖）。
 * 用法：node dev/build.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const PLACEHOLDER = '    /*__VOICE_CORE__*/'

let core = readFileSync(join(here, 'voice-core.mjs'), 'utf8')
// 去掉 ESM 导出关键字，剩下的定义放进 IIFE 里
core = core.replace(/^export\s+/gm, '')
// 统一缩进
const indented = core
  .split('\n')
  .map((line) => (line.trim() === '' ? '' : '      ' + line))
  .join('\n')

const coreBlock = [
  '    /* ===== voice-core：由 dev/voice-core.mjs 生成，勿手改 ===== */',
  '    const CORE = (function () {',
  indented,
  '      return { analyzeVoice, resample, yinF0, lpc, MAIN_VOICES, AUX_VOICES }',
  '    })()',
  '    /* ===== voice-core end ===== */',
].join('\n')

let ui = readFileSync(join(here, 'ui-main.js'), 'utf8')
if (!ui.includes(PLACEHOLDER)) {
  console.error('占位符没找到：' + PLACEHOLDER)
  process.exit(1)
}
ui = ui.replace(PLACEHOLDER, coreBlock)

const out = join(root, 'client.js')
writeFileSync(out, ui, 'utf8')

// 语法自检：new Function 只编译不执行
try {
  new Function(ui)
} catch (e) {
  console.error('生成的 client.js 有语法错误：' + e.message)
  process.exit(1)
}
console.log(`已生成 ${out}（${(ui.length / 1024).toFixed(1)} KiB）`)
