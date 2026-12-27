/**
 * 性能基准：固定种子的合成人声，避免每次随机抖动影响对比。
 * 用法：node dev/bench.mjs [--runs 3] [--save out.json]
 * 同时打印结果摘要，可用来对比优化前后分析结果是否一致。
 */
import { writeFileSync } from 'node:fs'
import { analyzeVoice } from './voice-core.mjs'

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function biquadBandpass(fc, q, fs) {
  const w0 = (2 * Math.PI * fc) / fs
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  return { b0: alpha / a0, b2: -alpha / a0, a1: (-2 * Math.cos(w0)) / a0, a2: (1 - alpha) / a0 }
}

function applyBiquad(x, c) {
  const y = new Float32Array(x.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]
    const yi = c.b0 * xi + c.b2 * x2 - c.a1 * y1 - c.a2 * y2
    y[i] = yi
    x2 = x1
    x1 = xi
    y2 = y1
    y1 = yi
  }
  return y
}

function synth({ f0 = 180, formants = [700, 1900, 2900], bands = [90, 110, 140], seconds = 20, sylRate = 4.4, noise = 0.004, jitter = 0.01, seed = 1 }) {
  const rand = mulberry32(seed)
  const fs = 16000
  const n = Math.round(fs * seconds)
  const exc = new Float32Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / fs
    const contour = Math.pow(2, (1.6 * Math.sin((2 * Math.PI * t) / 1.6) - 0.9 * (t / seconds)) / 12)
    const jit = 1 + (rand() * 2 - 1) * jitter
    phase += (f0 * jit * contour) / fs
    if (phase >= 1) {
      phase -= 1
      exc[i] = 1
    }
  }
  for (let i = 1; i < n; i++) exc[i] += 0.6 * exc[i - 1]
  const filtered = formants.map((fc, i) => applyBiquad(exc, biquadBandpass(fc, fc / bands[i], fs)))
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    // 留出停顿：每 4 秒里最后 0.7 秒闭嘴，模拟真实说话里的换气
    const inPause = (t) => t % 4 > 3.3
    const t = i / fs
    const gate = inPause(t) ? 0 : Math.pow(Math.max(0, Math.sin((2 * Math.PI * sylRate * i) / fs)), 0.7)
    out[i] = (filtered[0][i] * 1 + filtered[1][i] * 0.8 + filtered[2][i] * 0.5) * gate + (rand() * 2 - 1) * noise
  }
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  for (let i = 0; i < n; i++) out[i] = (out[i] / peak) * 0.6
  return out
}

/** 把 16k 合成信号线性升采样，用来模拟真实浏览器里 44.1k/48k 的录音输入。 */
function upsample(signal, srcRate, dstRate) {
  const ratio = dstRate / srcRate
  const out = new Float32Array(Math.floor(signal.length * ratio))
  for (let i = 0; i < out.length; i++) {
    const pos = i / ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(signal.length - 1, i0 + 1)
    const frac = pos - i0
    out[i] = signal[i0] * (1 - frac) + signal[i1] * frac
  }
  return out
}

const args = process.argv.slice(2)
const runsArg = args.indexOf('--runs')
const runs = runsArg >= 0 ? Math.max(1, Number(args[runsArg + 1]) || 3) : 3
const saveArg = args.indexOf('--save')
const savePath = saveArg >= 0 ? args[saveArg + 1] : null

const cases = [
  { name: 'female-20s', seconds: 20, f0: 200, formants: [700, 1950, 2950], bands: [100, 125, 155], seed: 7 },
  { name: 'male-20s', seconds: 20, f0: 122, formants: [480, 1450, 2450], bands: [80, 100, 130], seed: 11 },
  { name: 'female-20s-48k', seconds: 20, f0: 200, formants: [700, 1950, 2950], bands: [100, 125, 155], seed: 7, srcRate: 48000 },
  { name: 'female-60s', seconds: 60, f0: 200, formants: [700, 1950, 2950], bands: [100, 125, 155], seed: 7 },
]

const saved = {}
for (const c of cases) {
  const raw = synth(c)
  const rate = c.srcRate || 16000
  const signal = rate === 16000 ? raw : upsample(raw, 16000, rate)
  for (let w = 0; w < 3; w++) analyzeVoice(signal, rate) // 预热 JIT
  const times = []
  let result = null
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    result = analyzeVoice(signal, rate)
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)]
  console.log(
    `${c.name.padEnd(16)} ${median.toFixed(1).padStart(7)} ms/次 (${runs} 次中位)  主音色=${result.main ? result.main.name : '—'}  ` +
      `F0=${result.f0Median || 0} 分=${result.score || 0} 等级=${result.grade || '—'}`,
  )
  saved[c.name] = result
}

if (savePath) {
  writeFileSync(savePath, JSON.stringify(saved, null, 1), 'utf8')
  console.log('已保存结果：' + savePath)
}
