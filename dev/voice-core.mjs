/**
 * 声鉴核心 DSP：纯 JS，无依赖，浏览器与 Node 通用。
 * 输入单声道 Float32 采样即可，输出主音色 / 辅音色 / 六维 / 等级。
 */

const TARGET_RATE = 16000
const FRAME_MS = 40
const HOP_MS = 10

/* ---------------------------------------------------------------- 基础工具 */

function movingAverage(x, w) {
  if (w <= 1) return x
  const n = x.length
  const out = new Float32Array(n)
  const prefix = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + x[i]
  const half = w >> 1
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half)
    const b = Math.min(n, i + half + 1)
    out[i] = (prefix[b] - prefix[a]) / (b - a)
  }
  return out
}

/** 窗函数法 FIR 低通（Hamming 窗）。降采样前必须用它抗混叠，
 *  用短滑动平均当抗混叠时 8kHz 以上几乎不衰减，混叠会把谱质心整体推高。 */
function firLowpass(x, cutoffHz, rate, taps) {
  const n = taps | 1
  const fc = cutoffHz / rate
  const h = new Float64Array(n)
  const mid = (n - 1) / 2
  let sum = 0
  for (let i = 0; i < n; i++) {
    const m = i - mid
    const s = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m)
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))
    h[i] = s * w
    sum += h[i]
  }
  if (sum !== 0) for (let i = 0; i < n; i++) h[i] /= sum
  const len = x.length
  const out = new Float32Array(len)
  const half = n >> 1
  // 内部样本：抽头全落在信号内，利用 Hamming 窗偶对称把成对抽头合并成一次乘法；
  // 只有两端各 half 个样本需要单独裁剪抽头范围。
  const innerEnd = len - half
  for (let i = 0; i < len; i++) {
    const lo = i - mid
    if (i >= half && i < innerEnd) {
      let acc = h[half] * x[lo + half]
      for (let k = 0; k < half; k++) acc += h[k] * (x[lo + k] + x[lo + n - 1 - k])
      out[i] = acc
    } else {
      let acc = 0
      const kLo = Math.max(0, -lo)
      const kHi = Math.min(n, len - lo)
      for (let k = kLo; k < kHi; k++) acc += x[lo + k] * h[k]
      out[i] = acc
    }
  }
  return out
}

export function resample(input, srcRate, dstRate = TARGET_RATE) {
  const src = input instanceof Float32Array ? input : Float32Array.from(input)
  if (srcRate === dstRate) return src
  // 降采样先低通到目标 Nyquist 的 0.9 倍，否则高频折回来会污染亮度/质心/气声
  const work = dstRate < srcRate ? firLowpass(src, 0.45 * dstRate, srcRate, 127) : src
  const ratio = srcRate / dstRate
  const outLen = Math.max(1, Math.floor(work.length / ratio))
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(work.length - 1, i0 + 1)
    const frac = pos - i0
    out[i] = work[i0] * (1 - frac) + work[i1] * frac
  }
  return out
}

function makeFFT(n) {
  const levels = Math.round(Math.log2(n))
  const rev = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b)
    rev[i] = r
  }
  const cosT = new Float64Array(n >> 1)
  const sinT = new Float64Array(n >> 1)
  for (let i = 0; i < (n >> 1); i++) {
    cosT[i] = Math.cos((-2 * Math.PI * i) / n)
    sinT[i] = Math.sin((-2 * Math.PI * i) / n)
  }
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  return function fft(inputRe, inputIm) {
    for (let i = 0; i < n; i++) {
      re[rev[i]] = inputRe[i]
      im[rev[i]] = inputIm[i]
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1
      const step = n / size
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = cosT[k]
          const s = sinT[k]
          const a = i + j
          const b = a + half
          // 先把四个复数值读进局部变量，减少对 Float64Array 的重复读取
          const ra = re[a]
          const ia = im[a]
          const rb = re[b]
          const ib = im[b]
          const tr = rb * c - ib * s
          const ti = rb * s + ib * c
          re[a] = ra + tr
          im[a] = ia + ti
          re[b] = ra - tr
          im[b] = ia - ti
        }
      }
    }
    // 直接返回闭包缓冲，调用方在下一帧重填前读取即可，省掉每帧 2×n 次写回
    return { re, im }
  }
}

function hann(n) {
  const w = new Float32Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
  return w
}

