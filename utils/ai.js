/**
 * 食小卡 · AI 会话内核（单例）—— v2：自建 Agent 链路
 *
 * 替换说明（v1 → v2）：
 *   v1 走 wx.cloud.extend.AI.bot.sendMessage → CloudBase ACP Agent（SSE 真流式）；
 *   v2 走 wx.cloud.callFunction('ai', {action:'agent'}) → 自建 RAG + 数值层 + 规划器。
 *
 * 为什么放弃真流式：`wx.cloud.callFunction` 一发一收，拿不到流。
 * 折中做法是**前端假流式**——服务端一次返回全文，前端按帧切片逐步 setData。
 * 用户看到的是逐字出现，感知延迟从「等 10 秒」变成「0.8 秒后开始出字」。
 *
 * 对外 API 与 v1 完全一致（subscribe / ensureHello / send / state / reset / avail / QUICKS），
 * 这样 components/ai-chat 与全屏页一行都不用改。
 *
 * 视图侧用法：
 *   var ai = require('../../utils/ai.js')
 *   this.off = ai.subscribe(function (e) { ... })
 *   ai.send('150g 鸡胸肉加 200g 米饭多少热量')
 */

var C = require('./cloud.js')

/* ---------------- 常量 ---------------- */

// 服务端会话 id（哈希后的 OPENID）落本地，跨小程序重启仍然续上同一段记忆
var SID_KEY = 'sm_ai_sid'
// 降级上下文：服务端 ai_session 集合没建时，靠这里带回最近几轮
var MAX_HIST = 6
// 假流式节流：70ms 一帧，短答复约 0.8s、长答复约 2s 出完
var FRAME_MS = 70
var FRAMES = 24

var QUICKS = [
  '150g 鸡胸肉加 200g 米饭多少热量',
  '蛋白质一天吃多少合适',
  '减脂期午餐怎么搭配',
  '晚上吃碳水会胖吗'
]

var HELLO = '你好，我是食小卡。可以问我食物热量、三餐怎么搭配，也可以直接说「给我排一份减脂食谱」，我会先问你几个数。'

/* ---------------- 内部状态（模块级，天然跨视图共享） ---------------- */

var msgs = []
var busy = false
var sid = ''
var seq = 0
var subs = []
var frameTimer = null
var lastMeta = null

/* ---------------- 订阅分发 ---------------- */

function emit(e) {
  e.msgs = msgs
  e.busy = busy
  for (var i = 0; i < subs.length; i++) {
    try {
      subs[i](e)
    } catch (err) {
      console.error('[ai] 订阅回调异常', err)
    }
  }
}

function subscribe(fn) {
  if (typeof fn !== 'function') return function () {}
  subs.push(fn)
  return function () {
    var i = subs.indexOf(fn)
    if (i >= 0) subs.splice(i, 1)
  }
}

/* ---------------- 消息操作 ---------------- */

function push(msg) {
  seq++
  msg.id = seq
  msgs = msgs.concat([msg])
  emit({ type: 'append', msg: msg, index: msgs.length - 1 })
  return msg
}

// 只下发最后一条的字段 diff（路径赋值），逐帧刷新时不做整表重传
function patchLast(patch) {
  if (!msgs.length) return
  var i = msgs.length - 1
  for (var k in patch) {
    if (!patch.hasOwnProperty(k)) continue
    msgs[i][k] = patch[k]
  }
  emit({ type: 'patch', index: i, patch: patch })
}

function stopFrame() {
  if (frameTimer) {
    clearInterval(frameTimer)
    frameTimer = null
  }
}

function reset() {
  stopFrame()
  msgs = []
  busy = false
  sid = ''
  seq = 0
  lastMeta = null
  try { wx.removeStorageSync(SID_KEY) } catch (e) {}
  emit({ type: 'reset' })
  push({ role: 'assistant', text: HELLO })
}

function ensureHello() {
  if (msgs.length) return
  push({ role: 'assistant', text: HELLO })
}

/* ---------------- 可用性判定 ---------------- */

/**
 * 入口做死链兜底用。
 * 与 v1 的区别：不再检查基础库有没有 AI 扩展，只检查云开发可用（callFunction 是基础能力）。
 * @returns {{ok:boolean, why:string}}
 */
function avail() {
  if (!C.configured || !C.configured()) {
    return { ok: false, why: '当前是纯本地模式，AI 助手需要云端环境才能用。' }
  }
  if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') {
    return { ok: false, why: '云开发能力没加载起来，请确认基础库版本与云环境配置后重进小程序。' }
  }
  return { ok: true, why: '' }
}

/* ---------------- 会话与上下文 ---------------- */

function loadSid() {
  if (sid) return sid
  try { sid = wx.getStorageSync(SID_KEY) || '' } catch (e) { sid = '' }
  return sid
}

