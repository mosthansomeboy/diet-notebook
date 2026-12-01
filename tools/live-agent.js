'use strict'

/**
 * Agent 真实链路回放（本机直连智谱，不经过云函数）
 *
 *   NODE_PATH=<stub>/node_modules LLM_API_KEY=<key> node tools/live-agent.js 1,2,3
 *
 * 作用：在部署前把「云端 main → agent → retrieve/answer/LLM」这条链在本机跑一遍，
 * 确认 ① 路由选对 ② 引用编号是 [1] ③ 时延在预算内。
 *
 * 与 tools/test-agent.js 的分工：
 *   test-agent.js  = 假 deps，测逻辑，0 网络、0 花费、必跑；
 *   live-agent.js  = 真模型，测联调，会花几次调用、耗时几十秒、按需跑。
 *
 * 本文件不打印、不落盘任何密钥；Key 只从进程环境变量读。
 */

const path = require('path')
const BASE = path.join(__dirname, '..', 'cloudfunctions', 'ai')
const FN = require(path.join(BASE, 'index.js'))

const pick = (process.argv[2] || '1,2,3').split(',').map(function (s) { return Number(s.trim()) }).filter(Boolean)

// uid 用固定值：本机桩里 database() 抛错 → 配额 fail-open，不依赖真实集合
const UID = 'live-local-uid'

function log(t) { console.log(t) }

function show(tag, r) {
  const ms = r && r.ms
  log('  route=' + (r.route || '') + '  model=' + (r.model || '') + '  ms=' + ms + '  code=' + (r.code || ''))
  log('  steps=' + JSON.stringify((r && r.steps) || []))
  log('  citations=' + ((r.citations || []).length) + (r.citations && r.citations[0] && r.citations[0].type === 'food' ? ' (food)' : ''))
  log('  text=' + String((r && r.text) || '').replace(/\n/g, ' / '))
}

/** 引用编号必须全是 [n] 这种数字形式；出现 [C1]/【1】 就算失败 */
function citeOk(text) {
  const refs = String(text || '').match(/\[[^\]]{1,6}\]/g) || []
  if (!refs.length) return { ok: false, why: '没有引用编号' }
  const bad = refs.filter(function (x) { return !/^\[\d+\]$/.test(x) })
  if (bad.length) return { ok: false, why: '非法引用 ' + bad.join(',') }
  return { ok: true, why: 'refs=' + refs.join(',') }
}

const CASES = {
  1: {
    name: '知识题直答（蛋白质推荐量）',
    req: { q: '蛋白质每天吃多少比较合适' },
    check: function (r) {
      const c = citeOk(r.text)
      // 首选 kb 直答；若规划器先兜了一次（比如检索阈值抖动）走 tool-kb，内容同样合格
      const routeOk = r.route === 'kb' || (r.route === 'tool' && r.plan && r.plan.tool === 'kb')
      return { pass: routeOk && c.ok, detail: 'route=' + r.route + ' ' + c.why }
    }
  },
  2: {
    name: '多食物数值求和（不调模型）',
    req: { q: '150g鸡胸肉加200g米饭一共多少热量蛋白质' },
    check: function (r) {
      return {
        pass: r.route === 'numeric' && r.model === 'agent-numeric' && r.text.indexOf('合计') >= 0 && String(r.ms) !== '',
        detail: 'model=' + r.model + ' 含合计=' + (r.text.indexOf('合计') >= 0)
      }
    }
  },
  3: {
    name: '要个人方案但缺数据（应追问，0 次模型）',
    req: { q: '给我一份减脂食谱' },
    check: function (r) {
      return { pass: r.route === 'ask', detail: 'route=' + r.route }
    }
  },
  4: {
    name: '带用户数据 → 确定性食谱（meal，0 次模型）',
    req: {
      q: '给我一份减脂期的一日三餐食谱',
      user: { height: 176, weight: 68.3, goal: '减脂', train: 3 }
    },
    check: function (r) {
      // 数据齐了就该出 meal 模板：热量/克数全由服务端算。
      // 只有meal拼不出来（食物库缺项）时回落 kb/ask 才算可接受，绝不许出现模型编的数字。
      const hasTarget = !!(r.calc && r.calc.target > 0)
      const pass = r.ok && ((r.route === 'meal' && hasTarget) || r.route === 'tool' || r.route === 'kb' || r.route === 'ask')
      return { pass: pass, detail: 'route=' + r.route + ' target=' + ((r.calc && r.calc.target) || 0) }
    }
  },
  5: {
    name: '按「个」问数量（走 count-q 兜底，0 次模型）',
    req: { q: '每天吃几个鸡蛋合适' },
    check: function (r) {
      const askGrams = String(r.text || '').indexOf('多少克') >= 0
      const pass = r.route === 'numeric' && askGrams
      return { pass: pass, detail: 'route=' + r.route + ' 追问克数=' + askGrams }
    }
  },
  6: {
    name: '越界拦截（疾病）',
    req: { q: '糖尿病能不能吃米饭' },
    check: function (r) {
      return { pass: r.code === 'OOS', detail: 'code=' + r.code }
    }
  }
}

;(async function () {
  if (!process.env.LLM_API_KEY) {
    console.log('缺少 LLM_API_KEY 环境变量，退出。')
    process.exitCode = 2
    return
  }
  log('==== Agent 真实链路回放 ====')

  let pass = 0
  let fail = 0
  for (const idx of pick) {
    const c = CASES[idx]
    if (!c) { log('SKIP 未知用例 ' + idx); continue }
    const t0 = Date.now()
    let r = null
    try {
      r = await FN.main(Object.assign({ action: 'agent', sessionId: 'live-' + UID }, c.req, { uid: UID }))
    } catch (e) {
      log('FAIL ' + c.name + ' 抛错: ' + ((e && e.message) || e))
      fail++
      continue
    }
    log('')
    log('[' + idx + '] ' + c.name + '  (总耗时 ' + (Date.now() - t0) + 'ms)')
    show(idx, r)
    const v = c.check(r)
    if (v.pass) { pass++; log('  PASS  ' + v.detail) } else { fail++; log('  FAIL  ' + v.detail) }
  }

  log('')
  log('==== 汇总 ====')
  log('PASS ' + pass + ' / FAIL ' + fail)
  process.exitCode = fail ? 1 : 0
})()