/** 零相位一阶低通（正反两遍），写进 dst，用于抽取前的抗混叠。 */
function lowpassFB(src, dst, fc, rate) {
  const n = src.length
  const alpha = 1 - Math.exp((-2 * Math.PI * fc) / rate)
  let acc = n > 0 ? src[0] : 0
  for (let i = 0; i < n; i++) {
    acc += alpha * (src[i] - acc)
    dst[i] = acc
  }
  acc = n > 0 ? dst[n - 1] : 0
  for (let i = n - 1; i >= 0; i--) {
    acc += alpha * (dst[i] - acc)
    dst[i] = acc
  }
  return dst
}

/* ------------------------------------------------------------------- 基频 */

/**
 * YIN CMND 基频估计。frame 已按 targetRate 采样。
 * @returns {{f0:number, clarity:number}}
 */
// 跨帧复用 YIN 的差分/累积数组：60s 音频约 6000 帧，每帧重新分配两个 Float64Array 是纯浪费
let yinScratch = null

export function yinF0(frame, rate, minHz = 60, maxHz = 520) {
  const n = frame.length
  const tauMin = Math.max(2, Math.floor(rate / maxHz))
  const tauMax = Math.min(n - 2, Math.floor(rate / minHz))
  if (tauMax <= tauMin + 2) return { f0: 0, clarity: 0 }
  if (!yinScratch || yinScratch.d.length < tauMax + 2) {
    yinScratch = {
      d: new Float64Array(Math.max(tauMax + 2, 1024)),
      cm: new Float64Array(Math.max(tauMax + 2, 1024)),
      frame: new Float64Array(1024),
    }
  }
  // 帧本身是 Float32，内层 O(n·tau) 循环里反复读取会每次都做一次 f32→f64 转换；
  // 先整帧拷进 Float64 缓冲，内层就只剩纯双精度乘加。
  if (yinScratch.frame.length < n) yinScratch.frame = new Float64Array(Math.max(n, 1024))
  const samples = yinScratch.frame
  for (let i = 0; i < n; i++) samples[i] = frame[i]
  const d = yinScratch.d
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0
    const lim = n - tau
    for (let i = 0; i < lim; i++) {
      const diff = samples[i] - samples[i + tau]
      sum += diff * diff
    }
    d[tau] = sum
  }
  const cm = yinScratch.cm
  let running = 0
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau]
    cm[tau] = running <= 0 ? 1 : (d[tau] * tau) / running
  }
  let best = -1
  const threshold = 0.16
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cm[tau] < threshold) {
      while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++
      best = tau
      break
    }
  }
  if (best < 0) {
    let minVal = Infinity
    let minTau = -1
    for (let t = tauMin; t <= tauMax; t++) {
      if (cm[t] < minVal) {
        minVal = cm[t]
        minTau = t
      }
    }
    if (minVal > 0.42) return { f0: 0, clarity: 0 }
    best = minTau
  }
  let shift = 0
  if (best > tauMin && best < tauMax) {
    const y0 = cm[best - 1]
    const y1 = cm[best]
    const y2 = cm[best + 1]
    const denom = 2 * (2 * y1 - y0 - y2)
    if (denom !== 0) shift = (y2 - y0) / denom
    if (!Number.isFinite(shift) || Math.abs(shift) > 1) shift = 0
  }
  const f0 = rate / (best + shift)
  const clarity = Math.max(0, Math.min(1, 1 - cm[best]))
  return { f0, clarity }
}

/* ------------------------------------------------------------------- LPC */

/** Levinson-Durbin，返回 A(z)=1+a1 z^-1+… 的系数。 */
export function lpc(x, order) {
  const n = x.length
  if (n <= order) return null
  const r = new Float64Array(order + 1)
  for (let k = 0; k <= order; k++) {
    let s = 0
    for (let i = k; i < n; i++) s += x[i] * x[i - k]
    r[k] = s
  }
  if (!(r[0] > 0)) return null
  let a = new Float64Array(order + 1)
  a[0] = 1
  let next = new Float64Array(order + 1)
  let err = r[0]
  for (let i = 1; i <= order; i++) {
    let acc = r[i]
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j]
    const k = -acc / err
    next.set(a)
    for (let j = 1; j < i; j++) next[j] = a[j] + k * a[i - j]
    next[i] = k
    const prev = a
    a = next
    next = prev
    err *= 1 - k * k
    if (!(err > 0)) break
  }
  return a
}

const formantTables = new Map()

