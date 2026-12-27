/* 声鉴卡 · 客户端 UI 模板（dev/build.mjs 会把 DSP 核心注入占位处后生成 client.js） */
window.__ModuleLoader__.load({
  id: 'dsh-voice-card',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { useEffect, useRef, useState } = React
    const h = React.createElement

    /* ===== voice-core：由 dev/voice-core.mjs 生成，勿手改 ===== */
    const CORE = (function () {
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

      function resample(input, srcRate, dstRate = TARGET_RATE) {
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

      function yinF0(frame, rate, minHz = 60, maxHz = 520) {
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
      function lpc(x, order) {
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

      const MAIN_VOICES = [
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

      const AUX_VOICES = [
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

      function analyzeVoice(samples, sampleRate) {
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

      return { analyzeVoice, resample, yinF0, lpc, MAIN_VOICES, AUX_VOICES }
    })()
    /* ===== voice-core end ===== */

    const NS = 'voice-card'
    const MIN_SEC = 3
    const MAX_SEC = 60
    const RECOMMEND_SEC = 20

    const T = {
      title: '声鉴卡',
      subtitle: '录一段说话声，测你的声音类型',
      start: '开始录音',
      stop: '停止',
      again: '再测一次',
      pick: '选音频文件',
      recording: '正在录音',
      starting: '正在打开麦克风…',
      analyzing: '正在分析…',
      tip: `建议说 ${RECOMMEND_SEC} 秒左右，像平时说话那样自然`,
      tipTooShort: `太短了，至少要说 ${MIN_SEC} 秒`,
      noMic: '拿不到麦克风：请检查系统麦克风权限',
      micDenied: '麦克风权限被拒绝了，请在浏览器里允许访问麦克风',
      decodeFail: '这段音频解不开，换一段试试（wav/mp3/m4a 都可以）',
      analyzeFail: '分析出错了，请再试一次',
      noSpeech: '没听到连续的人声，靠近麦克风再说一次',
      mainVoice: '主音色',
      auxVoice: '辅音色',
      auxNone: '没有特别突出的辅音色',
      cp: '最佳 CP',
      params: '声学参数',
      dims: '六维',
      score: '分',
      replay: '录音回放',
      empty: '还没有结果',
    }

    const DIM_LABELS = [
      ['sweet', '甜'],
      ['bright', '亮'],
      ['thick', '厚'],
      ['breath', '气'],
      ['pure', '净'],
      ['stable', '稳'],
    ]

    const CSS = `
.vc-root{position:fixed;right:20px;bottom:92px;z-index:2147483000;width:352px;max-height:min(78vh,720px);
  display:flex;flex-direction:column;border-radius:16px;overflow:hidden;
  background:var(--dsw-alias-bg-elevated,#1b1d23);color:var(--dsw-alias-text-primary,#e8eaf0);
  border:1px solid var(--dsw-alias-border-secondary,rgba(255,255,255,.12));
  box-shadow:0 18px 48px rgba(0,0,0,.42);font-size:13px;line-height:1.5;
  animation:vc-in .18s ease-out}
@keyframes vc-in{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
.vc-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-secondary,rgba(255,255,255,.1))}
.vc-title{font-weight:600;font-size:14px;letter-spacing:.5px}
.vc-sub{font-size:11px;opacity:.55;margin-top:1px}
.vc-x{margin-left:auto;width:24px;height:24px;border-radius:8px;border:0;cursor:pointer;
  background:transparent;color:inherit;opacity:.6;font-size:15px;line-height:1}
.vc-x:hover{opacity:1;background:var(--dsw-alias-bg-secondary,rgba(255,255,255,.08))}
.vc-body{padding:14px;overflow:auto;flex:1}
.vc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;
  padding:8px 14px;border-radius:10px;border:1px solid var(--dsw-alias-border-secondary,rgba(255,255,255,.14));
  background:var(--dsw-alias-bg-secondary,rgba(255,255,255,.06));color:inherit;cursor:pointer;
  font-size:12.5px;font-weight:500;transition:all .15s}
.vc-btn:hover{background:var(--dsw-alias-bg-tertiary,rgba(255,255,255,.11))}
.vc-btn.primary{background:linear-gradient(135deg,#3b82f6,#8b5cf6);border-color:transparent;color:#fff}
.vc-btn.primary:hover{filter:brightness(1.1)}
.vc-btn.danger{background:linear-gradient(135deg,#ef4444,#f97316);border-color:transparent;color:#fff}
.vc-btn:disabled{opacity:.5;cursor:default}
.vc-center{display:flex;flex-direction:column;align-items:center;gap:10px;padding:6px 0 4px}
.vc-orb{position:relative;width:96px;height:96px;border-radius:50%;display:grid;place-items:center;
  background:radial-gradient(circle at 50% 40%,rgba(59,130,246,.32),rgba(139,92,246,.16) 60%,transparent 72%);
  cursor:pointer;border:1px solid rgba(139,92,246,.4);transition:transform .12s}
.vc-orb:hover{transform:scale(1.03)}
.vc-orb .vc-ring{position:absolute;inset:-6px;border-radius:50%;border:2px solid rgba(99,102,241,.45);
  transform:scale(var(--p,0.9));opacity:.85;transition:transform .08s linear}
.vc-orb .vc-ico{font-size:26px;line-height:1;filter:drop-shadow(0 2px 6px rgba(0,0,0,.4))}
.vc-orb.rec{background:radial-gradient(circle at 50% 40%,rgba(239,68,68,.4),rgba(249,115,22,.2) 60%,transparent 72%);
  border-color:rgba(239,68,68,.6)}
.vc-timer{font-variant-numeric:tabular-nums;font-size:20px;font-weight:600;letter-spacing:1px}
.vc-meter{width:100%;height:5px;border-radius:99px;background:rgba(255,255,255,.1);overflow:hidden;margin-top:2px}
.vc-meter>i{display:block;height:100%;border-radius:99px;
  background:linear-gradient(90deg,#22d3ee,#3b82f6,#8b5cf6);transform-origin:left;transition:transform .09s linear}
.vc-tip{font-size:11px;opacity:.55;text-align:center}
.vc-err{font-size:11.5px;color:#fca5a5;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.3);
  border-radius:10px;padding:8px 10px;margin-top:10px}
.vc-card{margin-top:14px;border-radius:14px;padding:14px;
  background:linear-gradient(160deg,rgba(59,130,246,.13),rgba(139,92,246,.09) 55%,transparent);
  border:1px solid rgba(139,92,246,.26)}
.vc-name{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.vc-name b{font-size:24px;font-weight:700;letter-spacing:1px;
  background:linear-gradient(135deg,#7dd3fc,#a78bfa);-webkit-background-clip:text;background-clip:text;color:transparent}
.vc-badge{font-size:11px;font-weight:700;padding:2px 8px;border-radius:99px;letter-spacing:.6px;
  background:linear-gradient(135deg,#f59e0b,#fbbf24);color:#241a00}
.vc-badge.sss{background:linear-gradient(135deg,#f43f5e,#fb7185);color:#fff}
.vc-badge.ss{background:linear-gradient(135deg,#8b5cf6,#c084fc);color:#fff}
.vc-score{margin-left:auto;font-size:13px;font-weight:600;opacity:.85;font-variant-numeric:tabular-nums}
.vc-lean{font-size:11px;opacity:.6;margin-top:2px}
.vc-sec{margin-top:12px}
.vc-sec>h4{margin:0 0 6px;font-size:11px;font-weight:600;opacity:.5;letter-spacing:1px;text-transform:uppercase}
.vc-chips{display:flex;gap:6px;flex-wrap:wrap}
.vc-chip{font-size:11.5px;padding:3px 9px;border-radius:99px;
  background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1)}
.vc-chip em{font-style:normal;opacity:.55;margin-left:3px;font-size:10.5px}
.vc-aux-main{background:linear-gradient(135deg,rgba(59,130,246,.3),rgba(139,92,246,.24));border-color:rgba(139,92,246,.45)}
.vc-aux-empty{font-size:11.5px;opacity:.5}
.vc-radar{display:flex;align-items:center;gap:10px}
.vc-radar svg{flex:none}
.vc-bars{flex:1;display:grid;gap:4px}
.vc-bar{display:grid;grid-template-columns:18px 1fr 26px;align-items:center;gap:6px;font-size:10.5px}
.vc-bar span:first-child{opacity:.55}
.vc-bar i{display:block;height:4px;border-radius:99px;background:rgba(255,255,255,.1);overflow:hidden}
.vc-bar i>b{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#22d3ee,#8b5cf6)}
.vc-bar span:last-child{text-align:right;opacity:.7;font-variant-numeric:tabular-nums}
.vc-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:11.5px}
.vc-kv dt{opacity:.5}
.vc-kv dd{margin:0;font-variant-numeric:tabular-nums}
.vc-foot{display:flex;gap:8px;margin-top:14px}
.vc-foot .vc-btn{flex:1}
.vc-trigger{Width:28px;height:28px;min-width:28px;display:grid;place-items:center;border-radius:8px;
  border:0;background:transparent;color:inherit;cursor:pointer;opacity:.62;transition:all .14s}
.vc-trigger:hover{opacity:1;background:var(--dsw-alias-bg-secondary,rgba(255,255,255,.09))}
.vc-trigger.on{opacity:1;background:rgba(139,92,246,.2);color:#c4b5fd}
.vc-trigger svg{display:block}
`

    /* ------------------------------------------------------------ 工具 */

    function secToClock(s) {
      const m = Math.floor(s / 60)
      const r = Math.floor(s % 60)
      return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    }

    function mixDown(buffer) {
      const n = buffer.length
      const channels = buffer.numberOfChannels
      if (channels === 1) return buffer.getChannelData(0)
      const out = new Float32Array(n)
      for (let c = 0; c < channels; c++) {
        const d = buffer.getChannelData(c)
        for (let i = 0; i < n; i++) out[i] += d[i] / channels
      }
      return out
    }

    function pickMime() {
      if (typeof MediaRecorder === 'undefined') return ''
      const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
      for (const m of list) {
        try {
          if (MediaRecorder.isTypeSupported(m)) return m
        } catch (e) {
          /* 忽略 */
        }
      }
      return ''
    }

    function reasonText(reason) {
      if (reason === 'noSpeech') return T.noSpeech
      if (reason === 'tooShort') return T.tipTooShort
      if (reason === 'silent') return T.noSpeech
      return T.noSpeech
    }

    /* ------------------------------------------------------------ 雷达 */

    function Radar({ dims }) {
      const R = 46
      const cx = 58
      const cy = 56
      const n = DIM_LABELS.length
      const axis = (i, r) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
      }
      const ringPath = (r) =>
        DIM_LABELS.map((_, i) => axis(i, r).join(',')).join(' ')
      const valuePts = DIM_LABELS.map(([k], i) => {
        const v = Math.max(0, Math.min(100, Number(dims[k]) || 0))
        return axis(i, (v / 100) * R).join(',')
      }).join(' ')
      return h(
        'svg',
        { width: 132, height: 118, viewBox: '0 0 132 118' },
        [0.33, 0.66, 1].map((f, i) =>
          h('polygon', {
            key: 'g' + i,
            points: ringPath(R * f),
            fill: 'none',
            stroke: 'rgba(255,255,255,.12)',
            strokeWidth: 0.8,
          }),
        ),
        DIM_LABELS.map((_, i) => {
          const a = axis(i, R)
          return h('line', {
            key: 'a' + i,
            x1: cx,
            y1: cy,
            x2: a[0],
            y2: a[1],
            stroke: 'rgba(255,255,255,.1)',
            strokeWidth: 0.8,
          })
        }),
        h('polygon', {
          points: valuePts,
          fill: 'rgba(139,92,246,.32)',
          stroke: '#a78bfa',
          strokeWidth: 1.4,
        }),
        DIM_LABELS.map(([k, label], i) => {
          const p = axis(i, R + 13)
          return h(
            'text',
            {
              key: 't' + i,
              x: p[0],
              y: p[1] + 3,
              fontSize: 9,
              textAnchor: 'middle',
              fill: 'rgba(255,255,255,.62)',
            },
            label,
          )
        }),
      )
    }

    /* ------------------------------------------------------------ 结果 */

    function ResultCard({ result }) {
      const grade = result.grade || 'S'
      const cls = grade === 'SSS' ? 'vc-badge sss' : grade === 'SS' ? 'vc-badge ss' : 'vc-badge'
      const lean = result.gender === 'female' ? '女声倾向' : '男声倾向'
      const range = `${Math.round(result.f0P10)}–${Math.round(result.f0P90)} Hz`
      return h(
        'div',
        { className: 'vc-card' },
        h(
          'div',
          { className: 'vc-name' },
          h('b', null, result.main.name),
          h('span', { className: cls }, grade),
          h('span', { className: 'vc-score' }, `${result.score.toFixed(1)} ${T.score}`),
        ),
        h('div', { className: 'vc-lean' }, `${lean} · 年龄感约 ${result.ageBand} 岁`),

        h(
          'div',
          { className: 'vc-sec' },
          h('h4', null, T.auxVoice),
          h(
            'div',
            { className: 'vc-chips' },
            result.aux.length === 0
              ? h('span', { className: 'vc-aux-empty' }, T.auxNone)
              : result.aux.slice(0, 3).map((a, i) =>
                  h(
                    'span',
                    { key: a.id, className: i === 0 ? 'vc-chip vc-aux-main' : 'vc-chip' },
                    a.name,
                    h('em', null, `${Math.round(a.share * 100)}%`),
                  ),
                ),
          ),
        ),

        h(
          'div',
          { className: 'vc-sec' },
          h('h4', null, T.dims),
          h(
            'div',
            { className: 'vc-radar' },
            h(Radar, { dims: result.dims }),
            h(
              'div',
              { className: 'vc-bars' },
              DIM_LABELS.map(([k, label]) =>
                h(
                  'div',
                  { key: k, className: 'vc-bar' },
                  h('span', null, label),
                  h('i', null, h('b', { style: { width: `${Math.round(result.dims[k])}%` } })),
                  h('span', null, Math.round(result.dims[k])),
                ),
              ),
            ),
          ),
        ),

        h(
          'div',
          { className: 'vc-sec' },
          h('h4', null, T.params),
          h(
            'dl',
            { className: 'vc-kv' },
            h('dt', null, '基频中位'),
            h('dd', null, `${Math.round(result.f0Median)} Hz`),
            h('dt', null, '音域'),
            h('dd', null, range),
            h('dt', null, '共振峰'),
            h(
              'dd',
              null,
              [result.f1, result.f2, result.f3]
                .map((v) => Math.round(v || 0))
                .join(' / '),
            ),
            h('dt', null, '语速'),
            h('dd', null, `${result.syllableRate.toFixed(1)} 音节/秒`),
            h('dt', null, '响度'),
            h('dd', null, `${result.loudness.toFixed(1)} dB`),
            h('dt', null, T.cp),
            h('dd', null, result.cp || '—'),
          ),
        ),
      )
    }

    /* ------------------------------------------------------------ 面板 */

    const modeKey = 'voice-card.analysis-mode'
    function isCloud() {
      try { return localStorage.getItem(modeKey) === 'model' } catch { return false }
    }
    function Settings() {
      const [cloud, setCloud] = useState(isCloud)
      const [error, setError] = useState('')
      const [cfg,setCfg]=useState(null)
      const [busy,setBusy]=useState(false)
      async function request(action){
        setBusy(true);setError('')
        try {
          const r=await fetch('/voice-card/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Voice-Card':'settings'},body:JSON.stringify({...cfg,providers:undefined,action})})
          const data=await r.json()
          if(!r.ok) throw Error(data.error||'无法读取配置')
          if(action!=='test') setCfg({...data,key:''})
          setError(action==='test'?'连接成功，尚未保存本次修改。':action==='save'?'模型配置已保存。':'')
        } catch(e){setError(/^[\u4e00-\u9fff]/.test(e.message)?e.message:'声鉴设置服务不可用，请重启 DSH 后重试。')}
        finally {setBusy(false)}
      }
      useEffect(()=>{if(cloud&&!cfg) request('load')},[cloud])
      const p=cfg?.providers.find(x=>x.id===cfg.provider)
      const change=patch=>{setCfg({...cfg,...patch});setError('')}
      const style={display:'block',width:'100%',padding:8,marginBottom:10,boxSizing:'border-box',borderRadius:6,border:'1px solid #8886',color:'inherit',background:'transparent'}
      return h('section', { style: { padding: 16, lineHeight: 1.7 } },
        h('h3', null, '声鉴卡 · 分析方式'),
        ...[[false,'本地分析','在浏览器中测量声音特征，不上传音频。'],
          [true,'模型听觉','最多将前 60 秒音频发送给已保存的供应商，可能产生费用。普通文本模型不支持听音。']]
          .map(([value,title,desc]) => h('label', { key:title, style:{ display:'block', marginBlock:16, cursor:'pointer' } },
            h('input', { type:'radio', name:modeKey, checked:cloud===value, onChange:()=>{
              try {
                localStorage.setItem(modeKey,value?'model':'local')
                setCloud(value); setError('')
              } catch { setError('无法保存，请允许浏览器使用本地存储。') }
            } }), ' ',title,h('div',{ style:{ opacity:.75, marginLeft:24, fontSize:13 } },desc))),
        cloud&&cfg&&h('fieldset',{disabled:busy,style:{border:0,padding:0,maxWidth:520}},
          h('label',null,'模型供应商',h('select',{style,value:cfg.provider,onChange:e=>{
            const provider=e.target.value
            change({provider,model:cfg.providers.find(x=>x.id===provider)?.models[0]||'',url:'',key:'',hasKey:false})
          }},...[...cfg.providers,{id:'custom',name:'自定义接口'}].map(x=>h('option',{key:x.id,value:x.id,style:{color:'CanvasText',background:'Canvas'}},x.name)))),
          h('label',null,'听觉模型',h('input',{style,list:'vc-models',value:cfg.model,placeholder:'选择或输入音频模型 ID',onChange:e=>change({model:e.target.value})})),
          h('datalist',{id:'vc-models'},...(p?.models||[]).map(m=>h('option',{key:m,value:m}))),
          h('label',null,'API 地址',h('input',{style,value:cfg.url,placeholder:p?.url||'HTTPS 基础地址或完整 WSS 地址',onChange:e=>change({url:e.target.value,key:'',hasKey:false})})),
          h('label',null,'API Key',h('input',{style,type:'password',autoComplete:'new-password',value:cfg.key,placeholder:cfg.hasKey?'已保存，留空保留':p&&!cfg.url?'留空继承供应商密钥':'自定义地址使用独立密钥',onChange:e=>change({key:e.target.value})})),
          cfg.hasKey&&h('button',{type:'button',onClick:()=>change({key:'',hasKey:false})},'清除独立密钥'),
          h('small',{style:{display:'block',marginBottom:10}},'独立密钥以明文保存到本机。测试会建立实时会话或发送 1 秒静音，可能计费。'),
          h('button',{type:'button',onClick:()=>request('test')},'测试连接'),
          h('button',{type:'button',style:{marginLeft:10},onClick:()=>request('save')},'保存模型配置')),
        h('div',{role:'status'},busy?'处理中…':error),
        h('small',null,'分析方式仅对当前浏览器生效，重新打开声鉴卡后切换。模型配置由本机服务共享。'))
    }
    async function modelAnalysis(buf, signal) {
      const ac = new OfflineAudioContext(1, Math.round(Math.min(MAX_SEC,buf.duration)*16000),16000)
      const source = ac.createBufferSource()
      source.buffer = buf
      source.connect(ac.destination)
      source.start()
      const samples = (await ac.startRendering()).getChannelData(0)
      const pcm = Int16Array.from(samples,x=>Math.round(Math.max(-1,Math.min(1,x))*32767))
      const response = await fetch('/voice-card/listen', { method:'POST', signal, body:pcm,
        headers:{ 'Content-Type':'application/octet-stream', 'X-Voice-Card':'listen' } })
      const data = await response.json().catch(()=>null)
      if (!response.ok || !data?.tone) throw new Error(data?.error || '模型听觉服务不可用，请重启 DSH 后重试')
      return data
    }
    function HearingCard({result}) {
      return h('div',{className:'vc-card',style:{lineHeight:1.7,overflowWrap:'anywhere'}},
        h('strong',null,result.tone),
        ...[['texture','音色'],['pace','节奏'],['mood','情绪'],['advice','建议']].map(([key,label])=>
          result[key] ? h('div',{key},label+'：'+result[key]) : null))
    }
    function Panel({ onClose }) {
      const [cloud] = useState(isCloud)
      const request = useRef(null)
      const [phase, setPhase] = useState('idle')
      const [result, setResult] = useState(null)
      const [err, setErr] = useState(null)

      const streamRef = useRef(null)
      const recRef = useRef(null)
      const acRef = useRef(null)
      const analyserRef = useRef(null)
      const chunksRef = useRef([])
      const timersRef = useRef([])
      // 每次开始录音/选文件/关闭面板都会让 epoch 自增；旧流程的异步回调（getUserMedia、
      // 解码、录音 onstop）发现 epoch 不一致就静默退出，避免卸载后回写或旧结果覆盖新结果。
      const epochRef = useRef(0)
      const mountedRef = useRef(true)
      const timerElRef = useRef(null)
      const orbElRef = useRef(null)
      const meterElRef = useRef(null)

      const clearTimers = () => {
        for (const id of timersRef.current) clearInterval(id)
        timersRef.current = []
      }

      const stopTracks = (stream) => {
        if (!stream) return
        for (const t of stream.getTracks()) {
          try {
            t.stop()
          } catch (e) {
            /* 忽略已经结束的轨道 */
          }
        }
      }

      const resetMeter = () => {
        if (orbElRef.current) orbElRef.current.style.setProperty('--p', '0.9')
        if (meterElRef.current) meterElRef.current.style.transform = 'scaleX(0.02)'
      }

      const resetVisual = () => {
        if (timerElRef.current) timerElRef.current.textContent = secToClock(0)
        resetMeter()
      }

      const releaseMic = () => {
        clearTimers()
        stopTracks(streamRef.current)
        streamRef.current = null
        analyserRef.current = null
      }

      const ensureAudioContext = () => {
        let ac = acRef.current
        if (!ac || ac.state === 'closed') {
          const AC = window.AudioContext || window.webkitAudioContext
          ac = new AC()
          acRef.current = ac
        }
        return ac
      }

      const disposeAudio = () => {
        const ac = acRef.current
        acRef.current = null
        if (ac && ac.state !== 'closed' && typeof ac.close === 'function') {
          try {
            const p = ac.close()
            if (p && typeof p.catch === 'function') p.catch(() => {})
          } catch (e) {
            /* 忽略 */
          }
        }
      }

      // 作废进行中的流程：停录音（onstop 会因 epoch 不匹配被忽略）、停麦克风、清定时器。
      const bumpSession = () => {
        request.current?.abort()
        const ep = ++epochRef.current
        clearTimers()
        const rec = recRef.current
        recRef.current = null
        if (rec && rec.state !== 'inactive') {
          try {
            rec.stop()
          } catch (e) {
            /* 忽略 */
          }
        }
        chunksRef.current = []
        releaseMic()
        resetVisual()
        return ep
      }

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          request.current?.abort()
          epochRef.current++
          const rec = recRef.current
          recRef.current = null
          try {
            if (rec && rec.state !== 'inactive') rec.stop()
          } catch (e) {
            /* 忽略 */
          }
          chunksRef.current = []
          releaseMic()
          disposeAudio()
        }
      }, [])

      const analyzeBlob = async (blob, ep) => {
        setPhase('analyzing')
        setErr(null)
        // 先让浏览器把“正在分析…”画出来，再进入解码与同步 DSP
        await new Promise((r) => setTimeout(r, 40))
        if (epochRef.current !== ep || !mountedRef.current) return

        let ab
        let buf
        try {
          const ac = ensureAudioContext()
          ab = await blob.arrayBuffer()
          if (epochRef.current !== ep || !mountedRef.current) return
          buf = await ac.decodeAudioData(ab.slice(0))
        } catch (e) {
          if (epochRef.current !== ep || !mountedRef.current) return
          setPhase('error')
          setErr(T.decodeFail)
          return
        }
        if (epochRef.current !== ep || !mountedRef.current) return

        if (buf.duration < MIN_SEC) {
          setPhase('error')
          setErr(T.tipTooShort)
          return
        }

        if (cloud) {
          if (!isCloud()) { setErr('分析方式已变更，请重新打开声鉴卡'); setPhase('error'); return }
          const controller = request.current = new AbortController()
          try {
            const data = await modelAnalysis(buf,controller.signal)
            if (epochRef.current !== ep || !mountedRef.current) return
            setResult(data); setPhase('done')
          } catch (e) {
            if (epochRef.current !== ep || !mountedRef.current) return
            setErr(e.message || T.analyzeFail); setPhase('error')
          }
          return
        }
        let res
        try {
          res = CORE.analyzeVoice(mixDown(buf), buf.sampleRate)
        } catch (e) {
          if (epochRef.current !== ep || !mountedRef.current) return
          setPhase('error')
          setErr(T.analyzeFail)
          return
        }
        if (epochRef.current !== ep || !mountedRef.current) return

        if (!res || !res.ok) {
          setPhase('error')
          setErr(reasonText(res && res.reason))
          return
        }
        setResult(res)
        setPhase('done')
      }

      const stopRecording = () => {
        clearTimers()
        const rec = recRef.current
        if (rec && rec.state !== 'inactive') {
          try {
            rec.stop()
          } catch (e) {
            /* 忽略 */
          }
        }
        resetMeter()
      }

      const startRecording = async () => {
        const ep = bumpSession()
        setErr(null)
        setResult(null)
        setPhase('starting')
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setPhase('error')
          setErr(T.noMic)
          return
        }
        let stream = null
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 1,
            },
            video: false,
          })
          // 等授权期间用户可能已经关闭面板、选了文件或又点了一次开始
          if (epochRef.current !== ep || !mountedRef.current) {
            stopTracks(stream)
            return
          }
          streamRef.current = stream

          const ac = ensureAudioContext()
          if (ac.state === 'suspended') await ac.resume()
          if (epochRef.current !== ep || !mountedRef.current) {
            if (streamRef.current === stream) streamRef.current = null
            stopTracks(stream)
            return
          }

          const src = ac.createMediaStreamSource(stream)
          const an = ac.createAnalyser()
          an.fftSize = 2048
          an.smoothingTimeConstant = 0.2
          src.connect(an)
          analyserRef.current = an

          const mime = pickMime()
          const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
          recRef.current = rec
          chunksRef.current = []
          rec.ondataavailable = (e) => {
            if (epochRef.current === ep && e.data && e.data.size > 0) chunksRef.current.push(e.data)
          }
          rec.onstop = () => {
            if (epochRef.current !== ep || !mountedRef.current) return
            const chunks = chunksRef.current
            chunksRef.current = []
            recRef.current = null
            releaseMic()
            const blob = new Blob(chunks, { type: (chunks[0] && chunks[0].type) || 'audio/webm' })
            if (blob.size < 800) {
              setPhase('error')
              setErr(T.tipTooShort)
              return
            }
            analyzeBlob(blob, ep)
          }
          rec.start(200)

          setPhase('recording')
          const t0 = Date.now()
          const timeId = setInterval(() => {
            if (epochRef.current !== ep) return
            const s = (Date.now() - t0) / 1000
            if (timerElRef.current) timerElRef.current.textContent = secToClock(s)
            if (s >= MAX_SEC) stopRecording()
          }, 100)
          const buf = new Float32Array(an.fftSize)
          const levelId = setInterval(() => {
            if (epochRef.current !== ep) return
            const cur = analyserRef.current
            if (!cur) return
            cur.getFloatTimeDomainData(buf)
            let sum = 0
            for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
            const rms = Math.sqrt(sum / buf.length)
            const level = Math.min(1, Math.pow(rms * 9, 0.7))
            // 直接改 DOM 而不是走 React state：电平 80ms 更新一次，不需要重渲染整张面板
            if (orbElRef.current) orbElRef.current.style.setProperty('--p', String(1 + level * 0.12))
            if (meterElRef.current) meterElRef.current.style.transform = `scaleX(${Math.max(0.02, level)})`
          }, 80)
          timersRef.current = [timeId, levelId]
        } catch (e) {
          if (stream) stopTracks(stream)
          if (epochRef.current !== ep || !mountedRef.current) return
          releaseMic()
          recRef.current = null
          resetMeter()
          setPhase('error')
          setErr(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? T.micDenied : T.noMic)
        }
      }

      const onPickFile = async (ev) => {
        const file = ev.target.files && ev.target.files[0]
        ev.target.value = ''
        if (!file) return
        const ep = bumpSession()
        setResult(null)
        setErr(null)
        try {
          const ac = ensureAudioContext()
          if (ac.state === 'suspended') await ac.resume()
        } catch (e) {
          /* 解码不要求 AudioContext 处于 running，恢复失败也不影响 decodeAudioData */
        }
        if (epochRef.current !== ep || !mountedRef.current) return
        analyzeBlob(file, ep)
      }

      const busy = phase === 'recording' || phase === 'starting'
      const recording = phase === 'recording'

      return h(
        'div',
        { className: 'vc-root', onClick: (e) => e.stopPropagation() },
        h(
          'div',
          { className: 'vc-head' },
          h(
            'div',
            null,
            h('div', { className: 'vc-title' }, T.title),
            h('div', { className: 'vc-sub' }, cloud ? '模型听觉 · 最多前 60 秒将发送至所选供应商' : T.subtitle),
          ),
          h('button', { className: 'vc-x', onClick: onClose, title: '关闭' }, '✕'),
        ),
        h(
          'div',
          { className: 'vc-body' },
          h(
            'div',
            { className: 'vc-center' },
            h(
              'div',
              {
                className: 'vc-orb' + (recording ? ' rec' : ''),
                ref: orbElRef,
                onClick: recording ? stopRecording : busy ? undefined : startRecording,
                style: { '--p': recording ? '1' : '0.9' },
              },
              h('div', { className: 'vc-ring' }),
              h('div', { className: 'vc-ico' }, recording ? '■' : '🎙'),
            ),
            h('div', { className: 'vc-timer', ref: timerElRef }, secToClock(0)),
            h('div', { className: 'vc-meter' }, h('i', { ref: meterElRef, style: { transform: 'scaleX(0.02)' } })),
            h(
              'div',
              { className: 'vc-tip' },
              phase === 'analyzing'
                ? T.analyzing
                : phase === 'starting'
                  ? T.starting
                  : recording
                    ? T.recording
                    : T.tip,
            ),
          ),

          err ? h('div', { className: 'vc-err' }, err) : null,

          result ? h(cloud ? HearingCard : ResultCard, { result }) : null,

          h(
            'div',
            { className: 'vc-foot' },
            recording
              ? h('button', { className: 'vc-btn danger', onClick: stopRecording }, T.stop)
              : h(
                  'button',
                  { className: 'vc-btn primary', onClick: startRecording, disabled: busy || phase === 'analyzing' },
                  result ? T.again : T.start,
                ),
            h(
              'label',
              { className: 'vc-btn', style: { flex: 'none' } },
              T.pick,
              h('input', {
                type: 'file',
                accept: 'audio/*',
                style: { display: 'none' },
                onChange: onPickFile,
              }),
            ),
          ),
        ),
      )
    }

    /* ------------------------------------------------------------ 触发器 */

    function VoiceCardTrigger() {
      const [open, setOpen] = useState(false)
      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            className: 'vc-trigger' + (open ? ' on' : ''),
            title: T.title,
            onClick: () => setOpen((v) => !v),
          },
          h(
            'svg',
            { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' },
            h('path', { d: 'M12 3v18M6 8v8M18 8v8M3 11v2M21 11v2' }),
          ),
        ),
        open ? ReactDOM.createPortal(h(Panel, { onClose: () => setOpen(false) }), document.body) : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const el = document.createElement('style')
          el.setAttribute('data-dsh-voice-card', '')
          el.textContent = CSS
          document.head.appendChild(el)
          return () => {
            if (el.parentNode) el.parentNode.removeChild(el)
          }
        })
        ctx.effect(() =>
          ctx.slots.inject('conversation.input.right', () =>
            ctx.slots.register(
              { name: 'conversation.input.right', id: 'voice-card', order: 40 },
              VoiceCardTrigger,
            ),
          ),
        )
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name:'settings.section', id:'voice-card', order:40, label:()=>T.title, inject:()=>({}) }, Settings)))
      },
    }
  },
})
