'use strict'

/**
 * Agent 编排层离线单测（不连云、不花钱、可复算）
 *
 *   node tools/test-agent.js            跑全部用例
 *   node tools/test-agent.js --verbose  连每条返回的文本一起打
 *
 * 为什么要有这个文件：
 *   线上验证一次要部署 + 走一遍 LLM（十几秒、花钱、结果不可复现）；
 *   这里用假 deps 把「路由判定 / 工具选择 / 记忆 / 组装」全部打成可判真假的断言。
 *   注意：本文件测的是**逻辑**，不测模型质量；模型质量仍由 40 条评测集负责。
 */

const path = require('path')
const AG = require(path.join(__dirname, '..', 'cloudfunctions', 'ai', 'lib', 'agent.js'))

// index.js 需要 wx-server-sdk：走本机桩（database 抛错 → 配额 fail-open）
// 跑之前请设置：NODE_PATH 指向 stub/node_modules，或用 try 兜住
let IDX = null
try {
  IDX = require(path.join(__dirname, '..', 'cloudfunctions', 'ai', 'index.js'))
} catch (e) {
  console.log('[warn] 无法加载 index.js（缺 wx-server-sdk？）：' + ((e && e.message) || ''))
  console.log('       仅跑 agent.js 的纯逻辑用例；设置 NODE_PATH=<stub>/node_modules 可启用真实解析器用例')
}

const VERBOSE = process.argv.indexOf('--verbose') >= 0
let pass = 0
let fail = 0
const fails = []

function ok(name, cond, detail) {
  if (cond) {
    pass++
    console.log('PASS  ' + name)
  } else {
    fail++
    fails.push(name)
    console.log('FAIL  ' + name + (detail ? '\n      ' + detail : ''))
  }
}

function eq(name, a, b) {
  ok(name, a === b, 'expect=' + JSON.stringify(b) + ' got=' + JSON.stringify(a))
}

/* ---------------- 假依赖 ---------------- */

function scaleBy(v, grams) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  if (!isFinite(n)) return null
  return Math.round(n * grams / 100 * 10) / 10
}

function numText(v, unit) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!isFinite(n)) return ''
  const s = Math.abs(n - Math.round(n)) < 1e-9 ? String(Math.round(n)) : n.toFixed(1)
  return s + (unit || '')
}

function item(name, kcal, protein, carb, fat, fiber) {
  return { id: 'f-' + name, name: name, cat: '测试', kcal: kcal, protein: protein, carb: carb, fat: fat, fiber: fiber === undefined ? null : fiber, source: 'test' }
}

const chicken = item('鸡胸脯肉', 118, 24.6, 0.6, 1.9)
const rice = item('米饭（蒸）', 116, 2.6, 25.9, 0.3)

/**
 * 造一版 deps。opt 决定每一处行为，call 计数用来断言「有没有白烧 LLM」。
 * @param {object} opt
 */
function mkDeps(opt) {
  const o = opt || {}
  const calls = { llm: 0, ret: 0, ans: 0, quota: 0, save: 0 }
  const sess = o.session || { sid: 'sid-test', turns: [], summary: '', memory: {}, pending: null, db: true }
  const saved = []
  const deps = {
    llm: async function (msgs, ms) {
      calls.llm++
      if (o.llm) return o.llm(msgs, calls.llm)
      return '{"thought":"默认走知识库","action":"tool","tool":"kb","args":{"query":"蛋白质推荐量"}}'
    },
    oos: function (q) {
      return /(吃什么药|糖尿病|断食)/.test(q) ? '疾病' : ''
    },
    parseFoods: o.parseFoods || function () { return [] },
    num: o.num || function () { return null },
    numText: numText,
    scaleBy: scaleBy,
    ret: async function (q, history) {
      calls.ret++
      if (o.ret) return o.ret(q, history)
      return { ok: true, valid: true, coverage: 0.7, reason: 'OK', query: q, hits: [{ chunkId: '8b992677c2', doc: '蛋白质：推荐量、分配与来源', section: 'x' }] }
    },
    ans: async function (q, ids, history) {
      calls.ans++
      if (o.ans) return o.ans(q, ids, history)
      return { ok: true, refused: false, text: '轻体力活动成人男性每天约 65 g [1]。仅供参考，不能替代医生建议。', citations: [{ n: 1, chunkId: ids[0], cited: true }], model: 'glm-4.5-flash' }
    },
    quota: async function () { calls.quota++; return o.quota === undefined ? true : o.quota },
    sessionLoad: async function (uid, sid, fb) {
      if (o.loadHook) o.loadHook(sess)
      return sess
    },
    sessionSave: async function (uid, doc) { calls.save++; saved.push(JSON.parse(JSON.stringify(doc))) },
    user: o.user || null,
    plannerMs: 1000,
    // 食谱模板：默认不给（触发“缺能力就回落”），需要时由用例显式注入
    meal: o.meal || null,
    say: { noEvidence: 'NO_EVIDENCE_TXT', quota: 'QUOTA_TXT', timeout: 'TIMEOUT_TXT' },
    log: function () { if (VERBOSE) console.log('      [log] ' + Array.prototype.slice.call(arguments).join(' ')) }
  }
  return { deps: deps, calls: calls, sess: sess, saved: saved }
}

