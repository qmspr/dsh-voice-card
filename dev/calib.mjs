/**
 * 用真实 TTS 语音校准：读出 wav → 跑 analyzeVoice → 打印结果。
 * 用法：node dev/calib.mjs [file.wav ...]
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeVoice } from './voice-core.mjs'

const here = dirname(fileURLToPath(import.meta.url))

function readWav(path) {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('不是 wav: ' + path)
  let pos = 12
  let fmt = null
  let data = null
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    const size = buf.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = buf.subarray(body, body + size)
    }
    pos = body + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('wav 缺 fmt/data: ' + path)
  const { channels, bits, format } = fmt
  const bytesPer = bits / 8
  const frames = Math.floor(data.length / (bytesPer * channels))
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      const off = (i * channels + c) * bytesPer
      let v = 0
      if (format === 3 && bits === 32) v = data.readFloatLE(off)
      else if (bits === 16) v = data.readInt16LE(off) / 32768
      else if (bits === 24) {
        const b0 = data[off]
        const b1 = data[off + 1]
        const b2 = data[off + 2]
        let n = b0 | (b1 << 8) | (b2 << 16)
        if (n & 0x800000) n |= ~0xffffff
        v = n / 8388608
      } else if (bits === 32) v = data.readInt32LE(off) / 2147483648
      sum += v
    }
    out[i] = sum / channels
  }
  return { samples: out, sampleRate: fmt.sampleRate }
}

const args = process.argv.slice(2)
let files = args
if (files.length === 0) {
  const dir = join(here, 'samples')
  files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.wav'))
        .map((f) => join(dir, f))
    : []
}
if (files.length === 0) {
  console.error('没有可分析的文件')
  process.exit(1)
}

for (const f of files) {
  const { samples, sampleRate } = readWav(f)
  const t0 = Date.now()
  const r = analyzeVoice(samples, sampleRate)
  const ms = Date.now() - t0
  const name = f.split(/[\\/]/).pop()
  if (!r.ok) {
    console.log(`${name}  →  失败：${r.reason}`)
    continue
  }
  const fmtv = (v) => (v == null ? '—' : Math.round(v))
  console.log(
    `${name}\n` +
      `  F0 中位 ${fmtv(r.f0Median)} Hz（P10 ${fmtv(r.f0P10)} / P90 ${fmtv(r.f0P90)}）  性别分 ${r.genderScore}\n` +
      `  F1/F2/F3 = ${fmtv(r.f1)} / ${fmtv(r.f2)} / ${fmtv(r.f3)}  信任 ${r.formantTrust}\n` +
      `  主音色 ${r.main.name}  等级 ${r.grade} ${r.score.toFixed(1)}  置信 ${r.confidence}\n` +
      `  辅音色 ${r.aux.map((a) => `${a.name}${Math.round(a.share * 100)}%`).join(' ')}\n` +
      `  六维 ${Object.entries(r.dims).map(([k, v]) => `${k}:${Math.round(v)}`).join(' ')}\n` +
      `  语速 ${r.syllableRate.toFixed(2)} 音节/秒  有声比 ${(r.voicedRatio * 100).toFixed(0)}%  SNR ${r.snrDb.toFixed(1)}dB\n` +
      `  jitter ${r.jitter}  shimmer ${r.shimmer}  hnr ${r.hnr}  centroid ${r.centroid}  bright ${r.brightness}\n` +
      `  用时 ${ms}ms`,
  )
}
