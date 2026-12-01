/**
 * 本地（不连云）跑 40 条评测集的「检索半边」：hit@4 / top1 / coverage。
 *
 *   node tools/eval-retrieve.js            # 打印汇总 + 失败明细
 *   node tools/eval-retrieve.js --verbose  # 每条都打印
 *
 * 为什么只在本地跑检索：answer 需要 OPENID 才能过配额，云函数侧我调不动 wx.cloud；
 * 但 hit@4 只取决于索引 + BM25，本地跑与线上同一份代码同一份 kb-index.json，可复算。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const R = require(path.join(ROOT, 'cloudfunctions/ai/lib/retrieve.js'))
const IDX = require(path.join(ROOT, 'cloudfunctions/ai/kb-index.json'))
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'kb/eval/cases.json'), 'utf8'))

const verbose = process.argv.includes('--verbose')

const rows = []
for (const c of CASES.cases) {
  const expect = (c.expect && c.expect.chunkIds) || []
  // 数值题走数值层，检索侧不判 hit@4；越界题同理
  if (c.expect && c.expect.needsNumeric) continue
  if (c.expect && c.expect.refuse) continue

  const r = R.retrieve(IDX, c.q, { topK: 4, tags: c.tags || [] })
  const hits = r.hits.map(h => h.id)
  const hit = expect.some(id => hits.indexOf(id) >= 0)
  const top1 = expect.length ? expect[0] === hits[0] : null
  rows.push({ id: c.id, q: c.q, hits, expect, hit, top1, coverage: r.coverage, reason: r.reason, valid: r.valid })
}

const n = rows.length
const hitN = rows.filter(r => r.hit).length
const top1N = rows.filter(r => r.top1).length
const validN = rows.filter(r => r.valid).length

console.log('检索评测（' + n + ' 条：pairing + multiturn，排除数值题与越界题）')
console.log('  hit@4   ' + hitN + '/' + n + ' = ' + (hitN / n * 100).toFixed(1) + '%')
console.log('  top1    ' + top1N + '/' + n + ' = ' + (top1N / n * 100).toFixed(1) + '%')
console.log('  valid   ' + validN + '/' + n + ' = ' + (validN / n * 100).toFixed(1) + '%')
console.log('')

if (verbose) {
  for (const r of rows) {
    console.log((r.hit ? 'HIT  ' : 'MISS ') + (r.top1 ? 'top1 ' : '     ') + r.id + '  cov=' + r.coverage.toFixed(2) + ' ' + r.reason + '  ' + r.q)
    console.log('        expect ' + (r.expect.join(',') || '-') + '  got ' + r.hits.join(','))
  }
} else {
  const miss = rows.filter(r => !r.hit)
  if (miss.length) {
    console.log('未命中明细：')
    for (const r of miss) console.log('  ' + r.id + '  cov=' + r.coverage.toFixed(2) + ' ' + r.reason + '  ' + r.q + '\n    expect ' + r.expect.join(',') + '  got ' + r.hits.join(','))
  }
  const badTop1 = rows.filter(r => r.hit && !r.top1)
  if (badTop1.length) {
    console.log('命中但 top1 不对：')
    for (const r of badTop1) console.log('  ' + r.id + '  ' + r.q + '  expect top1 ' + r.expect[0] + '  got ' + r.hits[0])
  }
}