/**
 * 从本地消息表拼出收到的历史：只取**成对**的「用户问 + 助手答」，且丢掉空答复。
 * 这份 history 有两个用途：① 服务端会话集合不可用时的降级上下文；② 服务端 pending 追问的接续线索。
 * @returns {Array<{q:string, a:string}>}
 */
function historyOf() {
  var out = []
  var lastQ = ''
  for (var i = 0; i < msgs.length; i++) {
    var m = msgs[i]
    if (m.role === 'user') {
      lastQ = (m.text || '').trim()
    } else if (lastQ && (m.text || '').trim()) {
      out.push({ q: lastQ, a: (m.text || '').trim() })
      lastQ = ''
    }
  }
  return out.slice(-MAX_HIST)
}

/* ---------------- 发送 ---------------- */

function fail(msg) {
  busy = false
  stopFrame()
  patchLast({ text: msg, typing: false })
}

/**
 * 假流式：把整段答复切成若干帧，逐帧 patchLast。
 * 不能直接一次性 setData 长文——那会让「正在输入」的三点在结束瞬间跳成一大段，观感很差。
 * @param {string} text
 */
function typeIn(text) {
  var t = String(text || '')
  if (!t) return fail('助手这次没说出话，换个问法再试。')
  var step = Math.max(1, Math.ceil(t.length / FRAMES))
  var i = step
  patchLast({ text: t.slice(0, i), typing: i < t.length })
  stopFrame()
  frameTimer = setInterval(function () {
    i += step
    if (i >= t.length) {
      stopFrame()
      busy = false
      patchLast({ text: t, typing: false })
      return
    }
    patchLast({ text: t.slice(0, i), typing: true })
  }, FRAME_MS)
}

/**
 * 把服务端返回体映射成用户能看的话。
 * 原则：服务端已经给了 text 就用它的（拒答话术、配额话术都在服务端统一维护），
 * 前端只兜「连不上 / 参数错」这类拿不到 text 的情况。
 * @param {object} r
 * @returns {string}
 */
function textOf(r) {
  if (!r || typeof r !== 'object') return '助手没返回内容，再试一次。'
  if (r.text && typeof r.text === 'string') return r.text
  if (r.code === 'TIMEOUT') return '网络有点慢，再试一次。'
  if (r.code === 'QUOTA') return '今天问得有点多了，明天再来吧。'
  if (r.code === 'BAD_REQUEST') return '这条请求没被接受，换个说法再试。'
  if (r.message && typeof r.message === 'string') return r.message
  return '助手这边出了点问题，稍后再试。'
}

function run(q) {
  var env = avail()
  if (!env.ok) return fail(env.why)

  if (!C.ready || !C.ready()) {
    try { C.initCloud() } catch (e) {}
  }

  var payload = {
    action: 'agent',
    q: q,
    sessionId: loadSid(),
    history: historyOf()
  }

  return C.callFunction('ai', payload).then(function (res) {
    // cloud.js 的 callFunction 已经解包到 result 层，这里拿到的是云函数的返回体本身
    var r = res || null
    if (!r) return fail('助手没返回内容，再试一次。')

    // 会话 id 由服务端下发（哈希后的 OPENID），前端只存不用它做身份
    if (r.sessionId) {
      sid = r.sessionId
      try { wx.setStorageSync(SID_KEY, sid) } catch (e) {}
    }
    lastMeta = {
      route: r.route || '',
      model: r.model || '',
      ms: r.ms || 0,
      citations: r.citations || [],
      steps: r.steps || []
    }
    // 引用挂在消息上，暂不在 UI 渲染；后续要做「展开依据」时直接读 msg.citations
    patchLast({ citations: r.citations || [] })

    return typeIn(textOf(r))
  }).catch(function (err) {
    console.error('[ai] 调用失败', err)
    var m = (err && err.errMsg) || (err && err.message) || ''
    if (m.indexOf("isn't enabled") >= 0 || m.indexOf('not enabled') >= 0) {
      fail('云环境没初始化成功，重进小程序再试。')
    } else if (m.indexOf('timeout') >= 0 || m.indexOf('time out') >= 0) {
      fail('网络有点慢，再试一次。')
    } else {
      fail('连不上助手，检查网络后重试。')
    }
  })
}

/**
 * 发送一条用户消息
 * @param {string} text
 * @returns {Promise<void>}
 */
function send(text) {
  var q = (text || '').trim()
  if (busy || !q) return Promise.resolve()

  ensureHello()
  busy = true
  push({ role: 'user', text: q })
  push({ role: 'assistant', text: '', typing: true })
  emit({ type: 'busy' })

  return Promise.resolve(run(q))
}

function state() {
  return { msgs: msgs, busy: busy, sid: sid, meta: lastMeta }
}

module.exports = {
  QUICKS: QUICKS,
  subscribe: subscribe,
  ensureHello: ensureHello,
  send: send,
  state: state,
  reset: reset,
  avail: avail
}
