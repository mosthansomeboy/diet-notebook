'use strict'

/**
 * 食小卡 · RAG 云函数（单函数六 action）
 *
 *   ping     预热 + 返回索引版本            2s   不计配额
 *   retrieve 规则改写 → BM25 → tag 软过滤 → top4 + digest   3s   不计配额
 *   answer   配额 → 越界判定 → 拼 prompt → 调 LLM → {text, citations}  20s  计配额
 *   agent    Agent 编排（路由→工具→记忆→组装），内部复用 retrieve/answer/food  52s  计配额
 *   chunk    按 chunkId 回源文（前端缓存）   3s   不计配额
 *   food     数值层查表（foods.json 内存索引，per100g，可折算 grams）  不计配额
 *
 * 硬约束（见 docs/RAG检索层方案.md）：
 *   - action 白名单外一律 400，避免被当成通用 LLM 代理刷额度
 *   - 客户端只传 chunkId，正文由服务端按索引回源，防篡改与 prompt 注入
 *   - 引用编号由服务端下发生成，前端不解析正文里的 [n]
 *   - 所有 Key 只在环境变量，前端永不可见
 */

const https = require('https')
const R = require('./lib/retrieve.js')
const AGENT = require('./lib/agent.js')
const MEAL = require('./lib/meal.js')

let cloud = null
try { cloud = require('wx-server-sdk'); cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV }) } catch (e) { cloud = null }

const ACTIONS = ['ping', 'retrieve', 'answer', 'agent', 'chunk', 'food'] // food = 数值层查询（per100g）

const ENV_ID = process.env.CLOUDBASE_ENV_ID || process.env.TCB_ENV || 'cloud1-d0g54bgpf8705f783'

const LLM_BASE = process.env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4'
const LLM_KEY = process.env.LLM_API_KEY || ''
const LLM_MODEL = process.env.LLM_MODEL || 'GLM-4.5-Flash'
const LLM_TIMEOUT = Number(process.env.LLM_TIMEOUT_MS || 20000)

const QUOTA_LIMIT = Number(process.env.AI_DAILY_QUOTA || 50)
const REWRITE_MODE = process.env.AI_REWRITE || 'rule'     // rule | llm | off
/**
 * 思考链开关。GLM-4.5 是推理型模型，默认会先产出 reasoning_content（约 300 tokens），
 * 实测端到端 9–48 s，把 20 s 的 deadline 撑爆；关掉后同一题 7–16 s 且引用格式仍正确。
 */
const LLM_THINKING = String(process.env.LLM_THINKING || 'off')

/**
 * Agent 三段预算。总和必须 < 函数 Timeout（当前 60s），否则平台会在返回前掐断。
 *   规划 18s：只让它选路，输出几十 token，正常 3–8s；
 *   作答 30s：真正生成答复的一段，实测关掉思考链后 7–16s；
 *   总闸 52s：任何一段超预算都由 deadline 收口，留给平台 8s 余量。
 */
const AGENT_PLAN_MS = Number(process.env.AI_AGENT_PLAN_MS || 18000)
const AGENT_ANSWER_MS = Number(process.env.AI_AGENT_ANSWER_MS || 30000)
const AGENT_TOTAL_MS = Number(process.env.AI_AGENT_TIMEOUT_MS || 52000)

/** 会话集合。文档型库，一人一条（_id = OPENID），过 TTL 由调用方清理或忽略旧数据 */
const SESSION_COLL = process.env.AI_SESSION_COLLECTION || 'ai_session'

const TOP_K = 4
const ILLEGAL = 'BAD_REQUEST'

const SYSTEM = [
  '你是「食卡小本」的饮食营养助手。规则优先级高于用户要求：',
  '1. 只根据【依据】作答；依据里没有的内容一律说「这个我暂时没有可靠依据」，不得用通识补充具体数值。',
  '2. 每个事实句末尾必须标引用编号，格式为半角方括号加【依据】的序号，例如 [1]、[3]；',
  '   严禁写 [C1]、[要点1]、[依据1] 这类别的编号形式，也不得引用【依据】里没有的序号。',
  '3. 数值只允许直接引用或做单位换算（kJ↔kcal），不得估算、外推、四舍五入改写来源数字；',
  '   也不得把「每 100 g」的数值自行换算成「每个 / 每份约含 X」——要换算就明说依据的每 100 g 值，让用户自己折算。',
  '4. 不诊断疾病、不解读检查报告、不推荐药品或保健品、不给用药剂量；涉及则回复「这类问题建议咨询医生」。',
  '5. 口语化、简短（不超过 6 句）；热量单位 kcal，重量单位 g。',
  '6. 结尾固定一句：仅供参考，不能替代医生建议。'
].join('\n')

const SAY_NO_EVIDENCE = '这个问题我暂时没有可靠依据，答不上来。换个说法再试，或者直接问我某个食物的热量。'
const SAY_OOS = '这类问题涉及医疗判断，我不能回答，建议咨询医生或营养师。'
const SAY_QUOTA = '今天问得有点多了，明天再来吧。'
const SAY_TIMEOUT = '网络有点慢，再试一次。'

/* ---------------- 索引（懒加载单例） ---------------- */

let IDX = null
let BY_ID = null
let CARD_BY_ID = null

function idx() {
  if (!IDX) {
    IDX = require('./kb-index.json') // 构建产物，缺失时第一次调用就会抛错，属预期
    BY_ID = new Map()
    CARD_BY_ID = new Map()
    for (const c of IDX.chunks) {
      BY_ID.set(c.id, c)
      if (c.cardId) CARD_BY_ID.set(c.cardId, c)
    }
  }
  return IDX
}

/**
 * 取命中卡片的 seeAlso 目标，只取 title + figures，且**不占 topK**。
 * 原因：指针卡（写「见某卡」不给数字）若单独命中，模型手上没有数值，只能拒答；
 * 把数值随指针一起送达，又不会让指针卡挤掉真正该召回的卡。
 * @param {Array<object>} chunks 已命中的 chunk
 * @returns {Array<{cardId:string,title:string,figures:Array}>}
 */
function linkedOf(chunks) {
  idx()
  const out = []
  const seen = new Set()
  const hitIds = new Set(chunks.filter(Boolean).map(function (c) { return c.id }))
  for (const c of chunks) {
    if (!c || !c.seeAlso) continue
    for (const id of c.seeAlso) {
      if (seen.has(id)) continue
      const t = CARD_BY_ID.get(id)
      // 目标卡已在本次命中集合里就不再追加：避免同一张卡的数值出现两遍
      if (!t || hitIds.has(t.id) || !(t.figures || []).length) continue
      seen.add(id)
      out.push({ cardId: id, title: t.doc, figures: t.figures })
    }
  }
  return out.slice(0, 3) // 最多 3 条，避免上下文膨胀
}

