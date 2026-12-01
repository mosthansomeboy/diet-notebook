'use strict'

/* ============================================================
 * 食小卡 · Agent 编排层（阶段 1–3 的核心）
 * ------------------------------------------------------------
 * 设计约束（与「自建检索层」一致）：
 *   1. 纯逻辑：不 require wx-server-sdk、不读环境变量、不持密钥。
 *      外部能力全部由 index.js 注入（deps），因此本层可离线用假 deps 单测。
 *   2. 能不算就不算：数值题 / 直接命中的知识题都走**确定性路由**，不调规划模型。
 *      规划模型只在「意图不明」「需要个人数据」「语料词不匹配需要改写」时才上场。
 *   3. 每一步都有上限：食物条数、轮数、单次 LLM 超时，防烧额度、防死循环。
 *   4. 会话可降级：集合不存在时用前端带回来的 history，不把用户挂死。
 *
 * 一次请求的决策树（自上而下短路）：
 *   OOS 拦截 → 数值直答（0 次 LLM） → 知识库直答（1 次 LLM）
 *            → 规划（1 次 LLM，可能追问） → 工具执行 → 组装
 * ============================================================ */

/* ---------------- 可调参数 ---------------- */

const MAX_FOOD_ITEMS = 5      // 一句话里最多解析几个食物
const TURNS_KEEP = 6          // 会话里保留的最近轮数
const TURNS_SUMMARY_AT = 8    // 超过这个轮数压缩最早几轮
const SUMMARY_BATCH = 4       // 每次压缩吞掉几轮
const MAX_TURN_TEXT = 180     // 单条历史进上下文的截断长度
const MAX_SUMMARY = 400       // 摘要自身长度上限（防摘要越写越长）
const SUMMARY_MS = 12000      // 摘要这一次调用的超时
// 追问的存活轮数：问完数据后用户可能去聊别的，pending 不能永久挂着，
// 否则十轮之后用户随口报个体重，系统突然接续十轮前的「给我一份减脂食谱」。
const PENDING_MAX_AGE = 3

/* ---------------- 正则 ---------------- */

// 「问数值」的判据。用词要比 RAG 侧的 NUMERIC_HINT 宽一点：
// Agent 多食物求和时，用户常只说「加起来多少」而不提「热量」。
// 注意不能收「几个」：实测把「每天吃几个鸡蛋合适」判成数值题，答成每 100 g 的营养，
// 而用户问的是个数——那属于「吃多少」类问题，该交给知识库/规划器。
const NUMERIC_Q = /(多少|几[克g卡]|含量|含多少|热量|卡路里|kcal|千卡|千焦|kj|蛋白|碳水|脂肪|纤维|糖|钠|一共|总共|合计|加起来|加一起)/i

// 「按个数问」的问法：几个 / 几只 / 几片 …。命中且没给克数时走 2b 兜底，不进模型。
const COUNT_Q = /(几个|几只|几片|几根|几碗|几杯|多少只|多少个|多少片)/

// 「要方案」的判据：这类问题必须看用户个人数据，不能只靠语料回答
const PLAN_Q = /(食谱|餐单|方案|计划|安排|搭配|三餐|一日|一周|怎么吃|该吃啥|推荐)/

// 「要一份属于我的方案」：与 PLAN_Q 同时成立时，缺数据就先追问，省一次 LLM
const PERSONAL = /(给我|帮我|按我|适合我|我该|我需要)/

// 用户可能在补数据（回答上一轮的追问）。用来接住「176/68.3，久坐，一周3练」这种。
const DATA_ISH = /^\d|[0-9]{2,3}|身高|体重|目标|减脂|增肌|维持|每周|一周|久坐|练|公斤|kg|cm|厘米/i

/* ---------------- 话术 ---------------- */

const SAY_NEED_DATA = '要给你排具体方案，我得先知道三个数：身高、体重、目标（减脂 / 增肌 / 维持）。方便的话再补一句一周练几次。'
const SAY_NO_KB = '这个问题我在知识库里没找到可靠依据，答不上来。你可以换个说法，或者直接问我某个食物的热量。'
const SAY_REFUSE = '这类问题涉及医疗判断，我不能回答，建议咨询医生或营养师。'
const SAY_MISS = '这句我没太理解。可以说得具体点，比如「150g 鸡胸肉加 200g 米饭一共多少热量」。'