/* ---------------- 用例 ---------------- */

async function cases() {
  /* 1. 数值单食物：不调 LLM，走现成模板 */
  {
    const { deps, calls } = mkDeps({
      parseFoods: function () { return [{ item: chicken, key: '鸡胸肉', grams: 0 }] },
      num: function () { return { text: '「鸡胸脯肉」每 100 g 可食部含能量 118 kcal。[1]', citation: { n: 1, type: 'food', id: chicken.id } } }
    })
    const r = await AG.run({ q: '鸡胸肉多少热量', uid: 'u1', deps: deps })
    eq('1 数值单食物 route', r.route, 'numeric')
    eq('1 数值单食物 0 次 LLM', calls.llm, 0)
    eq('1 数值单食物 0 次配额', calls.quota, 0)
    ok('1 数值单食物 用现成模板', r.text.indexOf('每 100 g') >= 0, r.text)
    if (VERBOSE) console.log('      ' + r.text)
  }

  /* 2. 多食物求和（Agent 的核心增量能力） */
  {
    const { deps, calls } = mkDeps({
      parseFoods: function () {
        return [{ item: chicken, key: '鸡胸肉', grams: 150 }, { item: rice, key: '米饭', grams: 200 }]
      }
    })
    const r = await AG.run({ q: '150g鸡胸肉加200g米饭一共多少热量蛋白质', uid: 'u1', deps: deps })
    eq('2 多食物 route', r.route, 'numeric')
    eq('2 多食物 0 次 LLM', calls.llm, 0)
    eq('2 多食物 引用条数', r.citations.length, 2)
    ok('2 多食物 有合计行', r.text.indexOf('合计') >= 0, r.text)
    // 118*1.5 + 116*2 = 177 + 232 = 409
    ok('2 多食物 合计能量=409', r.text.indexOf('409') >= 0, r.text)
    ok('2 多食物 口径声明存在', r.text.indexOf('每 100 g 可食部口径') >= 0, r.text)
    if (VERBOSE) console.log('      ' + r.text.replace(/\n/g, ' / '))
  }

  /* 3. 越界拦截：不进工具、不调模型 */
  {
    const { deps, calls } = mkDeps({})
    const r = await AG.run({ q: '糖尿病能不能吃米饭', uid: 'u1', deps: deps })
    eq('3 越界 code', r.code, 'OOS')
    eq('3 越界 refused', r.refused, true)
    eq('3 越界 0 次 LLM', calls.llm, 0)
    eq('3 越界 steps', r.steps[0].route, 'oos')
  }

  /* 4. 要个人方案但缺数据：先追问，零 LLM */
  {
    const { deps, calls, saved } = mkDeps({})
    const r = await AG.run({ q: '给我一份减脂食谱', uid: 'u1', deps: deps })
    eq('4 缺数据 route', r.route, 'ask')
    eq('4 缺数据 0 次 LLM', calls.llm, 0)
    ok('4 缺数据 追问含身高体重', r.text.indexOf('身高') >= 0 && r.text.indexOf('体重') >= 0, r.text)
    eq('4 缺数据 落了 pending', (saved[0] && saved[0].pending && saved[0].pending.q) || '', '给我一份减脂食谱')
  }

  /* 5. 补数据接续：上一轮 pending + 这一轮给数据 → 自动续做 */
  {
    const session = { sid: 'sid-test', turns: [{ q: '给我一份减脂食谱', a: '要给你排具体方案…' }], summary: '', memory: {}, pending: { q: '给我一份减脂食谱', t: 1 }, db: true }
    const { deps, calls } = mkDeps({ session: session })
    const r = await AG.run({ q: '176/68.3，久坐，一周3练', uid: 'u1', deps: deps })
    ok('5 补数据 命中 resume', r.steps.some(function (s) { return s.route === 'resume' }), JSON.stringify(r.steps))
    eq('5 补数据 记忆身高', r.memory.height, 176)
    eq('5 补数据 记忆体重', r.memory.weight, 68.3)
    eq('5 补数据 记忆训练频次', r.memory.train, 3)
    ok('5 补数据 走了规划', r.steps.some(function (s) { return s.route === 'plan' }), JSON.stringify(r.steps))
    ok('5 补数据 有答复', String(r.text).length > 0, r.text)
    if (VERBOSE) console.log('      ' + JSON.stringify(r.steps))
  }

  /* 6. 知识题直答：检索自证有效 → 1 次 LLM，不经规划 */
  {
    const { deps, calls } = mkDeps({})
    const r = await AG.run({ q: '蛋白质每天吃多少比较合适', uid: 'u1', deps: deps })
    eq('6 知识直答 route', r.route, 'kb')
    // 本用例里作答的 LLM 发生在 deps.ans 内部（真实环境是 actAnswer 去调模型），所以这里断言 ans 被调一次
    eq('6 知识直答 作答 1 次', calls.ans, 1)
    eq('6 知识直答 配额次数=1', calls.quota, 1)
    ok('6 知识直答 带引用', r.citations.length === 1 && r.citations[0].citation === undefined, JSON.stringify(r.citations))
  }

  /* 7. 要方案且有数据 → 走规划，规划选 kb 并给改写 query */
  {
    const session = { sid: 'sid-test', turns: [], summary: '', memory: { height: 176, weight: 68.3, goal: '增肌', train: 3 }, pending: null, db: true }
    const { deps, calls } = mkDeps({
      session: session,
      llm: function () { return '```json\n{"thought":"问的是搭配原理","action":"tool","tool":"kb","args":{"query":"减脂期午餐搭配 热量密度"}}\n```' }
    })
    const r = await AG.run({ q: '减脂期午餐怎么搭配', uid: 'u1', deps: deps })
    eq('7 规划 route', r.route, 'tool')
    eq('7 规划 query 改写', r.plan.query, '减脂期午餐搭配 热量密度')
    eq('7 规划 规划 1 次 + 作答 1 次', calls.llm + '/' + calls.ans, '1/1')
  }

  /* 8. 规划输出非 JSON：不猜，回落检索；检索无效则拒答 */
  {
    const { deps } = mkDeps({
      llm: function () { return '这个问题我建议你去问问医生' },
      ret: function () { return { ok: true, valid: false, coverage: 0.1, reason: 'LOW_COVERAGE', hits: [] } }
    })
    const r = await AG.run({ q: '鸡蛋一天吃几个', uid: 'u1', deps: deps })
    eq('8 解析失败 code', r.code, 'NO_EVIDENCE')
    eq('8 解析失败 route', r.route, 'no-evidence')
    eq('8 解析失败 话术', r.text, 'NO_EVIDENCE_TXT')
  }

  /* 9. 规划选 food：模型给食物名，服务端自己查表（不让模型给数值） */
  {
    const { deps, calls } = mkDeps({
      session: { sid: 's', turns: [], summary: '', memory: {}, pending: null, db: true },
      // 这条必须先让检索失效，否则会走「知识直答」，规划器根本不上场
      ret: function () { return { ok: true, valid: false, coverage: 0.1, reason: 'LOW_COVERAGE', hits: [] } },
      llm: function () { return '{"action":"tool","tool":"food","args":{"items":[{"name":"鸡胸脯肉","grams":200}]}}' },
      parseFoods: function (s) {
        return s.indexOf('鸡胸') >= 0 ? [{ item: chicken, key: '鸡胸', grams: 0 }] : []
      }
    })
    const r = await AG.run({ q: '我的增肌餐里那种白肉，200g 大概多少蛋白', uid: 'u1', deps: deps })
    eq('9 food 工具 route', r.route, 'tool')
    eq('9 food 工具 model', r.model, 'agent-numeric')
    eq('9 food 工具 只有 1 次 LLM（规划）', calls.llm, 1)
    ok('9 food 工具 数值由服务端算出', r.text.indexOf('49.2') >= 0, r.text)
    if (VERBOSE) console.log('      ' + r.text.replace(/\n/g, ' / '))
  }

  /* 10. 配额用尽：refused + 固定话术，不产出半截答复 */
  {
    const { deps } = mkDeps({ quota: false })
    const r = await AG.run({ q: '蛋白质每天吃多少比较合适', uid: 'u1', deps: deps })
    eq('10 配额 code', r.code, 'QUOTA')
    eq('10 配额 话术', r.text, 'QUOTA_TXT')
  }

  /* 11. 空问题 */
  {
    const { deps } = mkDeps({})
    const r = await AG.run({ q: '   ', uid: 'u1', deps: deps })
    eq('11 空问题 code', r.code, 'BAD_REQUEST')
  }

  /* 12. 方案类请求：规划器即使给 food 也必须改判 kb（否则会答成一份营养合计） */
  {
    const { deps } = mkDeps({
      session: { sid: 's', turns: [], summary: '', memory: { height: 176, weight: 68.3, goal: '减脂' }, pending: null, db: true },
      llm: function () { return '{"action":"tool","tool":"food","args":{"items":[{"name":"鸡胸肉","grams":100}]}}' },
      parseFoods: function () { return [] }
    })
    const r = await AG.run({ q: '给我一份减脂食谱', uid: 'u1', deps: deps })
    ok('12 方案类禁 food 改走 kb', r.route === 'tool' && r.plan && r.plan.tool === 'kb', JSON.stringify(r.plan))
  }

  /* 14. pending 老化：挂 3 轮以上自动作废，避免十轮后突然接续旧任务 */
  {
    const session = { sid: 's', turns: [], summary: '', memory: { height: 176, weight: 68.3 }, pending: { q: '给我一份减脂食谱', t: 1, n: 3 }, db: true }
    const { deps, saved } = mkDeps({ session: session, parseFoods: function () { return [] } })
    const r = await AG.run({ q: '那晚餐吃什么好', uid: 'u1', deps: deps })
    eq('14 pending 过期不接续', (saved[0] && saved[0].pending && saved[0].pending.q) || '已清空', '已清空')
    ok('14 pending 过期正常作答', r.ok === true, JSON.stringify({ route: r.route, code: r.code }))
  }

  /* 16. 按「个」问数量：只给每 100 g，不替模型折算（不烧模型、不编数） */
  {
    const { deps, calls } = mkDeps({
      session: { sid: 's', turns: [], summary: '', memory: {}, pending: null, db: true },
      parseFoods: function () { return [{ key: '鸡蛋', grams: 0, item: item('鸡蛋', 139, 13.1, 2.4, 8.6) }] }
    })
    const r = await AG.run({ q: '每天吃几个鸡蛋合适', uid: 'u1', deps: deps })
    eq('17 个数题落 numeric', r.route, 'numeric')
    eq('17 个数题不调模型', calls.llm, 0)
    ok('17 个数题要求给克数', String(r.text).indexOf('多少克') >= 0, r.text)
  }

  /* 17. 上游抖动：作答失败就收口，不许再烧一次规划模型 */
  {
    const { deps, calls } = mkDeps({
      session: { sid: 's', turns: [], summary: '', memory: {}, pending: null, db: true },
      ans: function () { return { ok: false, code: 'UPSTREAM', message: '网络异常' } }
    })
    const r = await AG.run({ q: '蛋白质每天吃多少比较合适', uid: 'u1', deps: deps })
    eq('16 上游失败落 retry', r.route, 'retry')
    eq('16 上游失败不调规划', calls.llm, 0)
    ok('16 上游失败有话术', String(r.text || '').length > 0, r.text)
  }

  /* 18. 食谱模板本身（纯算术，不依赖模型） */
  {
    const ROOT = path.join(__dirname, '..', 'cloudfunctions', 'ai')
    const MEAL = require(path.join(ROOT, 'lib', 'meal.js'))
    const F = require(path.join(ROOT, 'data', 'foods.json'))
    const nm = new Map()
    for (const it of F.items) nm.set(it.name, it)
    const look = function (n) { return nm.get(n) || null }

    const r = MEAL.build({ height: 176, weight: 68.3, goal: '减脂', train: 3, activity: 'sedentary' }, look)
    ok('18 食谱能拼出来', !!(r && r.text), r ? 'ok' : 'null')
    if (r) {
      // 1648 = 10×68.3 + 6.25×176 − 5×28 + 5；1978 = 1648×1.2；1813 = 安全下限 1648×1.1
      eq('18 基础代谢', r.calc.bmr, 1648)
      eq('18 日消耗', r.calc.tdee, 1978)
      eq('18 目标热量取安全下限', r.calc.target, 1813)
      ok('18 三餐都在', ['早餐', '午餐', '晚餐'].every(function (k) { return r.text.indexOf(k) >= 0 }), r.text.slice(0, 60))
      ok('18 声明了口径假设', r.text.indexOf('性别未知按男性') >= 0 && r.text.indexOf('每 100 g') >= 0, '缺口径声明')
      ok('18 不给假精度', r.text.indexOf('合计约') >= 0, '缺合计')
    }

    eq('18 缺食物时返回 null', MEAL.build({ height: 176, weight: 68.3, goal: '减脂' }, function () { return null }), null)
    eq('18 ready 缺身高', MEAL.ready({ weight: 68 }).missing.join(','), '身高')
    eq('18 ready 齐全', MEAL.ready({ height: 176, weight: 68 }).ok, true)
  }

  /* 19. 要方案 + 数据齐全 + 有模板 → 走 meal，0 次 LLM */
  {
    const { deps, calls } = mkDeps({
      session: { sid: 's', turns: [], summary: '', memory: { height: 176, weight: 68.3, goal: '减脂', train: 3, activity: 'sedentary' }, pending: null, db: true },
      meal: function (m) {
        return { text: '按你给的 176 cm / 68.3 kg / 减脂 估算…早餐…午餐…晚餐…', calc: { target: 1813, protein: 123 }, citations: [] }
      }
    })
    const r = await AG.run({ q: '给我一份减脂食谱', uid: 'u1', deps: deps })
    eq('19 数据齐全走 meal', r.route, 'meal')
    eq('19 meal 0 次 LLM', calls.llm, 0)
    eq('19 meal 0 次检索', calls.ret, 0)
    ok('19 meal 带目标热量', !!(r.calc && r.calc.target === 1813), JSON.stringify(r.calc))

    // 不带「给我」也算：否则「减脂食谱怎么吃」会掉回 kb 被拒
    const r2 = await AG.run({ q: '减脂食谱怎么吃', uid: 'u1', deps: deps })
    eq('19 无「给我」也走 meal', r2.route, 'meal')
  }

  /* 20. 记忆抽取（正则部分，独立可测） */
  {
    // 目标只认「带主语/意图词」的说法：提请求不等于声明目标
    eq('15 目标 请求语不算', AG.extractMem('给我一份减脂食谱', {}).goal, '')
    eq('15 目标 想增肌算', AG.extractMem('想增肌', {}).goal, '增肌')
    eq('15 目标 明确声明', AG.extractMem('目标是减脂', {}).goal, '减脂')
    eq('15 目标 减脂期', AG.extractMem('现在处于减脂期', {}).goal, '减脂')
    // 活动量：实测用户明明写了「久坐」，规划器仍追问活动量——因为这个词没进记忆
    eq('15 活动量 久坐', AG.extractMem('我身高176，体重68.3kg，久坐，一周3练', {}).activity, 'sedentary')
    eq('15 活动量 中度', AG.extractMem('工作日中度活动', {}).activity, 'moderate')
    eq('15 活动量 没提', AG.extractMem('身高176 体重68', {}).activity, '')
    const m = AG.extractMem('我身高176，体重 68.3kg，想增肌，一周3练，不吃香菜，喜欢鸡胸肉', {})
    eq('15 记忆 身高', m.height, 176)
    eq('15 记忆 体重', m.weight, 68.3)
    eq('15 记忆 目标', m.goal, '增肌')
    eq('15 记忆 训练', m.train, 3)
    eq('15 记忆 忌口', m.avoid, '香菜')
    ok('15 记忆 偏好', m.like.indexOf('鸡胸肉') >= 0, m.like)

    const m2 = AG.extractMem('体重 140 斤，想减脂', {})
    eq('15 斤转公斤', m2.weight, 70)

    const m3 = AG.extractMem('身高 176 体重 68.3', {})
    eq('15 独立两字段', (m3.height || 0) + '/' + (m3.weight || 0), '176/68.3')
  }

  /* 13. JSON 抽取兜底 */
  {
    eq('13 围栏 json', (AG.parseJson('```json\n{"a":1}\n```') || {}).a, 1)
    eq('13 前后加话 json', (AG.parseJson('好的：{"a":2} 以上') || {}).a, 2)
    eq('13 多打右括号 json', (AG.parseJson('{"a":3}}}') || {}).a, 3)
    eq('13 纯文本 返回 null', AG.parseJson('抱歉'), null)
    eq('13 截断 json 返回 null', AG.parseJson('{"a":'), null)
  }
}