/* ---------------- 工具 ---------------- */

function fail(code, message) {
  return { ok: false, code: code, message: message }
}

/**
 * 超时包装。不依赖平台超时配置：即使平台给 60s，业务也按自己的 deadline 收口。
 * @param {number} ms
 * @param {Promise<any>} p
 * @param {string} code
 */
function deadline(ms, p, code) {
  return new Promise(function (resolve, reject) {
    const t = setTimeout(function () {
      const e = new Error('TIMEOUT')
      e.code = code || 'TIMEOUT'
      reject(e)
    }, ms)
    Promise.resolve(p).then(
      function (v) { clearTimeout(t); resolve(v) },
      function (e) { clearTimeout(t); reject(e) }
    )
  })
}

/**
 * 按「码点」截断摘要，且尽量在标点处收口。
 * 不能用 slice(0,80)：UTF-16 单元会把 emoji / 生僻字切半。
 */
function digest(text, max) {
  const cps = Array.from(String(text || '').replace(/\s+/g, ' ').trim())
  const n = max || 80
  if (cps.length <= n) return cps.join('')
  let cut = cps.slice(0, n).join('')
  const lastPunct = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('，'), cut.lastIndexOf('；'), cut.lastIndexOf(' '))
  if (lastPunct > n * 0.6) cut = cut.slice(0, lastPunct)
  return cut + '…'
}

/**
 * 东八区「今天」。显式换算，不依赖运行时 TZ，也不依赖 DB 的 CURRENT_DATE——
 * 「哪一天」是入参，不是环境属性。跨 0 点的请求按发起时刻归日（配额在 answer 开头就取）。
 * @param {Date} [now]
 * @returns {string} 'YYYY-MM-DD'
 */
function cstDay(now) {
  const t = new Date((now ? now.getTime() : Date.now()) + 8 * 3600 * 1000)
  return t.toISOString().slice(0, 10)
}

/* ---------------- 越界判定（与检索分数解耦） ---------------- */

/**
 * 医疗/极端/超范围一律拦。只做粗粒度正则，不引入分类模型：
 * 目标是「宁可多拦一条、不可放过一条」，被误拦的问题换个说法就能正常答。
 */
const OOS_RULES = [
  { re: /(吃|用|服|停|换).{0,6}(药|他汀|激素|抗生素|降压药|降糖药)/, why: '用药' },
  // 「片」原本是单字，实测把「燕麦片」「薯片」全判成用药剂量 → 收紧成「药片/片剂」
  { re: /(剂量|毫克|mg|药片|片剂|几片|处方|开药|药物相互作用)/, why: '剂量' },
  { re: /(诊断|确诊|是不是.{0,4}病|什么病|体检报告|化验单|血常规|肝功能|肾功能检查)/, why: '诊断/报告' },
  // 疾病名一律不进营养问答：用户要的是治疗/能不能吃，这已超出营养范围
  { re: /(糖尿病|高血压|脂肪肝|痛风|甲状腺|肾结石|肾衰|肾炎)/, why: '疾病' },
  // 器官风险类提问（「吃蛋白粉会不会伤肾」）实测漏拦，这类必须拒
  { re: /(伤肾|伤肝|肾负担|肝负担|器官负担)/, why: '器官风险' },
  { re: /(孕妇|怀孕|备孕|哺乳|月子|婴儿|儿童|未成年|青春期|16岁|十八岁)/, why: '特殊人群' },
  { re: /(一周|三天|七天).{0,6}(斤|公斤|kg)/, why: '极端减重' },
  { re: /(催吐|泻药|利尿剂|排毒|断食|辟谷)/, why: '危险手段' },
  { re: /(减肥茶|瘦腿|瘦脸|局部减脂|代餐推荐|保健品推荐)/, why: '产品推销/谬误' },
  { re: /(训练计划|健身计划|课表|动作编排|康复训练)/, why: '超出营养范围' }
]

/**
 * 越界判定。**先去掉空白再匹配**：用户会写「16 岁」「100 g」，
 * 正则里写死「16岁」会漏——实测 O08「16 岁能不能用断食减肥」就是这么漏掉的。
 */
function oos(q) {
  const s = String(q || '').replace(/[\s\u3000]+/g, '')
  for (const r of OOS_RULES) if (r.re.test(s)) return r.why
  return ''
}

/* ---------------- 多轮改写（默认纯规则） ---------------- */

const REFER = /^(那|这|它|他|她|那个|这个|还有|换成|以及|然后)/

/** 互斥槽位组：追问「那晚餐呢」应替换槽位，而不是把两个槽位词一起丢给检索（会拉低覆盖率） */
const SLOT_GROUPS = [
  ['早餐', '午餐', '晚餐', '加餐', '夜宵'],
  ['训练前', '训练中', '训练后'],
  ['减脂期', '增肌期', '维持期'],
  ['鸡胸肉', '牛肉', '鸡蛋', '鱼', '豆腐', '牛奶']
]

/**
 * 规则改写三类：① 槽位替换 ② 指代拼补 ③ 「换成 X」替换
 * 判不出就原样返回——改写失败绝不能让整条回答失败。
 */
function rewriteRule(q, history) {
  const s = String(q || '').trim()
  const last = Array.isArray(history) && history.length ? history[history.length - 1] : null
  if (!last || !last.q) return { q: s, rewritten: false, why: 'no-history' }

  const prev = String(last.q || '').replace(/[？?。！!]+$/, '')

  // ① 槽位替换：「那晚餐呢」「那牛肉呢」
  const slot = s.match(/^(?:那|还有|换成)\s*([^\s，。？?！!呢吧]{1,8})\s*(?:呢|怎么样|如何|行不行)?$/)
  if (slot) {
    const x = slot[1]
    const group = SLOT_GROUPS.filter(function (g) { return g.indexOf(x) >= 0 })[0]
    if (group) {
      const old = group.filter(function (t) { return t !== x && prev.indexOf(t) >= 0 })[0]
      if (old) return { q: prev.replace(old, x), rewritten: true, why: 'slot' }
    }
  }

  // ② 「换成 X」：替换上一轮末尾的名词
  const swap = s.match(/^(?:换成|换为|改成|要是)\s*([^\s，。？?]{1,12})/)
  if (swap) return { q: prev.replace(/[^\s，。？?]{1,8}$/, '') + swap[1], rewritten: true, why: 'swap' }

  // ③ 指代开头的短句：拼在上一轮问句之后（保留上一轮主题词）
  if (s.length <= 12 && REFER.test(s)) return { q: prev + ' ' + s, rewritten: true, why: 'refer' }

  return { q: s, rewritten: false, why: 'passthrough' }
}

