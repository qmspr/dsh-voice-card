/**
 * 合成假人声测试：脉冲串激励 + 三级共振峰带通，验证 F0 / 共振峰 / 分类。
 */
import { analyzeVoice } from './voice-core.mjs'

const FS = 16000

function biquadBandpass(fc, q, fs) {
  const w0 = (2 * Math.PI * fc) / fs
  const alpha = Math.sin(w0) / (2 * q)
  const b0 = alpha
  const b1 = 0
  const b2 = -alpha
  const a0 = 1 + alpha
  const a1 = -2 * Math.cos(w0)
  const a2 = 1 - alpha
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
}

function applyBiquad(x, c) {
  const y = new Float32Array(x.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]
    const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2
    y[i] = yi
    x2 = x1
    x1 = xi
    y2 = y1
    y1 = yi
  }
  return y
}

function synth({ f0 = 180, formants = [700, 1900, 2900], bands = [90, 110, 140], seconds = 7, sylRate = 4.4, noise = 0.004, jitter = 0.01 }) {
  const n = Math.round(FS * seconds)
  const exc = new Float32Array(n)
  let phase = 0
  for (let i = 0; i < n; i++) {
    const t = i / FS
    // 语调轮廓：整体下倾 + 每 1.6 秒一句的拱形起伏，模拟真实说话的 ±2 半音
    const contour = Math.pow(2, (1.6 * Math.sin((2 * Math.PI * t) / 1.6) - 0.9 * (t / seconds)) / 12)
    const jit = 1 + (Math.random() * 2 - 1) * jitter
    phase += (f0 * jit * contour) / FS
    if (phase >= 1) {
      phase -= 1
      exc[i] = 1
    }
  }
  // 声门脉冲整形：一阶低通让谐波衰减更自然
  for (let i = 1; i < n; i++) exc[i] += 0.6 * exc[i - 1]
  const filtered = formants.map((fc, i) => applyBiquad(exc, biquadBandpass(fc, fc / bands[i], FS)))
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const gate = Math.pow(Math.max(0, Math.sin((2 * Math.PI * sylRate * i) / FS)), 0.7)
    const v = (filtered[0][i] * 1 + filtered[1][i] * 0.8 + filtered[2][i] * 0.5) * gate
    out[i] = v + (Math.random() * 2 - 1) * noise
  }
  let peak = 0
  for (const v of out) peak = Math.max(peak, Math.abs(v))
  for (let i = 0; i < n; i++) out[i] = (out[i] / peak) * 0.6
  return out
}

const cases = [
  { label: '男·大叔', f0: 92, formants: [430, 1350, 2350], bands: [80, 100, 130] },
  { label: '男·青叔', f0: 122, formants: [480, 1450, 2450], bands: [80, 100, 130] },
  { label: '男·青年', f0: 150, formants: [520, 1520, 2520], bands: [85, 105, 135] },
  { label: '男·少年', f0: 188, formants: [560, 1620, 2620], bands: [90, 110, 140] },
  { label: '男·正太', f0: 228, formants: [620, 1750, 2750], bands: [95, 120, 150] },
  { label: '女·御姐', f0: 158, formants: [620, 1780, 2780], bands: [90, 115, 145] },
  { label: '女·少御', f0: 178, formants: [660, 1860, 2860], bands: [95, 120, 150] },
  { label: '女·少女', f0: 200, formants: [700, 1950, 2950], bands: [100, 125, 155] },
  { label: '女·少萝', f0: 228, formants: [740, 2050, 3050], bands: [105, 130, 160] },
  { label: '女·萝莉', f0: 262, formants: [780, 2150, 3150], bands: [110, 135, 165] },
]

for (const c of cases) {
  const signal = synth({ f0: c.f0, formants: c.formants, bands: c.bands })
  const r = analyzeVoice(signal, FS)
  if (!r.ok) {
    console.log(c.label, '→ 失败', r.reason)
    continue
  }
  console.log(
    `${c.label.padEnd(8)} 期望F0=${String(c.f0).padStart(3)} 实测=${String(r.f0Median).padStart(3)} ` +
      `F1=${String(r.f1).padStart(4)}(期望${c.formants[0]}) F2=${String(r.f2).padStart(4)}(期望${c.formants[1]}) F3=${String(r.f3).padStart(4)}(期望${c.formants[2]}) ` +
      `→ ${r.main.name} ${r.grade} ${r.score}  辅:${r.aux.map((a) => a.name).join('/') || '无'}  conf=${r.confidence}`,
  )
}