/** 160 点频率网格 × order 的 cos/sin 表，按 rate/order 缓存；共振峰在整段音频上要重复求几百次。 */
function formantTable(rate, order, points) {
  const key = rate + ':' + order + ':' + points
  let table = formantTables.get(key)
  if (table) return table
  const fMax = Math.min(7000, rate / 2 - 200)
  const width = order + 1
  const cos = new Float64Array(points * width)
  const sin = new Float64Array(points * width)
  for (let p = 0; p < points; p++) {
    const w = (2 * Math.PI * ((p / (points - 1)) * fMax)) / rate
    for (let k = 1; k <= order; k++) {
      cos[p * width + k] = Math.cos(w * k)
      sin[p * width + k] = Math.sin(w * k)
    }
  }
  table = { fMax, cos, sin }
  formantTables.set(key, table)
  return table
}

/** 沿频率网格求 LPC 包络，返回前三个共振峰频率。 */
function formantsFromLpc(a, rate, count = 3) {
  if (!a) return []
  const order = a.length - 1
  const points = 160
  const table = formantTable(rate, order, points)
  const fMax = table.fMax
  const cosT = table.cos
  const sinT = table.sin
  const width = order + 1
  const env = new Float64Array(points)
  for (let p = 0; p < points; p++) {
    let re = 1
    let im = 0
    const base = p * width
    for (let k = 1; k <= order; k++) {
      re += a[k] * cosT[base + k]
      im -= a[k] * sinT[base + k]
    }
    const mag = Math.hypot(re, im)
    env[p] = mag > 1e-9 ? 1 / mag : 1e9
  }
  let peak = 0
  for (let p = 0; p < points; p++) if (env[p] < 1e8 && env[p] > peak) peak = env[p]
  if (!(peak > 0)) return []
  const found = []
  for (let p = 1; p < points - 1; p++) {
    if (env[p] > env[p - 1] && env[p] >= env[p + 1] && env[p] > peak * 0.12) {
      const f = (p / (points - 1)) * fMax
      if (f < 180) continue
      found.push({ f, v: env[p] })
    }
  }
  found.sort((x, y) => y.v - x.v)
  const picked = []
  for (const cand of found) {
    if (cand.f > fMax - 100) continue
    if (picked.some((p) => Math.abs(p - cand.f) < 140)) continue
    picked.push(cand.f)
    if (picked.length >= count) break
  }
  return picked.sort((x, y) => x - y)
}

/* ----------------------------------------------------------------- 帧分析 */

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.min(sorted.length - 1, lo + 1)
  const frac = idx - lo
  return sorted[lo] * (1 - frac) + sorted[hi] * frac
}

function median(values) {
  if (values.length === 0) return 0
  const s = values.slice().sort((a, b) => a - b)
  return percentile(s, 0.5)
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v))
}

function ramp(v, lo, hi) {
  if (hi === lo) return v >= hi ? 1 : 0
  return clamp01((v - lo) / (hi - lo))
}

function semiRatio(hz) {
  return Math.log2(Math.max(1, hz) / 165)
}

/* --------------------------------------------------------------- 主音色表 */

export const MAIN_VOICES = [
  { id: 'loli', name: '萝莉音', en: 'Loli', gender: 'f', desc: '语气稚嫩，吐字偏软，听起来甜甜的，语速偏慢。' },
  { id: 'shaoLuo', name: '少萝音', en: 'Young Loli', gender: 'f', desc: '萝莉与少女之间，依旧软甜，语气里多一点傲娇。' },
  { id: 'shaoNv', name: '少女音', en: 'Girl', gender: 'f', desc: '语速轻快、吐字清晰，清甜明亮，像温风拂面。' },
  { id: 'shaoYu', name: '少御音', en: 'Young Lady', gender: 'f', desc: '少女之上御姐之下，比少女多几分成熟与温润。' },
  { id: 'yuJie', name: '御姐音', en: 'Mature Lady', gender: 'f', desc: '声线偏低、干净利落，端庄里带着不容抗拒。' },
  { id: 'yuMa', name: '御妈音', en: 'Motherly Lady', gender: 'f', desc: '御姐更沉一档，少几分冷艳，多几分魅惑与包覆感。' },
  { id: 'daMa', name: '大妈音', en: 'Auntie', gender: 'f', desc: '低沉饱满、穿透力强，胸腔共鸣重。' },
  { id: 'zhengTai', name: '正太音', en: 'Boy', gender: 'm', desc: '语气稚嫩，像变声期前的小男孩，轻而亮。' },
  { id: 'shaoNian', name: '少年音', en: 'Youth', gender: 'm', desc: '吐字清晰，略带稚嫩，已有阳刚的底色。' },
  { id: 'qingNian', name: '青年音', en: 'Young Man', gender: 'm', desc: '干净温暖，清亮舒服，像叶间散落的暖阳。' },
  { id: 'qingShu', name: '青叔音', en: 'Mature Man', gender: 'm', desc: '青年与大叔之间，尾音低沉，带一点气泡与磁性。' },
  { id: 'daShu', name: '大叔音', en: 'Uncle', gender: 'm', desc: '厚重低沉、胸腔共鸣明显，磁性十足。' },
  { id: 'neutral', name: '中性音', en: 'Neutral', gender: 'n', desc: '男女特征交织，一时听不出性别的干净声线。' },
]