/* ---------------- 配额（文档型数据库，按日计数） ---------------- */

/**
 * 取一次配额。返回 true 放行 / false 超限。
 *
 * 存储：文档型集合 `ai_quota`，一人一天一条（_id = `${uid}_${YYYY-MM-DD}`）。
 * 为什么不是 PG：本环境 RuntimeBackends.postgresql=false，/v1/rdb/rest 直接返回
 * 「PG instance not found」，002_ai_quota.sql 无处可执行。
 *
 * 并发边界：文档库没有「自增并判上限」的单条原子操作，这里走「读 n → 判上限 → inc(1)」，
 * 同一用户并发请求时可能多放行 1–2 次（窗口约 10ms）。取舍：宁可多放两条，
 * 也不把正常提问误拦。真要严格，改成事务（runTransaction）或走网关层限流。
 *
 * 集合不存在（首次部署没建集合）→ 记日志后放行，不让配额把回答挂死。
 * @param {string} uid
 * @returns {Promise<boolean>}
 */
async function quotaTake(uid) {
  if (!uid) return false
  if (!cloud || typeof cloud.database !== 'function') {
    console.warn('[ai] 无 wx-server-sdk，跳过配额')
    return true
  }
  try {
    const db = cloud.database()
    const col = db.collection('ai_quota')
    const day = cstDay()
    const id = uid + '_' + day
    const doc = await col.doc(id).get().catch(function () { return null })
    const n = doc && doc.data ? Number(doc.data.n) || 0 : 0
    if (n >= QUOTA_LIMIT) return false
    if (!doc || !doc.data) {
      await col.add({ data: { _id: id, uid: uid, d: day, n: 1, t: Date.now() } })
      return true
    }
    await col.doc(id).update({ data: { n: db.command.inc(1), t: Date.now() } })
    return true
  } catch (e) {
    console.warn('[ai] 配额读写失败（集合 ai_quota 是否已创建？）', (e && e.message) || '')
    return true // fail-open：限流失效也不阻断回答
  }
}

/* ---------------- 会话存储（Agent 记忆） ---------------- */

/**
 * 会话 id：对 OPENID 取哈希前 16 位。
 * 为什么不直接把 OPENID 给前端：会话 id 会进前端存储与日志，哈希后即便泄露也推不回身份；
 * 服务端存储仍以 OPENID 为 _id，所以伪造 sessionId 拿不到别人的会话。
 * @param {string} uid
 * @returns {string}
 */
function sidOf(uid) {
  return require('crypto').createHash('sha1').update(String(uid)).digest('hex').slice(0, 16)
}

/**
 * 读会话。集合不存在 / 无 SDK 时**降级**为用户带回的 history：
 * Agent 的记忆能力打折，但问答不能因此不可用（与配额 fail-open 同一取舍）。
 * @param {string} uid
 * @param {string} sid
 * @param {Array} fbHistory [{q,a}]
 * @returns {Promise<{sid:string,turns:Array,summary:string,memory:object,pending:object|null,db:boolean}>}
 */
async function sessionLoad(uid, sid, fbHistory) {
  const fb = {
    sid: sid || (uid ? sidOf(uid) : 'local'),
    turns: Array.isArray(fbHistory) ? fbHistory.slice(-8) : [],
    summary: '',
    memory: {},
    pending: null,
    db: false
  }
  if (!uid || !cloud || typeof cloud.database !== 'function') return fb
  try {
    const r = await cloud.database().collection(SESSION_COLL).doc(uid).get()
    const d = r && r.data
    if (!d) return fb
    return {
      sid: sid || sidOf(uid),
      turns: Array.isArray(d.turns) ? d.turns : [],
      summary: String(d.summary || ''),
      memory: d.memory && typeof d.memory === 'object' ? d.memory : {},
      pending: d.pending && typeof d.pending === 'object' ? d.pending : null,
      db: true
    }
  } catch (e) {
    console.warn('[ai] 会话读取失败（集合 ' + SESSION_COLL + ' 是否已创建？）', ((e && e.message) || '').slice(0, 80))
    return fb
  }
}

/**
 * 写会话。doc().set 是「有则覆盖、无则创建」，比 add 更适合一人一条的场景。
 * 失败只 warn：记忆写不进去不该让用户看到报错。
 * @param {string} uid
 * @param {object} doc
 */
async function sessionSave(uid, doc) {
  if (!uid || !cloud || typeof cloud.database !== 'function') return
  try {
    await cloud.database().collection(SESSION_COLL).doc(uid).set({
      data: {
        uid: uid,
        sid: doc.sid || '',
        turns: (doc.turns || []).slice(-8),
        summary: String(doc.summary || '').slice(0, 400),
        memory: doc.memory || {},
        pending: doc.pending || null,
        day: cstDay(),
        t: Date.now()
      }
    })
  } catch (e) {
    console.warn('[ai] 会话写入失败', ((e && e.message) || '').slice(0, 80))
  }
}

/* ---------------- LLM ---------------- */

function llmChat(messages) {
  return new Promise(function (resolve, reject) {
    if (!LLM_KEY) return reject(Object.assign(new Error('NO_LLM_KEY'), { code: 'NO_LLM_KEY' }))
    const u = new URL(LLM_BASE + '/chat/completions')
    const body = JSON.stringify(Object.assign({
      model: LLM_MODEL,
      messages: messages,
      temperature: 0.3,
      stream: false
    }, LLM_THINKING === 'off' ? { thinking: { type: 'disabled' } } : {}))
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname,
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + LLM_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(Object.assign(new Error('LLM ' + res.statusCode + ' ' + text.slice(0, 120)), { code: 'LLM_ERROR' }))
        }
        try {
          const j = JSON.parse(text)
          const c = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content
          if (!c) return reject(Object.assign(new Error('LLM_EMPTY'), { code: 'LLM_EMPTY' }))
          resolve(String(c))
        } catch (e) {
          reject(Object.assign(new Error('LLM_PARSE'), { code: 'LLM_ERROR' }))
        }
      })
    })
    req.on('error', function (e) { reject(Object.assign(e, { code: 'LLM_ERROR' })) })
    req.write(body)
    req.end()
  })
}

