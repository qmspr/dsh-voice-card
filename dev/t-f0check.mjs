// 独立实现的自相关 F0，与 core 的 YIN 交叉验证：若两者一致，说明 F0 没有系统性偏差
import fs from 'node:fs'
import path from 'node:path'
import { analyzeVoice, resample } from './voice-core.mjs'

function readWav(file) {
  const b = fs.readFileSync(file)
  let p = 12
  let fmt = null
  let data = null
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4)
    const sz = b.readUInt32LE(p + 4)
    const body = p + 8
    if (id === 'fmt ') {
      fmt = {
        format: b.readUInt16LE(body),
        channels: b.readUInt16LE(body + 2),
        rate: b.readUInt32LE(body + 4),
        bits: b.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = b.subarray(body, body + sz)
    }
    p = body + sz + (sz & 1)
  }
  const ch = fmt.channels
  const bits = fmt.bits
  const n = Math.floor(data.length / (ch * (bits / 8)))
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const off = i * ch * (bits / 8)
    let v = 0
    if (bits === 16) v = data.readInt16LE(off) / 32768
    else if (bits === 24) v = data.readIntLE(off, 3) / 8388608
    else if (bits === 32) v = data.readInt32LE(off) / 2147483648
    out[i] = v
  }
  return { samples: out, rate: fmt.rate }
}

// 自相关 F0（朴素 O(n^2) 单帧，只用于验证）
function acfF0(x, rate, minHz = 60, maxHz = 500) {
  const tauMin = Math.floor(rate / maxHz)
  const tauMax = Math.ceil(rate / minHz)
  if (x.length < tauMax * 2) return 0
  let mean = 0
  for (let i = 0; i < x.length; i++) mean += x[i]
  mean /= x.length
  const y = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) y[i] = x[i] - mean
  let best = 0
  let bestTau = 0
  for (let tau = tauMin; tau <= tauMax; tau++) {
    let s = 0
    for (let i = 0; i < x.length - tau; i++) s += y[i] * y[i + tau]
    const norm = s / (x.length - tau)
    if (norm > best) {
      best = norm
      bestTau = tau
    }
  }
  return bestTau > 0 ? rate / bestTau : 0
}

const dir = path.resolve('dev/samples')
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).sort()
for (const f of files) {
  const { samples, rate } = readWav(path.join(dir, f))
  const mono = resample(samples, rate, 16000)
  const core = analyzeVoice(samples, rate)
  const frameLen = 640
  const hop = 160
  const f0s = []
  for (let s = 0; s + frameLen < mono.length; s += hop) {
    let e = 0
    for (let i = 0; i < frameLen; i++) e += mono[s + i] * mono[s + i]
    const rms = Math.sqrt(e / frameLen)
    if (rms < 0.02) continue
    const v = acfF0(mono.subarray(s, s + frameLen), 16000, 60, 500)
    if (v > 60 && v < 520) f0s.push(v)
  }
  f0s.sort((a, b) => a - b)
  const med = f0s.length ? f0s[Math.floor(f0s.length / 2)] : 0
  const p10 = f0s.length ? f0s[Math.floor(f0s.length * 0.1)] : 0
  console.log(
    `${f.padEnd(14)} YIN ${String(core.f0Median).padStart(3)} (P10 ${core.f0P10})   ACF ${med.toFixed(1)} (P10 ${p10.toFixed(1)})   帧数 ${f0s.length}`,
  )
}
