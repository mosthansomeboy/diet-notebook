/**
 * 数值层构建脚本（零依赖）
 *
 *   node tools/build-foods.js            生成 cloudfunctions/ai/data/foods.json
 *   node tools/build-foods.js --report   只打印统计，不写盘
 *
 * 为什么要单独生成一份 JSON：
 *   本环境是文档型（NoSQL）后端，没有 PostgreSQL 实例，/v1/rdb/rest 返回
 *   「PG instance not found」。数值层改为随函数包分发，查询在内存里完成，
 *   没有网络往返，也没有建表/迁移的前置动作。
 *
 * 输出契约（与 actFood 的返回对齐）：
 *   { version, count, items: [{ id, name, aliases, cat, kcal, protein, carb, fat, fiber, source }] }
 *
 * 口径：
 *   - 固定 per100g（原表就是每 100g 可食部），不接受「每份」；
 *   - fiber 源数据没有 → 一律 null（未知 ≠ 0，前端据此显示「—」）；
 *   - 数值不做四舍五入改写，原样透传。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'utils', 'fooddb-cfcd.js')
const OUT_DIR = path.join(ROOT, 'cloudfunctions', 'ai', 'data')
const OUT = path.join(OUT_DIR, 'foods.json')
const DATA_TAG = 'foods-v1' // 源数据口径变化时必须改，否则 version 不变（与索引 build-kb 同理）

/** 从中文名里拆出别名：米饭（蒸）→ 米饭 / 蒸；甘薯（白心）（红皮山芋）→ 甘薯 / 白心 / 红皮山芋 */
function splitAliases(name) {
  const out = []
  const base = String(name).replace(/（[^）]*）/g, '').trim()
  if (base && base !== name) out.push(base)
  const inner = String(name).match(/（([^）]*)）/g) || []
  for (const raw of inner) {
    const t0 = raw.replace(/^（|）$/g, '').trim()
    // 括号里常是一串同义名：「鲑鱼（大马哈鱼、三文鱼）」「牛肉（瘦、fat3g）」
    // 必须按顿号/逗号再切，否则「三文鱼」不是独立别名，用户怎么问都命中不了
    for (const part of t0.split(/[、，,；;\s]+/)) {
      const t = part.trim()
      // 至少 2 字：单字别名（「蒸」「炼」）会把「蒸」这种查询直接落到某一条具体食物上
      if (t && t.length >= 2 && t !== name) out.push(t)
    }
  }
  // 去重 + 去掉与 base 重复的
  const seen = new Set()
  return out.filter(function (x) {
    if (!x || seen.has(x) || x === name) return false
    seen.add(x)
    return true
  })
}

/** 数值兜底：空串/undefined → null；0 保留（0 是有意义的数值） */
function num(v) {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return isFinite(n) ? n : null
}

function main() {
  if (!fs.existsSync(SRC)) {
    console.error('源数据不存在：' + SRC)
    process.exit(1)
  }
  const mod = require(SRC)
  if (!mod || typeof mod.build !== 'function') {
    console.error('utils/fooddb-cfcd.js 未导出 build()，契约变化，停止')
    process.exit(1)
  }

  const raw = mod.build()
  const errors = []
  const items = []
  const seenId = new Set()

  for (const r of raw) {
    if (!r || !r.name || !r.id) { errors.push('缺 name/id：' + JSON.stringify(r && r.name)); continue }
    if (seenId.has(r.id)) { errors.push('重复 id：' + r.id); continue }
    seenId.add(r.id)

    const item = {
      id: String(r.id),
      name: String(r.name),
      aliases: splitAliases(r.name),
      cat: r.cat || '其他',
      kcal: num(r.kcal),
      protein: num(r.p),
      carb: num(r.c),
      fat: num(r.f),
      fiber: null,          // 源表无膳食纤维列，必须显式 null
      source: r.src || 'CFCD'
    }
    // 硬校验：热量与三大营养素不能全空，否则这条记录无信息量
    if (item.kcal === null && item.protein === null && item.carb === null && item.fat === null) {
      errors.push('四项全空：' + item.name)
      continue
    }
    items.push(item)
  }

  if (errors.length) {
    console.error('校验失败 ' + errors.length + ' 条：')
    errors.slice(0, 20).forEach(function (e) { console.error('  - ' + e) })
    process.exit(1)
  }

  const payload = { count: items.length, tag: DATA_TAG, items: items }
  const version = crypto.createHash('sha1').update(JSON.stringify(payload) + DATA_TAG).digest('hex').slice(0, 12)

  const out = { version: version, count: items.length, items: items }
  const aliasNum = items.reduce(function (a, x) { return a + x.aliases.length }, 0)

  if (process.argv.indexOf('--report') >= 0) {
    console.log('count=' + items.length + ' aliases=' + aliasNum + ' version=' + version)
    return
  }

  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true })
  // 不缩进：这个文件随函数包上传，体积优先
  fs.writeFileSync(OUT, JSON.stringify(out), 'utf8')

  const kb = fs.statSync(OUT).size / 1024
  console.log('写出 ' + path.relative(ROOT, OUT))
  console.log('  count    ' + items.length)
  console.log('  aliases  ' + aliasNum)
  console.log('  version  ' + version)
  console.log('  size     ' + kb.toFixed(1) + ' KB')
}

main()