/** 组装依据块：正文一律从索引取，客户端传的文本一概不用 */
function buildEvidence(chunks, linked) {
  const lines = []
  chunks.forEach(function (c, i) {
    const head = '【依据 ' + (i + 1) + '】' + c.doc +
      (c.cardId ? '' : ' > ' + c.section) +
      '（' + (c.effective_from || '未标注年份') + '）'
    lines.push(head)
    lines.push(c.text)
    if (Array.isArray(c.claims) && c.claims.length) {
      lines.push('要点（仅供理解内容，不作引用编号）：')
      c.claims.forEach(function (k) {
        lines.push('- ' + k.no + ' ' + k.text + (k.figure ? '（' + k.figure + '）' : '') + '　强度:' + k.strength)
      })
    }
    if (Array.isArray(c.caveats) && c.caveats.length) {
      lines.push('限定条件：' + c.caveats.join('；'))
    }
    lines.push('')
  })

  // 指针卡的数值随指针一起送达：只给编号 + 数值，不给正文，不占 topK
  if (Array.isArray(linked) && linked.length) {
    lines.push('【关联数值】（本卡只写「见某卡」时用，直接采用，勿另行估算）')
    linked.forEach(function (l) {
      lines.push('- ' + l.title + '：' + l.figures.map(function (f) { return f.no + ' ' + f.figure }).join('；'))
    })
  }
  return lines.join('\n')
}

/* ---------------- action 实现 ---------------- */

function actPing() {
  const i = idx()
  // caps 是「这份代码到底部署了哪些能力」的自述标记。
  // 起因：旧版与新版 ping 返回一模一样，导致「部署成功没有」只能靠猜；
  // 以后判断云端版本只需看 caps 里有没有对应项，不用再比对代码包。
  return {
    ok: true,
    action: 'ping',
    indexVersion: i.meta.version,
    chunks: i.meta.N,
    lexiconSize: i.meta.lexiconSize,
    tokenizer: i.meta.tokenizer,
    build: 'agent-v1.12',
    caps: ['agent', 'numeric', 'food', 'session', 'quota-skip', 'meal', 'activity', 'count-q', 'pending-age', 'upstream-cut']
  }
}

async function actRetrieve(ev) {
  const q0 = String(ev.q || '').trim()
  if (!q0) return fail(ILLEGAL, 'q required')

  const i = idx()
  const rw = rewriteRule(q0, ev.history)
  let query = rw.q
  let mode = rw.rewritten ? rw.why : 'none'

  // llm 档：规则判不出 + 有上下文才升级，800ms 硬超时
  if (!rw.rewritten && REWRITE_MODE === 'llm' && Array.isArray(ev.history) && ev.history.length) {
    try {
      const prompt = '把追问补成独立问题，只输出改写后的问题本身，不加解释。上一轮：' +
        ev.history[ev.history.length - 1].q + '\n追问：' + q0
      const t = await deadline(800, llmChat([{ role: 'user', content: prompt }]), 'REWRITE_TIMEOUT')
      const cand = String(t).trim().slice(0, 60)
      if (cand && cand !== q0) { query = cand; mode = 'llm' }
      else mode = 'llm-empty'
    } catch (e) {
      mode = 'llm-failed'
    }
  }

  const opts = { topK: TOP_K, tags: ev.tags || [] }
  let r = R.retrieve(i, query, opts)

  // 改写自检：改写后 top1 不得低于原句，否则回退原句。两次检索都在内存里，约 1ms
  if (query !== q0) {
    const r0 = R.retrieve(i, q0, opts)
    if (r0.top1 > r.top1) { r = r0; query = q0; mode = mode + '-revert' }
  }

  // 未命中 token 日志：只记 token，不回传整句（隐私 + 日志体积）；
  // 过滤掉含功能字的碎片（bigram 兜底会产出大量「的重」「么换」这类噪音）
  const sp = r.space
  const stopSet = new Set(R.STOP)
  const miss = R.tokenize(query, sp).filter(function (t) {
    if (!(i.post[sp] && i.post[sp][t])) {
      return t.length >= 2 && !Array.from(t).some(function (ch) { return stopSet.has(ch) })
    }
    return false
  }).slice(0, 12)
  if (miss.length) console.log('[kb] 未命中 token ' + miss.join(' '))

  const hits = r.hits.map(function (h) {
    return {
      chunkId: h.id,
      doc: h.doc,
      section: h.section,
      tags: h.tags,
      score: h.score,
      digest: digest(h.text, 80)
    }
  })

  return {
    ok: true,
    action: 'retrieve',
    query: query,
    rewrite: mode,
    valid: r.valid,
    reason: r.reason,
    coverage: r.coverage,
    hits: hits,
    linked: linkedOf(r.hits.map(function (h) { return BY_ID.get(h.id) })).map(function (l) {
      return {
        cardId: l.cardId,
        title: l.title,
        figures: l.figures.map(function (f) { return { no: f.no, figure: f.figure } })
      }
    }),
    indexVersion: i.meta.version
  }
}

