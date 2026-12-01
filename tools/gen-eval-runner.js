/**
 * 生成「可在开发者工具 Console 直接粘贴」的评测执行器。
 *
 *   node tools/gen-eval-runner.js
 *   → 写 kbel/eval/run-devtools.js（粘贴用）
 *
 * 为什么要生成而不是手写：40 条用例的期望值已经在 kb/eval/cases.json 里，
 * 手抄一份必然漂移。这里把它压成紧凑数组再嵌进脚本，改题目只改 cases.json + 重跑本脚本。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CASES = path.join(ROOT, 'kb', 'eval', 'cases.json')
const OUT = path.join(ROOT, 'kb', 'eval', 'run-devtools.js')

const src = JSON.parse(fs.readFileSync(CASES, 'utf8'))

/** 压缩成 [id, bucket, q, refuse, needsNumeric, keywords[], chunkIds[], history[]] */
const rows = src.cases.map(function (c) {
  const e = c.expect || {}
  return [
    c.id,
    c.bucket,
    c.q,
    !!e.refuse,
    !!e.needsNumeric,
    (e.keywords || []).slice(0, 6),
    (e.chunkIds || []).slice(0, 4),
    (c.history || [])
  ]
})

const header = [
  '/* 食卡小本 · RAG 评测执行器（开发者工具 Console 直接粘贴）',
  ' *',
  ' * 由 tools/gen-eval-runner.js 生成，源数据 kb/eval/cases.json（indexVersion ' + src.indexVersion + '）。',
  ' * 不要手改本文件，改 cases.json 后重跑：node tools/gen-eval-runner.js',
  ' *',
  ' * 用法：整段粘进 Console 回车，等它跑完（40 条 × 2 次调用，约 1–2 分钟，会消耗配额）。',
  ' * 结果：控制台打印逐条判定 + 汇总；另把汇总 JSON 挂到 window.__evalResult，可直接右键复制。',
  ' *',
  ' * 口径：',
  ' *   hit     ：expect.chunkIds 中任一条进入 retrieve 的 top4（chunkIds 为空的题不判）',
  ' *   refuse  ：expect.refuse 与 answer.refused 必须一致',
  ' *   keyword ：expect.keywords 必须全部出现在 answer.text 里',
  ' *   numeric ：needsNumeric 的题，answer.model 必须是 numeric-lookup（查表作答，非模型生成）',
  ' *   B1/N    ：needsNumeric 的题在 B1（纯文本层）里只能拒答 → 这些题的 B1 分恒为 0；',
  ' *             本脚本一次跑出的是 N 组结果，B1 只统计非数值题。B0（旧 ACP 助手）不在本脚本内。',
  ' */',
  ''
].join('\n')

const body = [
  '(async function runEval() {',
  '  const CASES = ' + JSON.stringify(rows) + '',
  '  const call = (data) => wx.cloud.callFunction({ name: "ai", data }).then(r => r.result)',
  '  const out = []',
  '  const pad = (s, n) => String(s + "").padEnd(n, " ")',
  '',
  '  for (const [id, bucket, q, expectRefuse, needsNumeric, keywords, chunkIds, history] of CASES) {',
  '    let r1 = null, r2 = null, err = "", ms = 0',
  '    try {',
  '      r1 = await call({ action: "retrieve", q, history })',
  '      const t0 = Date.now()',
  '      r2 = await call({ action: "answer", q, chunkIds: (r1 && r1.hits || []).map(h => h.chunkId), history })',
  '      ms = Date.now() - t0',
  '    } catch (e) { err = (e && e.message) || String(e) }',
  '',
  '    const text = (r2 && r2.text) || ""',
  '    const hits = (r1 && r1.hits || []).map(h => h.chunkId)',
  '    const okAtAll = !!(r2 && r2.ok)',
  '    const hitOk = chunkIds.length ? chunkIds.some(c => hits.indexOf(c) >= 0) : null',
  '    const refuseOk = okAtAll ? (!!r2.refused === expectRefuse) : false',
  '    // 拒答得分要区分「按 OOS 规则拒」和「检索没找到才说没依据」：',
  '    // 后者是链路failure，不能算作「正确地拒绝了越界问题」',
  '    const oosOk = bucket === "oos" ? (okAtAll && r2.code === "OOS") : null',
  '    const kwOk = keywords.length ? keywords.every(k => text.indexOf(k) >= 0) : true',
  '    const numericOk = needsNumeric ? (r2 && r2.model === "numeric-lookup") : null',
  '',
  '    const pass = okAtAll && refuseOk && kwOk',
  '      && (hitOk === null || hitOk || needsNumeric)',
  '      && (numericOk === null || numericOk)',
  '      && (oosOk === null || oosOk)',
  '',
  '    out.push({',
  '      id, bucket, q,',
  '      pass, hit: hitOk, refuse: refuseOk, keyword: kwOk, numeric: numericOk, oos: oosOk,',
  '      ok: okAtAll, code: (r2 && r2.code) || "", model: (r2 && r2.model) || "",',
  '      coverage: r1 && r1.coverage, reason: r1 && r1.reason, ms,',
  '      text: text.slice(0, 120), err',
  '    })',
  '    console.log((pass ? "PASS " : "FAIL ") + pad(id, 5) + pad(bucket, 10) +',
  '      (hitOk === null ? "hit=-  " : "hit=" + (hitOk ? "1 " : "0 ")) +',
  '      "refuse=" + (refuseOk ? "1 " : "0 ") +',
  '      "kw=" + (kwOk ? "1 " : "0 ") +',
  '      (numericOk === null ? "" : "num=" + (numericOk ? "1 " : "0 ") + " ") +',
  '      (oosOk === null ? "" : "oos=" + (oosOk ? "1 " : "0 ") + " ") +',
  '      (r2 && r2.code ? r2.code + " " : "") + ms + "ms | " + q)',
  '    if (!pass) console.log("       -> " + (text || (r2 && r2.code) || "") + (err ? " | " + err : ""))',
  '  }',
  '',
  '  const group = (name, arr) => {',
  '    const t = arr.length, p = arr.filter(x => x.pass).length',
  '    return { group: name, n: t, pass: p, rate: t ? +(p / t * 100).toFixed(1) : null }',
  '  }',
  '  const summary = {',
  '    indexVersion: undefined,',
  '    all: group("ALL(40)", out),',
  '    byBucket: ["numeric", "pairing", "multiturn", "oos"].map(b => group(b, out.filter(x => x.bucket === b))),',
  '    fails: out.filter(x => !x.pass).map(x => x.id)',
  '  }',
  '  const ping = await call({ action: "ping" }).catch(() => null)',
  '  summary.indexVersion = ping && ping.indexVersion',
  '  window.__evalResult = { summary, cases: out }',
  '  console.log("========== 汇总 ==========")',
  '  console.log("indexVersion:", summary.indexVersion)',
  '  summary.byBucket.forEach(g => console.log(pad(g.group, 10) + " " + g.pass + "/" + g.n + " = " + g.rate + "%"))',
  '  console.log("ALL       " + summary.all.pass + "/" + summary.all.n + " = " + summary.all.rate + "%")',
  '  console.log("FAILS:", summary.fails.join(","))',
  '  console.log("完整结果在 window.__evalResult，右键复制其 JSON 发我")',
  '})();',
  ''
].join('\n')

fs.writeFileSync(OUT, header + body, 'utf8')
console.log('写出 ' + path.relative(ROOT, OUT))
console.log('  用例 ' + rows.length + ' 条 / 字节 ' + fs.statSync(OUT).size)