/* ---------------- 规划器提示词 ---------------- */

const PLANNER_SYSTEM = [
  '你是「食卡小本」的任务规划器。你只输出一个 JSON 对象：不要解释、不要 Markdown、不要代码块围栏。',
  '',
  '可用工具：',
  '1. food —— 查食物每 100 g 营养数值（能量/蛋白质/碳水/脂肪），可带克数折算，一次可查多个食物。',
  '   参数：{"items":[{"name":"鸡胸肉","grams":150},{"name":"米饭","grams":200}]}',
  '   grams 不明确就填 0（表示只给每 100 g 口径）。',
  '2. kb —— 检索本地营养知识库（8 张事实卡：能量与重量口径、蛋白质推荐量与分配、碳水与膳食纤维、减脂能量缺口与平台期、热量供能构成与脂肪换算、训练后糖原补水、外食点餐与钠、常见误区）。',
  '   参数：{"query":"一句适合检索的短问句，20 字以内，用资料里常见的书面词"}',
  '3. meal —— 按用户档案算热量与蛋白目标，输出一份一日三餐参考（数值由服务端计算，不检索、不用你写数字）。',
  '   参数：{}（不需要参数，直接读已知用户信息）。',
  '',
  '输出三种形态之一：',
  '{"thought":"一句话判断","action":"tool","tool":"food","args":{...}}',
  '{"thought":"一句话判断","action":"ask","ask":"一次问齐缺的信息"}',
  '{"thought":"一句话判断","action":"chat","text":"一句寒暄或拒答，不含任何数字"}',
  '',
  '硬规则：',
  '- action=tool 时 tool 只能是 food / kb / meal，一次只选一个。',
  '- 问某个/某几个食物的数值 → food；问该吃多少、怎么搭配、为什么、原理、会不会胖 → kb。',
  '- 用户要「食谱 / 餐单 / 一日三餐 / 一周安排」且已知身高体重 → meal；**不要用 kb 去推演食谱**，也不要拿 food 列几样食材充当食谱。',
  '- 只有「必须用户个人数据才能给方案」且已知信息里确实没有时，才 action=ask；',
  '  **已知信息里已经有的绝不再问**，一次最多问 2 项（例如只缺活动量就只问活动量）。',
  '- 想清楚「用户真要的是定制方案，还是通用原则」：只是问搭配/原则就选 kb，不要为了追问而追问。',
  '- 涉及疾病、用药、检查报告、极端节食、孕妇儿童 → action=chat，回复建议咨询医生或营养师，不要给方案。',
  '- 绝不编造数值。没有工具结果时，你的话里不能出现具体数字。'
].join('\n')

const SUMMARY_SYSTEM = [
  '你是对话摘要器。把下面的历史对话压成一段中文摘要，只保留这些内容：',
  '1) 用户的固定条件（身高、体重、目标、训练频率、忌口、偏好）；',
  '2) 已经确认过的方案结论与关键参数（热量目标、蛋白质克数、已选食材）；',
  '3) 用户明确要求过的偏好或改动。',
  '不要复述寒暄，不要逐条翻译对话，不要保留未经确认的数字。只输出摘要本身。'
].join('\n')

/* ---------------- 文本小工具 ---------------- */

/**
 * 按码点截断（不能用 slice：会把 emoji / 生僻字切半）
 * @param {string} s
 * @param {number} n
 * @returns {string}
 */
function clip(s, n) {
  const cps = Array.from(String(s || '').replace(/\s+/g, ' ').trim())
  if (cps.length <= n) return cps.join('')
  return cps.slice(0, n).join('') + '…'
}

/**
 * 从模型输出里抠出 JSON。模型仍可能加围栏或前后加话，这里做三层兜底：
 * 去掉 ```json 围栏 → 截第一个 { 到最后一个 } → 解析失败再逐步削掉多余的尾部右括号。
 * 实测出现过 `{"a":1}}}`（多打了一两个右括号），直接 parse 会失败并白白回落一次。
 * @param {string} text
 * @returns {object|null}
 */
function parseJson(text) {
  let s = String(text || '').trim()
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  s = s.slice(a, b + 1)
  for (let i = 0; i < 5; i++) {
    try {
      const o = JSON.parse(s)
      return o && typeof o === 'object' ? o : null
    } catch (e) {
      // 只在「尾多闭括号」这一种已知噪声上重试，不做模糊修复
      if (s.charAt(s.length - 1) === '}') { s = s.slice(0, -1); continue }
      return null
    }
  }
  return null
}

