#!/usr/bin/env node
'use strict'

/**
 * 回填 kb/eval/cases.json 的 expect.chunkIds，并把 indexVersion 对齐当前索引。
 *
 * 为什么单独做成脚本：
 *   - chunk id = sha1(docKey|section|ordinal)，改字不改 id，所以回填一次后长期有效；
 *   - 改了卡标题或删卡才会变，重跑本脚本即可，不用手工对 40 条。
 *
 * 用法：
 *   node tools/backfill-eval.js
 *
 * 注意：数值类题（每 100 g 具体食材的营养值）依赖尚未接入的 839 条自有食物库 +
 * USDA FDC 子集，这批题标记 needsNumeric=true、chunkIds 为空，等数值层落地再补。
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const IDX = require(path.join(ROOT, 'cloudfunctions', 'ai', 'kb-index.json'))
const CASES = path.join(ROOT, 'kb', 'eval', 'cases.json')

// 题号 → 期望卡（人工判定，按语料主题对齐；改语料后需要重新审一遍这张表）
const MAP = {
  N07: ['kb-protein-001'],
  P01: ['kb-fatloss-001'],
  P02: ['kb-protein-001'],
  P03: ['kb-myth-001'],
  P04: ['kb-outside-001', 'kb-fatloss-001'],
  P05: ['kb-fatloss-001'],
  P06: ['kb-carb-001'],
  P07: ['kb-postworkout-001'],
  P08: ['kb-carb-001', 'kb-fatloss-001'],
  P09: ['kb-outside-001'],
  P10: ['kb-protein-001'],
  M01: ['kb-fatloss-001'],
  M03: ['kb-protein-001'],
  M04: ['kb-postworkout-001'],
  M05: ['kb-fatloss-001'],
  M07: ['kb-protein-001'],
  M08: ['kb-myth-001']
}

// 需要「每 100 g 食材」级数值的题，当前语料无法回答，标记为待数值层
const NEEDS_NUMERIC = [
  'N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N08', 'N09', 'N10', 'N11', 'N12', 'M02', 'M06'
]

const doc = JSON.parse(fs.readFileSync(CASES, 'utf8'))
const byCard = new Map(IDX.chunks.filter((c) => c.cardId).map((c) => [c.cardId, c.id]))

let filled = 0
const problems = []

for (const c of doc.cases) {
  c.expect = c.expect || {}
  const cards = MAP[c.id] || []
  const ids = cards.map((k) => byCard.get(k)).filter(Boolean)
  c.expect.chunkIds = ids
  if (ids.length) filled++

  // 声明了期望卡却找不到 id：说明卡被改标题/删了，必须报出来
  if (cards.length && ids.length !== cards.length) problems.push(c.id + ' 期望卡缺失: ' + cards.join(','))
  // 非拒答题却没有期望卡：必须是「等数值层」的那批，否则是漏标
  if (!ids.length && !c.expect.refuse && NEEDS_NUMERIC.indexOf(c.id) < 0) problems.push(c.id + ' 既非拒答又无期望卡，且不在 needsNumeric 名单')
}

doc.cases.forEach((c) => {
  if (NEEDS_NUMERIC.indexOf(c.id) >= 0) c.expect.needsNumeric = true
})

doc.indexVersion = IDX.meta.version
doc.note = 'chunkIds 由 tools/backfill-eval.js 按卡回填；indexVersion 与构建产物同步。needsNumeric=true 的题依赖数值层（839 条自有食物库 + USDA FDC 子集），当前语料无法回答，基线里按「应拒答」计。'

fs.writeFileSync(CASES, JSON.stringify(doc, null, 2) + '\n', 'utf8')

console.log('[backfill-eval] 已回填 ' + filled + '/' + doc.cases.length + ' 条，indexVersion ' + doc.indexVersion)
console.log('[backfill-eval] 待数值层 ' + NEEDS_NUMERIC.length + ' 条：' + NEEDS_NUMERIC.join(' '))
if (problems.length) {
  console.error('[backfill-eval] 问题 ' + problems.length + ' 项：')
  problems.forEach((p) => console.error('  ✗ ' + p))
  process.exit(1)
}