export const AUX_VOICES = [
  { id: 'husky', name: '烟酒嗓', en: 'Husky', desc: '声带磨损的沙哑，颗粒感明显。' },
  { id: 'breathy', name: '气声', en: 'Breathy', desc: '气息多过声带，轻、飘、贴耳。' },
  { id: 'lazy', name: '磕音', en: 'Lazy', desc: '慵懒没睡醒，音高平稳、语速慵懒。' },
  { id: 'childish', name: '幼齿音', en: 'Childish', desc: '奶声奶气，共鸣位置高、偏口腔。' },
  { id: 'nasal', name: '鼻音', en: 'Nasal', desc: '鼻腔共鸣重，声音往前顶。' },
  { id: 'fry', name: '气泡音', en: 'Vocal Fry', desc: '低频的气泡颗粒，常在句尾出现。' },
  { id: 'bright', name: '明亮音', en: 'Bright', desc: '高频穿透力强，清亮抓耳。' },
  { id: 'warm', name: '温暖音', en: 'Warm', desc: '中低频饱满，厚实耐听。' },
]

const CP_TABLE = {
  loli: '正太音', shaoLuo: '少年音', shaoNv: '青年音', shaoYu: '青叔音',
  yuJie: '大叔音', yuMa: '青叔音', daMa: '大叔音', zhengTai: '萝莉音',
  shaoNian: '少萝音', qingNian: '少女音', qingShu: '少御音', daShu: '御姐音',
  neutral: '中性音',
}

/* ------------------------------------------------------------------ 分析 */

function emptyResult(reason) {
  return { ok: false, reason, duration: 0, voicedRatio: 0, confidence: 0 }
}

/**
 * 一段单人说话的声鉴分析。
 * @param {Float32Array} samples 单声道采样
 * @param {number} sampleRate 采样率
 */
/** 年龄感：声区定主档，音色厚度/稳度把年龄段往大推、甜度往小拉。 */
function ageBandOf(f0, isFemale, dims) {
  let base
  if (isFemale) {
    base = f0 >= 240 ? 14 : f0 >= 210 ? 20 : f0 >= 188 ? 25 : f0 >= 168 ? 32 : f0 >= 150 ? 40 : 50
  } else {
    base = f0 >= 200 ? 13 : f0 >= 175 ? 18 : f0 >= 145 ? 26 : f0 >= 120 ? 34 : f0 >= 105 ? 42 : 50
  }
  const thick = (dims.thick || 0) / 100
  const sweet = (dims.sweet || 0) / 100
  const stable = (dims.stable || 0) / 100
  const age = base + thick * 6 - sweet * 4 + stable * 2 - 3
  return Math.max(10, Math.min(58, Math.round(age)))
}