/** 数字收敛：非法/负数/超界一律回落到 fallback */
function num(v, fallback) {
  const n = Number(v)
  if (!isFinite(n) || n < 0) return fallback
  return n
}

/* ---------------- 结构化记忆 ---------------- */

function blankMemory() {
  return { height: 0, weight: 0, goal: '', train: 0, activity: '', avoid: '', like: '' }
}

/**
 * 从一句话里抠出稳定的事实（身高/体重/目标/训练频率/忌口/偏好）。
 * 为什么用正则不用 LLM：这些字段格式极固定，正则 0 成本、0 延迟、可复算；
 * LLM 抽取会漏、会错，还会把一次普通提问变成一次额外调用。
 * @param {string} q 用户本轮原话
 * @param {object} [mem] 已有记忆（原地不改，返回新对象）
 * @returns {object}
 */
function extractMem(q, mem) {
  const m = Object.assign(blankMemory(), mem || {})
  const s = String(q || '').replace(/\s+/g, '')
  if (!s) return m

  const h = s.match(/身高(\d{2,3})(?:cm|厘米|公分)?/i)
  if (h) m.height = num(h[1], m.height)

  const w = s.match(/体重(\d{2,3}(?:\.\d)?)(kg|公斤|斤)?/i)
  if (w) {
    let v = num(w[1], 0)
    if (w[2] === '斤') v = Math.round(v / 2 * 10) / 10
    if (v) m.weight = v
  }

  // 用户常直接回「176/68.3」，没有「身高」「体重」字样（后面可能还跟别的信息）
  const pair = s.match(/^(\d{2,3})[/／](\d{2,3}(?:\.\d)?)(?=[，,。;；\s]|$)/)
  if (pair) {
    const hh = num(pair[1], 0)
    const ww = num(pair[2], 0)
    if (hh >= 120 && hh <= 230) m.height = hh
    if (ww >= 30 && ww <= 200) m.weight = ww
  }

  // 目标必须带「主语/意图词」才算用户自己的目标。
  // 实测踩过：用户说「给我一份减脂食谱」，这只是提请求，却被写成 memory.goal='减脂'，
  // 之后一直当成用户画像用。所以这里只认「想减脂 / 目标是减脂 / 我在减脂 / 减脂期」四种说法。
  const g = s.match(/(?:想|要|计划|打算|决定)(减脂|增肌|维持|塑形)/) ||
    s.match(/(?:我的目标|目标(?:是|为)?|我在|我正在)[^，。；,;:：]{0,6}(减脂|增肌|维持|塑形)/) ||
    s.match(/(减脂期|增肌期)/)
  if (g) m.goal = g[1] === '减脂期' ? '减脂' : (g[1] === '增肌期' ? '增肌' : g[1])

  const t = s.match(/(?:一周|每周)(\d)(?:练|次|天)/)
  if (t) m.train = num(t[1], m.train)

  // 活动量：实测用户说了「久坐」，规划器仍反复追问活动量——因为这个词根本没进记忆。
  const actMap = { 久坐: 'sedentary', 轻度活动: 'light', 中度活动: 'moderate', 重度活动: 'heavy', 重体力: 'heavy', 经常运动: 'moderate' }
  for (const k of Object.keys(actMap)) {
    if (s.indexOf(k) >= 0) { m.activity = actMap[k]; break }
  }

  const a = s.match(/(?:不吃|忌口|过敏|乳糖不耐|不碰)([^，。；,;！？]{0,10})/)
  if (a && a[1]) m.avoid = clip(a[1], 10)

  const l = s.match(/(?:喜欢|爱吃|常吃|偏好)([^，。；,;！？]{0,8})/)
  if (l && l[1]) m.like = clip(l[1], 8)

  return m
}

/**
 * 把记忆拼成一行塞进提示词。**只拼非空字段**：空 key 也是 token，
 * 而且会让模型以为「用户没说过」和「用户是 0」是一回事。
 * @param {object} m
 * @returns {string}
 */