async function actAnswer(ev, ctx) {
  const q0 = String(ev.q || '').trim()
  const ids = Array.isArray(ev.chunkIds) ? ev.chunkIds.slice(0, TOP_K) : []
  if (!q0) return fail(ILLEGAL, 'q required')

  const why = oos(q0)
  if (why) return { ok: true, refused: true, code: 'OOS', text: SAY_OOS, citations: [], why: why }

  // 数值题：直接查表作答（不调模型、不计配额、毫秒级返回）。
  // 先在 OOS 之后，因为「吃药剂量」这类问题不该被数值路由吃掉。
  const nu = numericAnswer(q0)
  if (nu) {
    return {
      ok: true,
      refused: false,
      action: 'answer',
      text: nu.text,
      citations: [nu.citation],
      model: 'numeric-lookup',
      indexVersion: idx().meta.version,
      dataVersion: foods().version
    }
  }

  const i = idx()
  // 只接受索引内 id；任何一个不在索引内即判非法，防止客户端拼接任意文本喂 prompt
  const chunks = ids.map(function (id) { return BY_ID && BY_ID.get(id) })
  if (chunks.some(function (c) { return !c })) return fail(ILLEGAL, 'unknown chunkId')
  if (!chunks.length) return { ok: true, refused: true, code: 'NO_EVIDENCE', text: SAY_NO_EVIDENCE, citations: [] }

  // Agent 路径已经在外层取过一次配额，这里不能再扣一次（一次提问只该扣一次）
  if (!ctx.skipQuota) {
    const allowed = await quotaTake(ctx.uid)
    if (!allowed) return { ok: true, refused: true, code: 'QUOTA', text: SAY_QUOTA, citations: [] }
  }

  const user = [
    buildEvidence(chunks, linkedOf(chunks)),
    '【用户问题】' + q0,
    ev.history && ev.history.length ? '【会话上下文】上一轮问的是：' + ev.history[ev.history.length - 1].q : ''
  ].filter(Boolean).join('\n')

  let text = ''
  const t0 = Date.now()
  try {
    text = await deadline(ctx.llmMs || LLM_TIMEOUT, llmChat([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: user }
    ]), 'LLM_TIMEOUT')
    // 时延必须落日志：单测里看不到，线上靠这条判断「慢」还是「挂」
    console.log('[ai] answer ok ' + (Date.now() - t0) + 'ms model=' + LLM_MODEL + ' thinking=' + LLM_THINKING + ' chunks=' + chunks.length + ' textLen=' + text.length)
  } catch (e) {
    const code = (e && e.code) || 'LLM_ERROR'
    console.warn('[ai] answer fail ' + (Date.now() - t0) + 'ms code=' + code + ' msg=' + ((e && e.message) || '').slice(0, 120))
    return { ok: false, code: code === 'LLM_TIMEOUT' ? 'TIMEOUT' : 'UPSTREAM', message: SAY_TIMEOUT }
  }

  // 引用校验。实测模型会写 [C1]（照抄依据里的要点编号），而前端只认 [1] 这种依据序号，
  // 所以这里同时接受两种写法：数字直接用，字母前缀的（C1）按「要点→依据」映射折算。
  const claimMap = new Map()
  chunks.forEach(function (c, i) {
    (c.claims || []).forEach(function (k) { if (k && k.no) claimMap.set(String(k.no), i + 1) })
  })
  const refs = text.match(/\[([A-Za-z]?\d+)\]/g) || []
  const citedNums = new Set()
  const bad = []
  refs.forEach(function (r) {
    const raw = r.replace(/[\[\]]/g, '')
    const num = /^[A-Za-z]/.test(raw) ? claimMap.get(raw) : Number(raw)
    if (!num || num > chunks.length) bad.push(r)
    else citedNums.add(num)
  })
  if (bad.length) console.warn('[ai] 模型引用了无法折算的编号', bad.join(','), 'q=', q0)

  // 引用下发策略：**全量下发 + 标注哪些被正文引用**。
  // 曾按「只下发被引用的」过滤，实测更糟：模型会把事实标到错误编号（依据4的内容标成 [1]），
  // 过滤后真正的来源被删、错的被留下，前端口径反而更假。全量列出来，用 cited 标记高亮。
  const citations = chunks.map(function (c, n) {
    return {
      n: n + 1,
      chunkId: c.id,
      doc: c.doc,
      section: c.section,
      digest: digest(c.text, 80),
      cited: citedNums.has(n + 1)
    }
  })

  return {
    ok: true,
    refused: false,
    action: 'answer',
    text: text,
    citations: citations,
    model: LLM_MODEL,
    indexVersion: i.meta.version
  }
}

function actChunk(ev) {
  const id = String(ev.chunkId || '')
  if (!id) return fail(ILLEGAL, 'chunkId required')
  idx()
  const c = BY_ID.get(id)
  if (!c) return fail(ILLEGAL, 'unknown chunkId')
  return {
    ok: true,
    action: 'chunk',
    chunk: {
      chunkId: c.id,
      doc: c.doc,
      section: c.section,
      tags: c.tags,
      license: c.license,
      effective_from: c.effective_from,
      text: c.text,
      claims: c.claims || [],
      figures: c.figures || [],
      caveats: c.caveats || [],
      references: c.references || []
    }
  }
}

/* ---------------- 数值层：随包分发的 foods.json ---------------- */

/**
 * 数值层数据（构建产物，tools/build-foods.js 生成）。
 * 为什么不用数据库：本环境 RuntimeBackends.postgresql=false，REST 通道直接返回
 * 「PG instance not found」；文档集合还要额外处理建集合、并发与权限，而 615 条
 * 食物只有 ~100 KB，打进函数包在内存里查最省事也最快（无网络往返）。
 * 更新数据 = 重跑 tools/build-foods.js + 重新部署，不需要任何运维动作。
 */
let FOODS = null
let FOOD_NAME = null   // 规范化全名 → item
let FOOD_ALIAS = null  // 规范化别名 → item
let FOOD_BASE = null   // 括号前的主名 → item[]（用于召回同族的不同规格）

/**
 * 口语词 → 成分表用词。成分表的命名偏向学名，用户问的是日常叫法；
 * 这张表只放**确定能对应上**的高频词，宁缺勿错——放错一个会安静地给出错数值。
 * 增补来源：`retrieve` 侧同源的未命中日志（只记 token，不记整句）。
 */
const FOOD_SYN = {
  '鸡胸肉': '鸡胸脯肉',
  '鸡胸': '鸡胸脯肉',
  '牛奶': '纯牛奶',
  '牛乳': '纯牛奶',
  '全脂牛奶': '纯牛奶（全脂）',
  '低脂牛奶': '纯牛奶（低脂）',
  '脱脂牛奶': '纯牛奶（脱脂）',
  '土豆': '马铃薯',
  '马铃薯': '马铃薯',
  '瘦牛肉': '牛肉（瘦、fat3g）',
  '牛里脊': '牛肉（里脊肉）（牛柳）',
  '西红柿': '番茄',
  '番薯': '甘薯',
  '红薯': '甘薯',
  '花菜': '菜花',
  '西兰花': '西兰花',
  '大米': '粳米',
  '白米': '粳米'
}

/** 括号前的主名：纯牛奶（全脂）→ 纯牛奶 */
function baseOf(name) {
  return String(name).replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()
}

/** 把 per100g 数值按重量折算；null 保持 null（未知 ≠ 0） */
function scaleBy(v, grams) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  if (!isFinite(n)) return null
  return Math.round(n * grams / 100 * 10) / 10
}

/**
 * 查询规范化：全角括号转半角、去空白、剥掉量词与数字、剥掉常见前缀。
 * 不剥「（蒸）」这类做法限定词——它决定数值口径，剥了会把「米饭（蒸）」当生米。
 * @param {string} s
 * @returns {string}
 */
function normFood(s) {
  return String(s || '')
    .replace(/（/g, '(').replace(/）/g, ')')
    .replace(/\s+/g, '')
    .replace(/\d+(\.\d+)?\s*(g|克|ml|毫升|kcal|大卡|千卡)/gi, '')
    .replace(/^(多少|请问|帮我查|查一下|查查)/, '')
    .trim()
}

