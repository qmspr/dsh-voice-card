/* 声鉴卡 · 客户端 UI 模板（dev/build.mjs 会把 DSP 核心注入占位处后生成 client.js） */
window.__ModuleLoader__.load({
  id: 'dsh-voice-card',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { useEffect, useRef, useState } = React
    const h = React.createElement

    /*__VOICE_CORE__*/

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