function memText(m) {
  const p = []
  if (m.height) p.push('身高 ' + m.height + ' cm')
  if (m.weight) p.push('体重 ' + m.weight + ' kg')
  if (m.goal) p.push('目标 ' + m.goal)
  if (m.train) p.push('每周训练 ' + m.train + ' 次')
  if (m.activity) p.push('活动量 ' + ({ sedentary: '久坐', light: '轻度', moderate: '中度', heavy: '重度' }[m.activity] || m.activity))
  if (m.avoid) p.push('忌口 ' + m.avoid)
  if (m.like) p.push('偏好 ' + m.like)
  return p.length ? p.join('；') : '（暂无）'
}

/* ---------------- 数值组装 ---------------- */

const FIELD_LABEL = { kcal: '能量', protein: '蛋白质', carb: '碳水', fat: '脂肪', fiber: '膳食纤维' }
const FIELD_UNIT = { kcal: ' kcal', protein: ' g', carb: ' g', fat: ' g', fiber: ' g' }

/** 单条数值：0 要显示成 0（不能因为 0 被当空值吞掉，碳水 0 是有效事实） */
function val(v, key, deps) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!isFinite(n)) return ''
  return deps.numText(n, FIELD_UNIT[key])
}

/**
 * 把一个/多个食物组装成人话 + 引用。
 * 口径两条硬规则：
 *   1. 有克数 → 给折算值并说明「X g 约为」；没克数 → 给每 100 g 口径；
 *   2. 多食物求和只加**每一项都有值**的营养素，缺一项就明说未收录，
 *      绝不把 null 当 0 加进去（那是造假）。
 * @param {Array<{item:object, grams:number}>} items
 * @param {object} deps
 * @returns {{text:string, citations:Array}}
 */
function composeFoods(items, deps) {
  const list = (items || []).slice(0, MAX_FOOD_ITEMS)
  const citations = []
  const lines = []

  list.forEach(function (x, i) {
    const it = x.item
    const grams = num(x.grams, 0)
    const per = { kcal: it.kcal, protein: it.protein, carb: it.carb, fat: it.fat, fiber: it.fiber }
    const body = []
    ;['kcal', 'protein', 'carb', 'fat', 'fiber'].forEach(function (k) {
      const raw = grams > 0 ? deps.scaleBy(per[k], grams) : per[k]
      const t = val(raw, k, deps)
      if (t !== '') body.push(FIELD_LABEL[k] + ' ' + t)
    })
    const head = '「' + it.name + '」' + (grams > 0 ? grams + ' g 约为：' : '每 100 g 可食部含')
    lines.push((list.length > 1 ? '· ' : '') + head + body.join('、') + '。')
    citations.push({
      n: i + 1,
      type: 'food',
      id: it.id,
      name: it.name,
      cat: it.cat || '',
      basis: 'per100g',
      per100g: per,
      scaled: grams > 0 ? {
        grams: grams,
        kcal: deps.scaleBy(per.kcal, grams),
        protein: deps.scaleBy(per.protein, grams),
        carb: deps.scaleBy(per.carb, grams),
        fat: deps.scaleBy(per.fat, grams),
        fiber: deps.scaleBy(per.fiber, grams)
      } : null
    })
  })

  if (list.length > 1) {
    const sum = []
    const missing = []
    ;['kcal', 'protein', 'carb', 'fat'].forEach(function (k) {
      let total = 0
      let ok = true
      list.forEach(function (x) {
        const v = x.item[k]
        if (v === null || v === undefined || v === '') { ok = false; return }
        const grams = num(x.grams, 0)
        // 没给克数的那条按 100 g 计（与上面单条展示同口径）
        total += grams > 0 ? Number(v) * grams / 100 : Number(v)
      })
      if (ok) sum.push(FIELD_LABEL[k] + ' ' + deps.numText(Math.round(total * 10) / 10, FIELD_UNIT[k]))
      else missing.push(FIELD_LABEL[k])
    })
    if (sum.length) lines.push('合计：' + sum.join('、') + '。')
    if (missing.length) lines.push('（' + missing.join('、') + '有一项未收录数值，未计入合计。）')
  }

  lines.push('以上按每 100 g 可食部口径折算，做法不同会有差异。仅供参考，不能替代医生建议。')
  return { text: lines.join('\n'), citations: citations }
}

/* ---------------- 会话记忆压缩 ---------------- */

/**
 * 会话裁剪：轮数超阈值时，把最早几轮交给 LLM 压成摘要，再丢原始对话。
 * 摘要调用失败不抛错：宁可少一条摘要，也不能让回答失败。
 * @param {object} sess 会被原地修改
 * @param {object} deps
 */