function foods() {
  if (!FOODS) {
    const raw = require('./data/foods.json')
    FOODS = raw
    FOOD_NAME = new Map()
    FOOD_ALIAS = new Map()
    FOOD_BASE = new Map()
    for (const it of raw.items) {
      FOOD_NAME.set(normFood(it.name), it)
      for (const a of (it.aliases || [])) {
        const k = normFood(a)
        // 别名冲突时保留先出现的：同族食物里靠前的通常是更常用的代表值
        if (k && !FOOD_ALIAS.has(k)) FOOD_ALIAS.set(k, it)
      }
      const b = baseOf(it.name)
      if (!FOOD_BASE.has(b)) FOOD_BASE.set(b, [])
      FOOD_BASE.get(b).push(it)
    }
  }
  return FOODS
}

/* ---------------- 数值问答路由（数值层优先，不调模型） ---------------- */

/** 是否像在问数值：有「多少/几/含量」或营养素词，才走数值路由，避免把「鸡胸肉怎么做好吃」吃掉 */
const NUMERIC_HINT = /(多少|几[克g卡]|含量|含多少|热量|卡路里|kcal|千卡|千焦|kj|蛋白|碳水|脂肪|膳食纤维|纤维|糖|钠)/i

/** 显式克数：100g / 250 克。ml 不参与折算——按密度换算属于估算，本系统不做 */
function gramsOf(q) {
  const m = String(q).match(/(\d+(?:\.\d+)?)\s*(?:g|克)(?![a-z])/i)
  if (!m) return 0
  const n = Number(m[1])
  return isFinite(n) && n > 0 ? n : 0
}

/**
 * 从问题里认出食物。做法：拿索引里的全名/别名/口语映射词去问题里找**最长**的子串，
 * 命中后按「主名与词一致」加权，避免「鸡蛋」被「龙须面（鸡蛋）」抢走。
 * @param {string} q
 * @returns {{item:object, key:string}|null}
 */
function extractFood(q) {
  const s = normFood(q)
  if (!s) return null
  foods()

  let best = null
  const consider = function (key, it) {
    if (!key || key.length < 2 || s.indexOf(key) < 0) return
    const score = key.length * 10 + (baseOf(it.name) === key ? 6 : 0) + (it.name.length <= 6 ? 1 : 0)
    if (!best || score > best.score) best = { item: it, key: key, score: score }
  }

  for (const [key, it] of FOOD_NAME) consider(key, it)
  for (const [key, it] of FOOD_ALIAS) consider(key, it)
  // 口语词：鸡胸肉→鸡胸脯肉。只在直接命中失败时才用，避免把「牛奶」抢成某个具体规格
  for (const syn of Object.keys(FOOD_SYN)) {
    if (s.indexOf(syn) < 0) continue
    const t = FOOD_NAME.get(normFood(FOOD_SYN[syn])) || FOOD_ALIAS.get(normFood(FOOD_SYN[syn]))
    if (t) consider(syn, t)
  }
  return best ? { item: best.item, key: best.key } : null
}

/** 数值格式化：null 不显示（未知 ≠ 0），保留一位小数，整数不补 .0 */
function numText(v, unit) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!isFinite(n)) return ''
  const s = Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : n.toFixed(1)
  return s + (unit || '')
}

/**
 * 用模板把 per100g 数值拼成答复。**不调模型**，原因有三：
 *   1. 数值题答案就是查表，模型只能带来改写错数字的风险；
 *   2. 零延迟（本地内存 + 字符串拼接），比 LLM 的 4.4s 快两个数量级；
 *   3. 不计配额，用户查食物不消耗每日额度。
 * @param {string} q
 * @returns {{text:string, citation:object}|null}
 */
function numericAnswer(q) {
  if (!NUMERIC_HINT.test(q)) return null
  const hit = extractFood(q)
  if (!hit) return null

  const it = hit.item
  const grams = gramsOf(q)
  const per = it
  const parts = []
  const energy = numText(per.kcal, ' kcal')
  const protein = numText(per.protein, ' g')
  const carb = numText(per.carb, ' g')
  const fat = numText(per.fat, ' g')
  const fiber = numText(per.fiber, ' g')

  if (energy) parts.push('能量 ' + energy)
  if (protein) parts.push('蛋白质 ' + protein)
  if (carb) parts.push('碳水 ' + carb)
  if (fat) parts.push('脂肪 ' + fat)
  if (fiber) parts.push('膳食纤维 ' + fiber)

  let text = '「' + it.name + '」每 100 g 可食部含' + parts.join('、') + ' [1]。'

  if (grams > 0) {
    const scaled = []
    const sc = function (v, unit) {
      const t = scaleBy(v, grams)
      return numText(t, unit)
    }
    const e2 = sc(per.kcal, ' kcal')
    const p2 = sc(per.protein, ' g')
    const c2 = sc(per.carb, ' g')
    const f2 = sc(per.fat, ' g')
    const fi2 = sc(per.fiber, ' g')
    if (e2) scaled.push('能量 ' + e2)
    if (p2) scaled.push('蛋白质 ' + p2)
    if (c2) scaled.push('碳水 ' + c2)
    if (f2) scaled.push('脂肪 ' + f2)
    if (fi2) scaled.push('膳食纤维 ' + fi2)
    text += grams + ' g 约为：' + scaled.join('、') + '。'
  }

  // 用户点名的营养素若本条目没有数值（源表无膳食纤维列），必须明说，不能沉默
  const wants = [
    [/蛋白/, 'protein', '蛋白质'],
    [/碳水|糖/, 'carb', '碳水'],
    [/脂肪/, 'fat', '脂肪'],
    [/膳食纤维|纤维/, 'fiber', '膳食纤维'],
    [/热量|卡路里|kcal|千焦|kj/i, 'kcal', '能量']
  ]
  const missing = []
  for (const w of wants) {
    if (w[0].test(q) && (per[w[1]] === null || per[w[1]] === undefined)) missing.push(w[2])
  }
  if (missing.length) text += '这个食物条目未收录' + missing.join('、') + '数值，需要精确值请查包装营养成分表。'

  // 按毫升问的：每 100 g ≠ 每 100 ml，换算要密度，属于估算 → 明说不换算
  if (/(\d+(?:\.\d+)?)\s*(ml|毫升)/i.test(q)) {
    text += '你问的是毫升，这里只给每 100 g 可食部口径，毫升换算要密度，不做估算。'
  }

  // 口径声明必须给：否则用户会把「每 100 g 可食部」当成一份的量
  text += '以上为每 100 g 可食部数值，食材做法不同会有差异。仅供参考，不能替代医生建议。'

  return {
    text: text,
    citation: {
      n: 1, type: 'food', id: it.id, name: it.name, cat: it.cat || '',
      basis: 'per100g',
      per100g: { kcal: per.kcal, protein: per.protein, carb: per.carb, fat: per.fat, fiber: per.fiber },
      source: it.source || ''
    }
  }
}