export function analyzeVoice(samples, sampleRate) {
  const src = samples instanceof Float32Array ? samples : Float32Array.from(samples)
  if (!src.length || !(sampleRate > 0)) return emptyResult('empty')
  if (src.length / sampleRate < 1.2) return emptyResult('short')

  let peak = 0
  let sumSq = 0
  for (let i = 0; i < src.length; i++) {
    const v = src[i]
    const a = v < 0 ? -v : v
    if (a > peak) peak = a
    sumSq += v * v
  }
  if (peak < 0.004) return emptyResult('silent')

  const rate = TARGET_RATE
  const x = resample(src, sampleRate, rate)
  const duration = x.length / rate

  let mean = 0
  for (let i = 0; i < x.length; i++) mean += x[i]
  mean /= x.length
  for (let i = 0; i < x.length; i++) x[i] -= mean

  const frameLen = Math.round((rate * FRAME_MS) / 1000)
  const hop = Math.round((rate * HOP_MS) / 1000)
  if (x.length < frameLen * 2) return emptyResult('short')
  const frameCount = Math.floor((x.length - frameLen) / hop) + 1

  const fftSize = 1024
  const fft = makeFFT(fftSize)
  const window = hann(frameLen)
  const re = new Float64Array(fftSize)
  const im = new Float64Array(fftSize)
  const frame = new Float32Array(frameLen)
  const framePre = new Float32Array(frameLen)
  const pitchSource = new Float32Array(frameLen)
  const halfFrame = new Float32Array(Math.floor(frameLen / 2))

  const frames = new Array(frameCount)
  const allRmsDb = new Float64Array(frameCount)
  const zcAll = new Uint16Array(frameCount)

  // 第一遍只算能量/过零率，先得到全片门限；明显达不到门限的帧不必做 FFT 与 YIN
  for (let f = 0; f < frameCount; f++) {
    const start = f * hop
    let energy = 0
    let zc = 0
    let prev = 0
    for (let i = 0; i < frameLen; i++) {
      const v = x[start + i]
      energy += v * v
      if ((v >= 0) !== (prev >= 0)) zc++
      prev = v
    }
    const rms = Math.sqrt(energy / frameLen)
    allRmsDb[f] = 20 * Math.log10(Math.max(rms, 1e-7))
    zcAll[f] = zc
  }

  const sortedDb = Float64Array.from(allRmsDb).sort()
  const noiseFloor = percentile(sortedDb, 0.15)
  const loudLevel = percentile(sortedDb, 0.95)
  const dynamic = loudLevel - noiseFloor
  const vadThreshold = noiseFloor + Math.max(5, dynamic * 0.35)
  const fallbackLevel = Math.max(noiseFloor, loudLevel - 24)
  // 主门限要求 rmsDb > vadThreshold，兜底要求 rmsDb > fallbackLevel；
  // 不超过两者中较小值的帧在两条路径下都不可能成为有声帧，谱分析与基频直接跳过。
  const gate = Math.min(vadThreshold, fallbackLevel)

  for (let f = 0; f < frameCount; f++) {
    const start = f * hop
    const rmsDb = allRmsDb[f]
    if (!(rmsDb > gate)) {
      frames[f] = {
        rmsDb,
        zcr: zcAll[f] / frameLen,
        centroid: 0,
        brightness: 0,
        hfRatio: 0,
        lowRatio: 0,
        nasalRatio: 0,
        f0: 0,
        clarity: 0,
        formants: [],
      }
      continue
    }

    // 预加重 + 加窗（frame 同时留给低通抽取用）
    for (let i = 0; i < frameLen; i++) {
      const v = x[start + i]
      frame[i] = v
      const pre = v - 0.97 * (i > 0 ? x[start + i - 1] : 0)
      framePre[i] = pre
      re[i] = pre * window[i]
      im[i] = 0
    }
    for (let i = frameLen; i < fftSize; i++) {
      re[i] = 0
      im[i] = 0
    }
    const spec = fft(re, im)
    const specRe = spec.re
    const specIm = spec.im

    const binHz = rate / fftSize
    let total = 0
    let centroidNum = 0
    let hi = 0
    let veryHi = 0
    let low = 0
    let midNasal = 0
    for (let b = 1; b < fftSize / 2; b++) {
      const mag = specRe[b] * specRe[b] + specIm[b] * specIm[b]
      const hz = b * binHz
      total += mag
      centroidNum += mag * hz
      if (hz >= 2000) hi += mag
      if (hz >= 4000) veryHi += mag
      if (hz <= 500) low += mag
      if (hz >= 250 && hz <= 650) midNasal += mag
    }
    const centroid = total > 0 ? centroidNum / total : 0
    const brightness = total > 0 ? hi / total : 0
    const hfRatio = total > 0 ? veryHi / total : 0
    const lowRatio = total > 0 ? low / total : 0
    const nasalRatio = total > 0 ? midNasal / total : 0

    lowpassFB(frame, pitchSource, 1800, rate)
    for (let i = 0; i < halfFrame.length; i++) {
      const a = pitchSource[i * 2 - 1] || 0
      const b = pitchSource[i * 2]
      const c = pitchSource[i * 2 + 1] || 0
      halfFrame[i] = (a + 2 * b + c) / 4
    }
    const pitch = yinF0(halfFrame, rate / 2)

    frames[f] = {
      rmsDb,
      zcr: zcAll[f] / frameLen,
      centroid,
      brightness,
      hfRatio,
      lowRatio,
      nasalRatio,
      f0: pitch.f0,
      clarity: pitch.clarity,
      formants: [],
    }
  }

  let voicedFrames = 0
  for (let f = 0; f < frames.length; f++) {
    const fr = frames[f]
    if (fr.rmsDb > vadThreshold && fr.clarity > 0.45) {
      fr.voiced = true
      voicedFrames++
    } else {
      fr.voiced = false
    }
  }

  // 兜底：全程无停顿（几乎没有静音段）时 dynamic 很小，上面的门限会把一切都挡掉
  if (voicedFrames < Math.max(12, frames.length * 0.08)) {
    voicedFrames = 0
    for (let f = 0; f < frames.length; f++) {
      const fr = frames[f]
      const ok = fr.rmsDb > fallbackLevel && fr.clarity > 0.35 && fr.f0 > 55 && fr.f0 < 620
      fr.voiced = ok
      if (ok) voicedFrames++
    }
  }

  if (voicedFrames < 12) return emptyResult('noSpeech')

  // 共振峰只在有声帧上求，省一半算力
  const voicedList = []
  for (let f = 0; f < frameCount; f++) {
    const fr = frames[f]
    if (!fr.voiced) continue
    voicedList.push(fr)
    const start = f * hop
    for (let i = 0; i < frameLen; i++) {
      const pre = x[start + i] - 0.97 * (i > 0 ? x[start + i - 1] : 0)
      framePre[i] = pre * window[i]
    }
    const a = lpc(framePre, 16)
    fr.formants = formantsFromLpc(a, rate)
  }

  const f0Vals = voicedList.map((f) => f.f0).filter((v) => v > 55 && v < 620)
  if (f0Vals.length < 12) return emptyResult('noSpeech')
  const f0Sorted = f0Vals.slice().sort((a, b) => a - b)
  const f0Median = percentile(f0Sorted, 0.5)
  const f0P10 = percentile(f0Sorted, 0.1)
  const f0P90 = percentile(f0Sorted, 0.9)

  // F0 抖动：相邻有声帧的相对差，剔除八度跳变
  const jitters = []
  const semis = []
  for (let i = 1; i < voicedList.length; i++) {
    const a = voicedList[i - 1].f0
    const b = voicedList[i].f0
    if (!(a > 55 && b > 55)) continue
    const r = Math.abs(Math.log2(b / a))
    if (r < 0.5) {
      jitters.push(r)
      semis.push(semiRatio(b))
    }
  }
  const jitter = jitters.length ? jitters.reduce((s, v) => s + v, 0) / jitters.length : 0.02
  const f0StdSemitone = (() => {
    if (semis.length < 4) return 1.2
    const m = semis.reduce((s, v) => s + v, 0) / semis.length
    const v = semis.reduce((s, x2) => s + (x2 - m) * (x2 - m), 0) / semis.length
    return Math.sqrt(v)
  })()

  const shimmers = []
  for (let i = 1; i < voicedList.length; i++) {
    const a = voicedList[i - 1].rmsDb
    const b = voicedList[i].rmsDb
    shimmers.push(Math.abs(b - a))
  }
  const shimmer = shimmers.length ? shimmers.reduce((s, v) => s + v, 0) / shimmers.length : 0

  const meanOf = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0)
  const centroid = meanOf(voicedList.map((f) => f.centroid))
  const brightness = meanOf(voicedList.map((f) => f.brightness))
  const hfRatio = meanOf(voicedList.map((f) => f.hfRatio))
  const lowRatio = meanOf(voicedList.map((f) => f.lowRatio))
  const nasalRatio = meanOf(voicedList.map((f) => f.nasalRatio))
  const zcr = meanOf(voicedList.map((f) => f.zcr))
  const clarity = meanOf(voicedList.map((f) => f.clarity))
  const hnr = Math.max(0, Math.min(40, clarity * 32 - jitter * 260))

  const f1List = []
  const f2List = []
  const f3List = []
  for (const fr of voicedList) {
    const items = fr.formants
    if (items.length >= 1 && items[0] > 200 && items[0] < 1200) f1List.push(items[0])
    if (items.length >= 2 && items[1] > 700 && items[1] < 3200) f2List.push(items[1])
    if (items.length >= 3 && items[2] > 1600 && items[2] < 4200) f3List.push(items[2])
  }
  const f1 = median(f1List)
  const f2 = median(f2List)
  const f3 = median(f3List)
  const formantTrust = clamp01(f3List.length / Math.max(1, voicedList.length * 0.35))

  // 语速：把有声帧的 RMS 序列过中值阈值，数上升沿
  const voicedDbSeries = voicedList.map((f) => f.rmsDb)
  const dbSorted = voicedDbSeries.slice().sort((a, b) => a - b)
  const dbMid = percentile(dbSorted, 0.4)
  let onsets = 0
  let wasAbove = false
  for (const db of voicedDbSeries) {
    const above = db > dbMid
    if (above && !wasAbove) onsets++
    wasAbove = above
  }
  const voicedDuration = (voicedList.length * hop) / rate
  const syllableRate = voicedDuration > 0 ? onsets / voicedDuration : 0

  const voicedRatio = voicedFrames / frameCount
  const snrDb = loudLevel - noiseFloor

  // 性别判定：F0 中位 + F0 低端（P10）+ F3，三原型对数距离。
  // P10 比中位更硬：男声整段很少过 160Hz，女声也很难把低音压到 120Hz 以下。
  // F3 只在共振峰估计足够可信时参与——估偏的时候（真实样本上能差出 800Hz）噪声比信号大。
  const f0L = Math.log2(Math.max(60, f0Median))
  const p10L = Math.log2(Math.max(60, f0P10 > 0 ? f0P10 : f0Median))
  const useF3 = formantTrust > 0.6 && Number.isFinite(f3) && f3 > 400
  const f3L = useF3 ? Math.log2(f3) : 0
  const P10_WEIGHT = 1.6
  const F3_WEIGHT = 0.8
  const dF =
    (f0L - Math.log2(212)) ** 2 +
    P10_WEIGHT * (p10L - Math.log2(195)) ** 2 +
    (useF3 ? F3_WEIGHT * (f3L - Math.log2(2880)) ** 2 : 0)
  const dM =
    (f0L - Math.log2(132)) ** 2 +
    P10_WEIGHT * (p10L - Math.log2(105)) ** 2 +
    (useF3 ? F3_WEIGHT * (f3L - Math.log2(2480)) ** 2 : 0)
  const genderScore = dM - dF
  const isFemale = genderScore > 0

  const voiced = MAIN_VOICES
  const w = (id) => voiced.find((v) => v.id === id)
  let main
  if (isFemale) {
    if (f0Median >= 270) main = w('loli')
    else if (f0Median >= 240) main = w('shaoLuo')
    else if (f0Median >= 212) main = w('shaoNv')
    else if (f0Median >= 188) main = w('shaoYu')
    else if (f0Median >= 168) main = w('yuJie')
    else if (f0Median >= 148) main = w('yuMa')
    else main = w('daMa')
  } else {
    if (f0Median >= 218) main = w('zhengTai')
    else if (f0Median >= 175) main = w('shaoNian')
    else if (f0Median >= 136) main = w('qingNian')
    else if (f0Median >= 110) main = w('qingShu')
    else main = w('daShu')
  }

  // 辅音色打分
  const auxScores = {
    husky: 100 * (0.3 * ramp(jitter, 0.02, 0.08) + 0.5 * ramp(14 - hnr, 0, 14) + 0.2 * ramp(shimmer, 2.5, 9)),
    breathy: 100 * (0.5 * ramp(hfRatio, 0.06, 0.26) + 0.3 * ramp(16 - hnr, 0, 16) + 0.2 * ramp(zcr, 0.06, 0.2)),
    // 磕音/枕头音的本质是「拖」：语速不快就没有这一项，避免把语速平稳的朗读声算成慵懒
    lazy:
      syllableRate < 4.6
        ? 100 * (0.35 * ramp(0.9 - f0StdSemitone, 0, 0.9) + 0.4 * ramp(4.4 - syllableRate, 0, 1.8) + 0.25 * ramp(hfRatio, 0.06, 0.2))
        : 0,
    childish: 100 * (0.4 * ramp(f1, 520, 860) + 0.3 * ramp(f0Median, 210, 300) + 0.3 * ramp(5.2 - syllableRate, 0, 2)),
    nasal: 100 * (0.5 * ramp(nasalRatio, 0.22, 0.5) + 0.3 * ramp(760 - f1, 0, 380) + 0.2 * ramp(1500 - f2, 0, 900)),
    fry: 100 * (0.5 * ramp(120 - f0Median, 0, 55) + 0.3 * ramp(jitter, 0.02, 0.06) + 0.2 * ramp(10 - hnr, 0, 10)),
    bright: 100 * (0.6 * ramp(centroid, 1900, 3700) + 0.4 * ramp(brightness, 0.1, 0.45)),
    warm: 100 * (0.6 * ramp(lowRatio, 0.3, 0.62) + 0.4 * ramp(190 - f0Median, 0, 80)),
  }
  const aux = Object.entries(auxScores)
    .map(([id, score]) => ({ id, score }))
    .filter((a) => a.score >= 44)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
  const auxSum = aux.reduce((s, a) => s + a.score, 0)
  const auxOut = aux.map((a) => {
    const meta = AUX_VOICES.find((v) => v.id === a.id)
    return { id: a.id, name: meta.name, en: meta.en, desc: meta.desc, score: Math.round(a.score), share: auxSum > 0 ? a.score / auxSum : 0 }
  })

  // 六维
  const dims = {
    sweet: Math.round(100 * clamp01(0.42 * ramp(f0Median, 150, 280) + 0.3 * ramp(brightness, 0.06, 0.3) + 0.28 * ramp(f1, 420, 800))),
    bright: Math.round(100 * clamp01(0.6 * ramp(centroid, 1400, 3200) + 0.4 * ramp(brightness, 0.08, 0.32))),
    thick: Math.round(100 * clamp01(0.55 * ramp(lowRatio, 0.28, 0.6) + 0.45 * ramp(200 - f0Median, 0, 90))),
    breath: Math.round(100 * clamp01(0.45 * ramp(hfRatio, 0.05, 0.24) + 0.35 * ramp(16 - hnr, 0, 14) + 0.2 * ramp(zcr, 0.05, 0.18))),
    pure: Math.round(100 * clamp01(0.75 * ramp(hnr, 2, 22) + 0.25 * ramp(0.06 - jitter, 0, 0.04))),
    stable: Math.round(100 * clamp01(0.5 * ramp(2.2 - f0StdSemitone, 0, 2.2) + 0.3 * ramp(5 - shimmer, 0, 5) + 0.2 * ramp(0.02 - jitter, 0, 0.015))),
  }

  const quality =
    0.34 * dims.pure +
    0.26 * dims.stable +
    0.18 * clamp01(100 - Math.abs(dims.bright - 62)) +
    0.12 * clamp01(100 - Math.abs(dims.thick - (isFemale ? 32 : 58)) * 1.4) +
    0.1 * ramp(snrDb, 8, 32)
  const score = Math.max(6, Math.min(9.9, 6 + (quality / 100) * 3.9))
  const grade = score >= 9 ? 'SSS' : score >= 8 ? 'SS' : 'S'

  const confidence = clamp01(
    0.35 * clamp01(voicedRatio / 0.5) +
      0.25 * clamp01((voicedDuration * rate) / (rate * 4)) +
      0.2 * clamp01(clarity * 1.4) +
      0.2 * clamp01(snrDb / 26),
  )

  return {
    ok: true,
    reason: 'ok',
    duration,
    voicedRatio,
    voicedDuration,
    snrDb,
    gender: isFemale ? 'female' : 'male',
    ageBand: ageBandOf(f0Median, isFemale, dims),
    loudness: Number(loudLevel.toFixed(1)),
    f0Median: Math.round(f0Median),
    f0P10: Math.round(f0P10),
    f0P90: Math.round(f0P90),
    f0RangeSemitone: Math.round(12 * Math.log2(Math.max(1, f0P90) / Math.max(1, f0P10))),
    f0StdSemitone: Number(f0StdSemitone.toFixed(2)),
    jitter: Number((jitter * 100).toFixed(2)),
    shimmer: Number(shimmer.toFixed(2)),
    hnr: Math.round(hnr),
    centroid: Math.round(centroid),
    brightness: Number(brightness.toFixed(3)),
    f1: Math.round(f1),
    f2: Math.round(f2),
    f3: Math.round(f3),
    formantTrust: Number(formantTrust.toFixed(2)),
    syllableRate: Number(syllableRate.toFixed(2)),
    genderScore: Number(genderScore.toFixed(3)),
    main: { ...main, score: Math.round(60 + quality * 0.4) },
    aux: auxOut,
    dims,
    grade,
    score: Number(score.toFixed(1)),
    cp: CP_TABLE[main.id] || '中性音',
    confidence: Number(confidence.toFixed(2)),
  }
}