async function compact(sess, deps) {
  if (sess.turns.length <= TURNS_SUMMARY_AT) {
    sess.turns = sess.turns.slice(-TURNS_KEEP)
    return
  }
  const head = sess.turns.slice(0, SUMMARY_BATCH)
  const tail = sess.turns.slice(SUMMARY_BATCH)
  const raw = head.map(function (t) { return 'Q: ' + clip(t.q, 60) + '\nA: ' + clip(t.a, 80) }).join('\n')
  let sum = ''
  try {
    sum = await deps.llm([
      { role: 'system', content: SUMMARY_SYSTEM },
      { role: 'user', content: (sess.summary ? '已有摘要：' + sess.summary + '\n\n新的对话：\n' : '') + raw }
    ], SUMMARY_MS)
  } catch (e) {
    deps.log('summary failed', (e && e.code) || '', (e && e.message || '').slice(0, 80))
  }
  const merged = ((sess.summary ? sess.summary + '；' : '') + String(sum || '').trim()).replace(/；$/, '')
  sess.summary = clip(merged, MAX_SUMMARY)
  sess.turns = tail.slice(-TURNS_KEEP)
}

/* ---------------- 规划 ---------------- */

/**
 * 调规划模型，拿一个结构化决定。解析失败**不猜**：
 * 回落到「当知识题去检索」，这是唯一不产生编造内容的默认动作。
 * @param {string} q
 * @param {object} sess
 * @param {object} mem
 * @param {object} deps
 * @param {string} [mode] 'plan' = 本次要的是方案/计划（禁 food）、'plain' = 普通提问
 * @returns {Promise<{action:string, tool:string, args:object, ask:string, text:string, thought:string, ok:boolean}>}
 */
async function plan(q, sess, mem, deps, mode) {
  const recent = sess.turns.slice(-3).map(function (t) {
    return '用户：' + clip(t.q, 40) + '\n助手：' + clip(t.a, 60)
  }).join('\n')

  const user = [
    '已知用户信息：' + memText(mem),
    mode === 'plan' ? '本次请求类型：要方案 / 计划（本次禁用 food 工具，只能用 kb 或 ask）' : '',
    sess.summary ? '历史摘要：' + sess.summary : '',
    recent ? '最近对话：\n' + recent : '',
    '用户这次说：' + q
  ].filter(Boolean).join('\n\n')

  let j = null
  try {
    const raw = await deps.llm([
      { role: 'system', content: PLANNER_SYSTEM },
      { role: 'user', content: user }
    ], deps.plannerMs)
    j = parseJson(raw)
    deps.log('plan raw', clip(raw, 200))
  } catch (e) {
    deps.log('plan failed', (e && e.code) || '', (e && e.message || '').slice(0, 80))
    return { ok: false, action: 'tool', tool: 'kb', args: { query: q }, ask: '', text: '', thought: '' }
  }

  if (!j || !j.action) {
    return { ok: false, action: 'tool', tool: 'kb', args: { query: q }, ask: '', text: '', thought: '' }
  }

  const action = String(j.action)
  const tool = String(j.tool || '')

  if (action === 'ask') {
    return { ok: true, action: 'ask', tool: '', args: {}, ask: clip(j.ask || SAY_NEED_DATA, 120), text: '', thought: String(j.thought || '') }
  }
  if (action === 'chat') {
    return { ok: true, action: 'chat', tool: '', args: {}, ask: '', text: clip(j.text || '', 120), thought: String(j.thought || '') }
  }

  // meal：由服务端模板生成，模型只负责「决定用不用」，不给任何数字
  if (tool === 'meal') {
    return { ok: true, action: 'tool', tool: 'meal', args: {}, ask: '', text: '', thought: String(j.thought || '') }
  }

  // tool：只认 food / kb / meal，参数一律白名单化后再用
  if (tool === 'food') {
    // 方案类请求禁 food：实测规划器会把「排食谱」理解成「列 5 样食材算总热量」，
    // 那种答复看着像食谱其实只是一份营养合计，属于答非所问，直接改判 kb。
    if (mode === 'plan') {
      deps.log('plan mode 下拒绝 food，改走 kb')
      return { ok: false, action: 'tool', tool: 'kb', args: { query: q }, ask: '', text: '', thought: String(j.thought || '') }
    }
    const items = (j.args && Array.isArray(j.args.items) ? j.args.items : [])
      .filter(function (x) { return x && typeof x.name === 'string' && x.name.trim().length >= 2 })
      .slice(0, MAX_FOOD_ITEMS)
      .map(function (x) { return { name: String(x.name).trim().slice(0, 20), grams: num(x.grams, 0) } })
    if (items.length) return { ok: true, action: 'tool', tool: 'food', args: { items: items }, ask: '', text: '', thought: String(j.thought || '') }
    return { ok: false, action: 'tool', tool: 'kb', args: { query: q }, ask: '', text: '', thought: '' }
  }

  const query = String((j.args && j.args.query) || q).slice(0, 40)
  return { ok: true, action: 'tool', tool: 'kb', args: { query: query }, ask: '', text: '', thought: String(j.thought || '') }
}