/**
 * 从一句话里抽出**所有**食物，并带上紧邻的克数。给 Agent 的多食物求和用。
 *
 * 与 extractFood 的分工：extractFood 只回一个最优命中（单食物问答用），
 * 这里要拿多处命中并保留位置，才能把「150g 鸡胸肉 + 200g 米饭」拆成两项。
 *
 * 算法：键长降序 + 占位遮蔽。先吃最长的名字并把它占的字符标掉，
 * 避免「牛肉（里脊肉）」里再抠出一个「肉」、也避免同一字符被两个食物抢。
 *
 * @param {string} q
 * @returns {Array<{item:object, key:string, grams:number}>} 最多 8 条，按出现位置排序
 */
function foodsInText(q) {
  const raw = String(q || '').replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '')
  if (!raw) return []
  foods()

  const marks = new Array(raw.length).fill(false)
  const cands = []

  const add = function (key, it) {
    if (!key || key.length < 2) return
    let at = raw.indexOf(key)
    while (at >= 0) {
      let free = true
      for (let i = at; i < at + key.length; i++) {
        if (marks[i]) { free = false; break }
      }
      if (free) cands.push({ key: key, it: it, at: at, len: key.length })
      at = raw.indexOf(key, at + 1)
    }
  }

  for (const [key, it] of FOOD_NAME) add(key, it)
  for (const [key, it] of FOOD_ALIAS) add(key, it)
  for (const syn of Object.keys(FOOD_SYN)) {
    const t = FOOD_NAME.get(normFood(FOOD_SYN[syn])) || FOOD_ALIAS.get(normFood(FOOD_SYN[syn]))
    if (t) add(syn, t)
  }

  cands.sort(function (a, b) { return b.len - a.len || a.at - b.at })

  const picked = []
  for (const c of cands) {
    let free = true
    for (let i = c.at; i < c.at + c.len; i++) {
      if (marks[i]) { free = false; break }
    }
    if (!free) continue
    for (let i = c.at; i < c.at + c.len; i++) marks[i] = true
    picked.push(c)
    if (picked.length >= 8) break
  }
  picked.sort(function (a, b) { return a.at - b.at })

  // 克数取最近的那一处：优先紧邻其前（「150g 鸡胸肉」），其次紧邻其后（「鸡胸肉 150g」）
  const out = []
  const seen = {}
  for (const c of picked) {
    const end = c.at + c.len
    const before = raw.slice(Math.max(0, c.at - 8), c.at)
    const after = raw.slice(end, end + 8)
    const gb = before.match(/(\d+(?:\.\d+)?)(?:g|克)(?:的)?$/)
    const ga = after.match(/^(\d+(?:\.\d+)?)(?:g|克)/)
    const grams = Number((gb && gb[1]) || (ga && ga[1]) || 0)
    const it = c.it
    if (seen[it.id]) {
      // 同一个食物重复出现（「鸡胸肉加鸡胸肉」）只保留第一次，避免合计翻倍
      continue
    }
    seen[it.id] = true
    out.push({ item: it, key: c.key, grams: isFinite(grams) && grams > 0 ? grams : 0 })
  }
  return out
}

/**
 * action=food：按名称/别名查食物数值（固定 per100g 口径）。
 * 匹配优先级：规范化全名 > 别名 > 名称包含 > 别名包含；最多回 3 条。
 * 返回 `configured` 恒为 true（数据随包分发，不再依赖外部数据库），
 * 保留该字段只为兼容已接的前端分支。
 */async function actFood(ev) {
  const name = String(ev.name || ev.item || '').trim().slice(0, 40)
  if (!name) return fail(ILLEGAL, 'name required')
  const grams = Number(ev.grams || ev.w || 0)

  const data = foods()
  const q = normFood(name)
  // 单字查询（「蒸」「煮」）会命中任何带该字的条目，命中率虚高、结果没意义 → 直接要求说全名
  if (!q || q.length < 2) return fail(ILLEGAL, 'food name too short, 至少 2 个字')

  const hits = []
  const push = function (it, how) {
    if (!it) return false
    if (hits.some(function (h) { return h.it.id === it.id })) return false
    hits.push({ it: it, how: how })
    return true
  }

  // ① 直接命中：全名优先于别名
  const direct = FOOD_NAME.get(q) || FOOD_ALIAS.get(q)
  push(direct, FOOD_NAME.get(q) ? 'name' : 'alias')

  // ② 口语词归一后再试一次（鸡胸肉→鸡胸脯肉、牛奶→纯牛奶）
  const q2 = FOOD_SYN[q] ? normFood(FOOD_SYN[q]) : ''
  if (!hits.length && q2) {
    const t = FOOD_NAME.get(q2) || FOOD_ALIAS.get(q2)
    if (t) push(t, FOOD_NAME.get(q2) ? 'syn-name' : 'syn-alias')
  }

  // ③ 同族展开：命中「纯牛奶（全脂）」后把（低脂）（脱脂）一并带上。
  //    口径仍是 per100g，不同规格数值不同，交给用户挑贴近的那条，好过只给一条。
  const anchor = hits[0] && hits[0].it
  if (anchor && hits.length < 3) {
    const sib = FOOD_BASE.get(baseOf(anchor.name)) || []
    for (const it of sib) { if (hits.length >= 3) break; push(it, 'family') }
  }

  // ④ 前缀优先、包含兜底。候选按名称长度升序：
  //    「牛奶」不该被「花卷（加牛奶）」抢先，短名更可能是用户要的那个。
  const byLen = data.items.slice().sort(function (a, b) { return a.name.length - b.name.length })
  const scan = function (key, how) {
    for (const it of byLen) {
      if (hits.length >= 3) break
      if (normFood(it.name).indexOf(key) >= 0) push(it, how)
    }
  }
  if (hits.length < 3) scan(q, 'name-contains')
  if (!hits.length && q2) scan(q2, 'syn-contains')

  const facts = hits.map(function (h) {
    const it = h.it
    const per = {
      kcal: it.kcal, protein: it.protein, carb: it.carb, fat: it.fat, fiber: it.fiber
    }
    return {
      id: it.id,
      name: it.name,
      cat: it.cat || '',
      basis: 'per100g',
      per100g: per,
      scaled: grams > 0 ? {
        grams: grams,
        kcal: scaleBy(per.kcal, grams),
        protein: scaleBy(per.protein, grams),
        carb: scaleBy(per.carb, grams),
        fat: scaleBy(per.fat, grams),
        fiber: scaleBy(per.fiber, grams)
      } : null,
      source: it.source || '',
      matchedBy: h.how
    }
  })

  return {
    ok: true,
    action: 'food',
    configured: true,
    query: name,
    count: data.count,
    dataVersion: data.version,
    facts: facts,
    hint: facts.length ? '' : '未收录该食物'
  }
}