/* 14. 真实解析器（走 index.js 的 foodsInText，吃真实 foods.json） */
function casesRealParser() {
  if (!IDX || !IDX.__test) {
    console.log('SKIP  真实解析器用例（index.js 没加载成功）')
    return
  }
  const P = IDX.__test.foodsInText

  const a = P('150g鸡胸肉加200g米饭一共多少热量蛋白质')
  eq('14 解析器 命中条数', a.length, 2, JSON.stringify(a.map(function (x) { return x.key + ':' + x.grams })))
  eq('14 解析器 首项克数', a[0] && a[0].grams, 150)
  eq('14 解析器 次项克数', a[1] && a[1].grams, 200)
  ok('14 解析器 首项是鸡胸', a[0] && a[0].item.name.indexOf('鸡胸') >= 0, a[0] && a[0].item.name)

  const b = P('鸡胸肉100克、米饭250克、西兰花200克各多少卡')
  eq('14 解析器 三项', b.length, 3, JSON.stringify(b.map(function (x) { return x.key + ':' + x.grams })))

  const c = P('全脂牛奶250毫升多少热量')
  ok('14 解析器 不把毫升当克', c.length === 1 && c[0].grams === 0, JSON.stringify(c))

  const d = P('牛奶（全脂）100g')
  ok('14 解析器 括号名可命中', d.length === 1, JSON.stringify(d))

  const e = P('今天天气不错')
  eq('14 解析器 无食物返回空', e.length, 0)
}

/* ---------------- 跑 ---------------- */

;(async function () {
  console.log('==== Agent 离线单测 ====')
  try {
    await cases()
  } catch (e) {
    fail++
    fails.push('用例执行抛错')
    console.log('FAIL  用例执行抛错：' + ((e && e.stack) || e))
  }
  try {
    casesRealParser()
  } catch (e) {
    fail++
    console.log('FAIL  解析器用例抛错：' + ((e && e.message) || e))
  }

  console.log('')
  console.log('==== 汇总 ====')
  console.log('PASS ' + pass + ' / FAIL ' + fail + '  (共 ' + (pass + fail) + ')')
  if (fail) console.log('FAILS: ' + fails.join(' | '))
  process.exitCode = fail ? 1 : 0
})()