/* ---------------- 主流程 ---------------- */

/**
 * Agent 主入口。
 * @param {object} o
 * @param {string} o.q            用户本轮原话
 * @param {string} [o.sessionId]  前端持有的会话标识（服务端不用它做身份，只回填）
 * @param {Array}  [o.history]    [{q,a}] 集合不可用时的降级上下文
 * @param {string} [o.uid]        OPENID（配额与存储用）
 * @param {object} o.deps         注入的能力（见文件头）
 * @returns {Promise<object>} 统一响应体，前端只需认 text / refused / citations
 */
async function run(o) {
  const t0 = Date.now()
  let q = String(o.q || '').trim()
  const deps = o.deps
  if (!q) return { ok: false, code: 'BAD_REQUEST', message: 'q required' }

  const steps = []
  const mark = function (route, extra) {
    steps.push(Object.assign({ route: route, ms: Date.now() - t0 }, extra || {}))
  }

  /** 统一的收口：落会话 + 补元信息，保证每条返回路径都过同一处 */
  const finish = async function (sess, resp) {
    resp.action = 'agent'
    resp.ms = Date.now() - t0
    resp.steps = steps
    resp.sessionId = sess.sid
    resp.memory = sess.memory
    if (sess.pending) resp.pending = { q: sess.pending.q }
    try {
      sess.turns.push({ q: clip(q, MAX_TURN_TEXT), a: clip(resp.text || '', MAX_TURN_TEXT), t: Date.now() })
      await compact(sess, deps)
      await deps.sessionSave(o.uid, sess)
    } catch (e) {
      deps.log('session save failed', (e && e.message || '').slice(0, 80))
    }
    deps.log('done route=' + (resp.route || '') + ' ms=' + resp.ms + ' textLen=' + String(resp.text || '').length)
    return resp
  }

  /* ---- 0 安全：与检索分数解耦，先拦 ---- */
  const why = deps.oos(q)
  if (why) {
    const sess = await deps.sessionLoad(o.uid, o.sessionId, o.history)
    mark('oos', { why: why })
    return finish(sess, { ok: true, refused: true, code: 'OOS', route: 'oos', why: why, text: SAY_REFUSE, citations: [] })
  }

  /* ---- 1 会话 + 记忆 ---- */
  const sess = await deps.sessionLoad(o.uid, o.sessionId, o.history)
  let mem = Object.assign({}, blankMemory(), sess.memory || {}, o.deps.user || {})
  const before = memText(mem)
  mem = extractMem(q, mem)
  sess.memory = mem
  // 记忆有变化 = 用户在补信息，这类轮次值得回看上一轮被打断的方案请求
  const gained = before !== memText(mem)

  /* ---- 1.5 pending 老化：挂太久就作废（详见 PENDING_MAX_AGE 注释） ---- */
  if (sess.pending && sess.pending.q) {
    sess.pending.n = (sess.pending.n || 0) + 1
    if (sess.pending.n > PENDING_MAX_AGE) {
      deps.log('pending expired', clip(sess.pending.q, 20))
      sess.pending = null
    }
  }

  /* ---- 2 数值直答：0 次 LLM ---- */
  const items = deps.parseFoods(q)
  if (items.length && NUMERIC_Q.test(q)) {
    let resp
    if (items.length === 1 && !items[0].grams) {
      // 单食物、没给克数 → 复用已验收的模板答复（含「未收录」「ml 不折算」等口径声明）
      const nu = deps.num(q)
      if (nu) resp = { ok: true, refused: false, route: 'numeric', text: nu.text, citations: [nu.citation], model: 'numeric-lookup' }
    }
    if (!resp) {
      const c = composeFoods(items, deps)
      resp = { ok: true, refused: false, route: 'numeric', text: c.text, citations: c.citations, model: 'agent-numeric' }
    }
    mark('numeric', { items: items.length })

    // 数值题若还缺个人数据（「我该吃多少」），顺带接住追问，不让下一轮重新猜
    if (PLAN_Q.test(q) && PERSONAL.test(q) && !(mem.height && mem.weight)) {
      resp.text = resp.text + '\n\n' + SAY_NEED_DATA
      sess.pending = { q: q, t: Date.now(), n: 0 }
    }
    return finish(sess, resp)
  }

  /* ---- 2b 按「个 / 只 / 片」问数量：只给每 100 g 口径，不替模型折算 ---- */
  // 实测踩过：问「每天吃几个鸡蛋」时，鸡蛋不在语料里，检索只能命中蛋白质卡，
  // 模型就自己补出「一个鸡蛋约含 6-7 g 蛋白质」这种它算出来的数。
  // 与其指望提示词拦住，不如让这一句根本不到模型手里。
  if (items.length && COUNT_Q.test(q) && !items.some(function (x) { return x.grams })) {
    const c = composeFoods(items, deps)
    mark('count-q', { items: items.length })
    return finish(sess, {
      ok: true, refused: false, route: 'numeric', model: 'agent-numeric',
      text: c.text + '\n\n' + '你问的是「几个」，但一个大概多少克因人而异，我不替你折算——告诉我一个大约多少克，我按这个数算。',
      citations: c.citations
    })
  }

  /* ---- 3 追问接续：上一轮问用户要数据，这一轮用户在给数据 ---- */
  let resumed = false
  if (sess.pending && sess.pending.q && gained && q.length <= 40 && DATA_ISH.test(q)) {
    deps.log('resume pending', sess.pending.q)
    q = sess.pending.q + '（补充信息：' + memText(mem) + '）'
    sess.pending = null
    resumed = true
    mark('resume')
  }

  /* ---- 4 个人方案但缺数据：直接追问，不烧一次 LLM ---- */
  // resumed 时不再追问：否则「用户已给数据但没抽全」会变成无限追问循环，交给规划器判断。
  if (!resumed && PLAN_Q.test(q) && PERSONAL.test(q) && !(mem.height && mem.weight)) {
    sess.pending = { q: q, t: Date.now(), n: 0 }
    mark('ask-data')
    return finish(sess, { ok: true, refused: false, route: 'ask', text: SAY_NEED_DATA, citations: [], ask: SAY_NEED_DATA })
  }

  /* ---- 4b 要方案且数据够：走确定性食谱模板，0 次 LLM ---- */
  // 为什么不交给模型：知识库里只有原理没有食谱，模型要么回「没有可靠依据」，
  // 要么自己编每份数值。热量/克数本该由代码算（见 lib/meal.js），模型不参与。
  // 条件只看「要方案 + 身高体重齐」：不要求「给我/帮我」这类人称前缀，
  // 否则「减脂食谱怎么吃」会掉回 kb，被模型回一句「没有可靠依据」。
  if (PLAN_Q.test(q) && deps.meal && mem.height && mem.weight) {
    const mb = deps.meal(mem)
    if (mb && mb.text) {
      mark('meal', { target: mb.calc.target, protein: mb.calc.protein })
      return finish(sess, {
        ok: true, refused: false, route: 'meal', model: 'meal-template',
        text: mb.text, citations: mb.citations || [], calc: mb.calc
      })
    }
    deps.log('meal build miss（食物库缺项），回落检索')
  }

  /* ---- 5 知识库直答：不涉及方案时，检索能自证有效就直接答（1 次 LLM） ---- */
  const needPlan = PLAN_Q.test(q)
  if (!needPlan) {
    const r = await deps.ret(q, sess.turns)
    if (r && r.ok && r.valid && r.hits && r.hits.length) {
      const quota = await deps.quota()
      if (!quota) {
        mark('quota')
        return finish(sess, { ok: true, refused: true, code: 'QUOTA', route: 'quota', text: deps.say.quota, citations: [] })
      }
      const ids = r.hits.map(function (h) { return h.chunkId })
      const a = await deps.ans(q, ids, sess.turns)
      if (a && a.ok) {
        mark('kb', { chunks: ids.length, model: a.model })
        return finish(sess, {
          ok: true,
          refused: !!a.refused,
          code: a.code || '',
          route: 'kb',
          text: a.text,
          citations: a.citations || [],
          model: a.model || '',
          plan: { tool: 'kb', query: q, why: 'retrieve-valid', coverage: r.coverage }
        })
      }
      // 上游抖动（LLM 网络/超时）不要继续往下走规划器：实测一次 DNS 失败会
      // 让「作答」和「规划」各烧一次模型，总耗时从 4s 涨到 33s，最后给的还是同一段内容。
      if (a && (a.code === 'UPSTREAM' || a.code === 'TIMEOUT')) {
        mark('kb-upstream', { code: a.code })
        return finish(sess, {
          ok: true, refused: false, code: a.code, route: 'retry',
          text: (deps.say && deps.say.timeout) || '网络有点慢，再试一次。', citations: []
        })
      }
      deps.log('kb answer failed', (a && a.code) || '')
    } else {
      mark('kb-miss', { reason: (r && r.reason) || '' })
    }
  }

  /* ---- 6 规划：意图不明 / 要方案 / 语料词不匹配 ---- */
  const p = await plan(q, sess, mem, deps, needPlan ? 'plan' : 'plain')
  mark('plan', { tool: p.tool || p.action, ok: p.ok })

  if (p.action === 'chat') {
    return finish(sess, { ok: true, refused: false, route: 'chat', text: p.text || SAY_MISS, citations: [] })
  }
  if (p.action === 'ask') {
    sess.pending = { q: q, t: Date.now(), n: 0 }
    return finish(sess, { ok: true, refused: false, route: 'ask', text: p.ask, citations: [], ask: p.ask })
  }

  if (p.tool === 'meal') {
    const mb = deps.meal ? deps.meal(mem) : null
    if (mb && mb.text) {
      mark('tool-meal', { target: mb.calc.target })
      return finish(sess, {
        ok: true, refused: false, route: 'meal', model: 'meal-template',
        text: mb.text, citations: mb.citations || [], calc: mb.calc,
        plan: { tool: 'meal', thought: p.thought }
      })
    }
    deps.log('meal tool miss（缺身高体重或食物库缺项），回落 kb')
  }

  if (p.tool === 'food') {
    const found = []
    p.args.items.forEach(function (x) {
      const hit = deps.parseFoods(x.name)
      if (hit && hit.length) found.push({ item: hit[0].item, grams: x.grams || hit[0].grams || 0 })
    })
    if (found.length) {
      const c = composeFoods(found, deps)
      mark('tool-food', { items: found.length })
      return finish(sess, {
        ok: true, refused: false, route: 'tool', text: c.text, citations: c.citations,
        model: 'agent-numeric', plan: { tool: 'food', args: p.args, thought: p.thought }
      })
    }
    deps.log('food tool miss', JSON.stringify(p.args).slice(0, 120))
  }

  // kb（含规划失败的默认回落）
  const r2 = await deps.ret(p.args.query || q, sess.turns)
  if (r2 && r2.ok && r2.valid && r2.hits && r2.hits.length) {
    const quota = await deps.quota()
    if (!quota) {
      mark('quota')
      return finish(sess, { ok: true, refused: true, code: 'QUOTA', route: 'quota', text: deps.say.quota, citations: [] })
    }
    const ids = r2.hits.map(function (h) { return h.chunkId })
    const a2 = await deps.ans(q, ids, sess.turns)
    if (a2 && a2.ok) {
      mark('tool-kb', { chunks: ids.length, model: a2.model })
      return finish(sess, {
        ok: true, refused: !!a2.refused, code: a2.code || '', route: 'tool',
        text: a2.text, citations: a2.citations || [], model: a2.model || '',
        plan: { tool: 'kb', query: p.args.query, thought: p.thought, coverage: r2.coverage }
      })
    }
  }

  mark('no-evidence', { reason: (r2 && r2.reason) || '' })
  return finish(sess, { ok: true, refused: true, code: 'NO_EVIDENCE', route: 'no-evidence', text: (deps.say && deps.say.noEvidence) || SAY_NO_KB, citations: [] })
}

module.exports = {
  run: run,
  // 下面这些导出只给单测用，生产路径只走 run
  extractMem: extractMem,
  memText: memText,
  parseJson: parseJson,
  composeFoods: composeFoods,
  clip: clip
}