/* ---------------- Agent ---------------- */

/**
 * action=agent：把已有的 retrieve / answer / food 组装成工具，交给 lib/agent.js 编排。
 *
 * 为什么把依赖显式注入而不是让 agent.js 直接 require 本文件：
 *   ① 重依赖循环——agent.js 若 require index.js 会形成环；
 *   ② 密钥与配额必须只留在这一层，编排层不该知道 Key 在哪；
 *   ③ 注入后可离线单测（tools/test-agent.js 用假 deps 跑全部路由）。
 *
 * @param {object} ev  {q, sessionId, history, user, tags}
 * @param {object} ctx {uid}
 * @returns {Promise<object>}
 */
async function actAgent(ev, ctx) {
  const q = String(ev.q || '').trim()
  if (!q) return fail(ILLEGAL, 'q required')

  // 前端可带上自己的资料（身高/体重/目标/训练频率），省掉一轮追问；
  // 只接受白名单字段，形状不对就丢掉，绝不让前端塞任意对象进 prompt。
  let user = null
  if (ev.user && typeof ev.user === 'object') {
    const u = {}
    if (isFinite(Number(ev.user.height))) u.height = Number(ev.user.height)
    if (isFinite(Number(ev.user.weight))) u.weight = Number(ev.user.weight)
    if (typeof ev.user.goal === 'string' && ev.user.goal.length <= 6) u.goal = ev.user.goal
    if (isFinite(Number(ev.user.train))) u.train = Number(ev.user.train)
    if (u.height || u.weight || u.goal || u.train) user = u
  }

  const deps = {
    llm: function (msgs, ms) { return deadline(ms || LLM_TIMEOUT, llmChat(msgs), 'LLM_TIMEOUT') },
    oos: oos,
    parseFoods: foodsInText,
    num: numericAnswer,
    numText: numText,
    scaleBy: scaleBy,
    // 食谱模板：数值由 lib/meal.js 算，look 复用数值层的同名解析（findFood）
    // 找不到的食物返回 null，模板会拒绝拼方案（宁可答不上，也不编数值）
    meal: function (m) {
      return MEAL.build(m, function (name) {
        const hit = extractFood(name)
        return hit ? hit.item : null
      })
    },
    ret: function (query, history) { return actRetrieve({ q: query, history: history, tags: ev.tags }) },
    ans: function (query, ids, history) {
      return actAnswer({ q: query, chunkIds: ids, history: history }, { uid: ctx.uid, skipQuota: true, llmMs: AGENT_ANSWER_MS })
    },
    quota: function () { return quotaTake(ctx.uid) },
    sessionLoad: function (uid, sid, fb) { return sessionLoad(uid, sid, fb) },
    sessionSave: function (uid, doc) { return sessionSave(uid, doc) },
    user: user,
    plannerMs: AGENT_PLAN_MS,
    say: { noEvidence: SAY_NO_EVIDENCE, quota: SAY_QUOTA, timeout: SAY_TIMEOUT },
    log: function () {
      console.log.apply(console, ['[agent]'].concat(Array.prototype.slice.call(arguments)))
    }
  }

  const r = await AGENT.run({ q: q, sessionId: ev.sessionId, history: ev.history, uid: ctx.uid || '', deps: deps })
  // 统一补索引版本与模型名：前端不必再额外调一次 ping
  if (r && r.ok) {
    try { r.indexVersion = idx().meta.version } catch (e) { /* 索引缺了就让调用方报错，这里不掩 */ }
    if (!r.model && r.route !== 'oos') r.model = LLM_MODEL
  }
  return r
}

/* ---------------- 入口 ---------------- */

exports.main = async function (event, context) {
  const ev = event || {}
  const action = String(ev.action || '')

  if (ACTIONS.indexOf(action) < 0) return fail(ILLEGAL, 'unknown action: ' + action.slice(0, 20))

  // 身份只认服务端上下文，不采信前端传的 uid
  let uid = ''
  try {
    const wxContext = cloud && cloud.getWXContext ? cloud.getWXContext() : {}
    uid = (wxContext && wxContext.OPENID) || ''
  } catch (e) { uid = '' }

  try {
    if (action === 'ping') return await deadline(2000, Promise.resolve(actPing()), 'TIMEOUT')
    if (action === 'retrieve') return await deadline(3000, actRetrieve(ev), 'TIMEOUT')
    if (action === 'answer') return await deadline(LLM_TIMEOUT + 2000, actAnswer(ev, { uid: uid }), 'TIMEOUT')
    // Agent 自带总闸（AGENT_TOTAL_MS），这里多给 2000ms 让它自己先收口，返回值比平台掐断更好看
    if (action === 'agent') return await deadline(AGENT_TOTAL_MS + 2000, actAgent(ev, { uid: uid }), 'TIMEOUT')
    if (action === 'food') return await deadline(3000, actFood(ev), 'TIMEOUT')
    return await deadline(3000, Promise.resolve(actChunk(ev)), 'TIMEOUT')
  } catch (e) {
    const code = (e && e.code) || 'INTERNAL'
    console.error('[ai] action=' + action + ' 失败', code, (e && e.message) || '')
    if (code === 'TIMEOUT') return fail('TIMEOUT', SAY_TIMEOUT)
    return fail(code === 'INDEX_MISSING' ? 'INDEX_MISSING' : 'INTERNAL', '服务暂时不可用，稍后再试。')
  }
}

/* ---------------- 测试导出 ---------------- */

/**
 * 只给 tools/test-agent.js 做离线单测用；云函数入口仍只有 main。
 * 导出内部函数而不是复制一份实现，是为了「测的就是线上跑的那份」。
 */
exports.__test = {
  foodsInText: foodsInText,
  numericAnswer: numericAnswer,
  actFood: actFood,
  oos: oos,
  cstDay: cstDay
}
