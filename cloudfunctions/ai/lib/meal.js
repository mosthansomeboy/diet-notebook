'use strict'

/**
 * 确定性食谱生成器：只用算术 + 模板拼接，**不调模型**。
 *
 * 为什么不用 LLM 生成食谱：知识库里只有原理卡，没有现成食谱原文。实测让模型
 * 「基于原理推演一份食谱」会直接回「这个我暂时没有可靠依据」；退一步让它自由写，
 * 它又会自己编「一个鸡蛋约含 6-7 g 蛋白质」这类它算的数（违反本系统的数值契约）。
 * 所以改成：热量与克数由代码算、文字由模板拼，可复算、可单测、0 延迟、0 配额。
 *
 * 口径与假设（输出时必须明说，不许藏）：
 *   - 基础代谢用 Mifflin-St Jeor；性别未知按男性（女性公式常数 -161，会差约 166 kcal）
 *   - 年龄未知按 28 岁
 *   - 活动系数：sedentary 1.2 / light 1.375 / moderate 1.55 / heavy 1.725；
 *     没给活动量时按训练频次粗估（≥3 练按 1.45，否则 1.3），并在文本里标注“估算”
 *   - 蛋白质 g/kg：减脂 1.8、增肌 2.0、维持 1.6；脂肪固定 0.8 g/kg；碳水吃剩余热量
 *   - 三餐热量分配 30% / 40% / 30%
 *   - 所有食物数值来自 foods.json 的 per100g 值，不新增任何来源外数字
 */

/** 活动系数表 */
const ACT = { sedentary: 1.2, light: 1.375, moderate: 1.55, heavy: 1.725 }

/** 活动量中文标签，用于 memText 与输出 */
const ACT_LABEL = { sedentary: '久坐', light: '轻度活动', moderate: '中度活动', heavy: '重度活动' }

const AGE_DEFAULT = 28

/** 四舍五入到整数（热量、克数都用整数呈现，避免假精度） */
function r0(v) {
  return Math.round(Number(v) || 0)
}

/**
 * 基础代谢（Mifflin-St Jeor，男性式）
 * @param {number} height cm
 * @param {number} weight kg
 * @returns {number} kcal/日
 */
function bmrMale(height, weight) {
  return 10 * weight + 6.25 * height - 5 * AGE_DEFAULT + 5
}

/**
 * 算日消耗与目标热量、三大营养素目标。
 * @param {object} m 记忆 {height, weight, goal, train, activity}
 * @returns {{bmr:number, factor:number, factorLabel:string, tdee:number, target:number,
 *            protein:number, fat:number, carb:number, note:string}}
 */
function targets(m) {
  const h = Number(m.height) || 0
  const w = Number(m.weight) || 0
  const goal = m.goal || '维持'
  const bmr = bmrMale(h, w)

  let factor = ACT[m.activity]
  let factorLabel = ACT_LABEL[m.activity] || ''
  if (!factor) {
    const train = Number(m.train) || 0
    // 没给活动量时保守估：宁可低估消耗（缺口小一点），也不给一份热量虚高的方案
    factor = train >= 3 ? 1.375 : 1.2
    factorLabel = '活动量未给，按每周 ' + train + ' 练保守估算'
  }
  const tdee = bmr * factor

  let target = tdee
  if (goal === '减脂') target = tdee - 400
  else if (goal === '增肌') target = tdee + 300
  // 减脂下限：不要低于基础代谢的 1.1 倍，否则方案本身就不安全
  let note = ''
  const floor = bmr * 1.1
  if (target < floor) {
    target = floor
    note = '按 400 kcal 缺口会低于基础代谢的 1.1 倍，已上调到安全下限，缺口相应变小'
  }

  const pPerKg = goal === '减脂' ? 1.8 : (goal === '增肌' ? 2.0 : 1.6)
  const protein = w * pPerKg
  const fat = w * 0.8
  const carb = Math.max(0, (target - protein * 4 - fat * 9) / 4)

  return {
    bmr: r0(bmr), factor: factor, factorLabel: factorLabel, tdee: r0(tdee), target: r0(target),
    protein: r0(protein), fat: r0(fat), carb: r0(carb), note: note
  }
}

/**
 * 取食物 per100g 值。**按候选名依次试**：foods.json 里的正式名常带括号限定
 * （纯牛奶有「（全脂）」、西兰花有「（绿菜花）」），硬编码单一名字会整份方案拼不出来。
 * @param {function(string):object|null} look
 * @param {string[]} names 候选名，从常用到冷门
 * @returns {object|null} 找不到返回 null（调用方必须跳过，不许用常数顶替）
 */
function pick(look, names) {
  const list = Array.isArray(names) ? names : [names]
  for (const name of list) {
    const it = look ? look(name) : null
    if (it && Number(it.kcal) > 0) return it
  }
  return null
}

/**
 * 按克数取某个值的折算（保留一位小数）
 */
function at(field, grams) {
  const v = Number(field)
  if (!isFinite(v)) return 0
  return Math.round(v * grams / 100 * 10) / 10
}

/**
 * 拼一份三餐方案。
 * @param {object} m 记忆
 * @param {function(string):object|null} look 食物名 → per100g 条目
 * @returns {{text:string, calc:object, citations:Array}|null} 缺关键食物时返回 null（宁可答不上，也不编）
 */
function build(m, look) {
  const t = targets(m)
  const chicken = pick(look, ['鸡胸脯肉', '鸡胸肉'])
  const rice = pick(look, ['米饭（蒸）', '米饭'])
  const egg = pick(look, ['鸡蛋', '鸡蛋（煮）'])
  const milk = pick(look, ['纯牛奶（全脂）', '纯牛奶', '鲜牛奶（全脂）'])
  const oat = pick(look, ['燕麦', '燕麦片'])
  const beef = pick(look, ['牛肉（瘦、fat3g）', '牛肉（瘦）', '牛肉（里脊肉）（牛柳）'])
  const broccoli = pick(look, ['西兰花（绿菜花）', '西兰花'])
  // 缺主食/蛋白源就别硬拼，交回上层走“没有可靠依据”
  if (!rice || !chicken || !egg || !milk || !oat || !beef || !broccoli) return null

  const oilKcalPerG = 9 // 烹调油按 9 kcal/g 的通用换算，文本里会声明
  const used = {}

  /** 一趟三餐：先给固定项，再用蛋白食物补足蛋白，用主食补足热量 */
  const mealDefs = [
    {
      name: '早餐', share: 0.3,
      fixed: [{ it: egg, grams: 100, label: '鸡蛋 100 g（约 2 个）' },
        { it: milk, grams: 250, label: '纯牛奶 250 g' },
        { it: broccoli, grams: 100, label: '西兰花 100 g' }],
      proteinFood: null, staple: oat, oil: 5
    },
    {
      name: '午餐', share: 0.4,
      fixed: [{ it: broccoli, grams: 150, label: '西兰花 150 g' }],
      proteinFood: chicken, staple: rice, oil: 8
    },
    {
      name: '晚餐', share: 0.3,
      fixed: [{ it: broccoli, grams: 150, label: '西兰花 150 g' }],
      proteinFood: beef, staple: rice, oil: 7
    }
  ]

  const lines = []
  let sumKcal = 0
  let sumP = 0
  for (const d of mealDefs) {
    const kcalTarget = t.target * d.share
    const pTarget = t.protein * d.share
    let kcal = 0
    let protein = 0
    const parts = []

    for (const f of d.fixed) {
      kcal += at(f.it.kcal, f.grams)
      protein += at(f.it.protein, f.grams)
      parts.push(f.label)
      used[f.it.name] = f.it
    }
    kcal += oilKcalPerG * d.oil
    parts.push('烹调油 ' + d.oil + ' g')

    // 蛋白食物：补到本餐蛋白目标，克数取 10 g 整并夹在 40–250 g
    if (d.proteinFood) {
      const perP = Number(d.proteinFood.protein) / 100
      let g = perP > 0 ? (pTarget - protein) / perP : 0
      g = Math.min(250, Math.max(40, Math.round(g / 10) * 10))
      kcal += at(d.proteinFood.kcal, g)
      protein += at(d.proteinFood.protein, g)
      parts.push(d.proteinFood.name + ' ' + g + ' g')
      used[d.proteinFood.name] = d.proteinFood
    }

    // 主食：把剩余热量补上，克数取 10 g 整并夹在 0–300 g
    const perK = Number(d.staple.kcal) / 100
    let sg = perK > 0 ? (kcalTarget - kcal) / perK : 0
    sg = Math.min(300, Math.max(0, Math.round(sg / 10) * 10))
    if (sg > 0) {
      kcal += at(d.staple.kcal, sg)
      parts.push(d.staple.name + ' ' + sg + ' g')
      used[d.staple.name] = d.staple
    }

    sumKcal += kcal
    sumP += protein
    lines.push('· ' + d.name + '（约 ' + r0(kcal) + ' kcal / 蛋白 ' + r0(protein) + ' g）：' + parts.join(' + '))
  }

  // 加餐补齐：三餐的克数被 40–250 g / 0–300 g 夹住，蛋白与热量常差一小截。
  // 差多少补多少，不硬凑——补不上就如实写差多少，不假装达标。
  const gapP = t.protein - sumP
  if (gapP >= 8) {
    const perP = Number(egg.protein) / 100
    let g = perP > 0 ? Math.round(gapP / perP / 10) * 10 : 0
    g = Math.min(150, Math.max(50, g))
    if (g > 0) {
      const kcal = at(egg.kcal, g)
      sumKcal += kcal
      sumP += at(egg.protein, g)
      used[egg.name] = egg
      lines.push('· 加餐（约 ' + r0(kcal) + ' kcal / 蛋白 ' + r0(at(egg.protein, g)) + ' g）：鸡蛋 ' + g + ' g')
    }
  }
  const gapK = t.target - sumKcal
  if (gapK >= 100) {
    const fruit = pick(look, ['苹果', '香蕉', '橙子']) || oat
    const perK = Number(fruit.kcal) / 100
    let g = perK > 0 ? Math.round(gapK / perK / 10) * 10 : 0
    g = Math.min(300, Math.max(0, g))
    if (g >= 50) {
      const kcal = at(fruit.kcal, g)
      sumKcal += kcal
      sumP += at(fruit.protein, g)
      used[fruit.name] = fruit
      lines.push('· 加餐（约 ' + r0(kcal) + ' kcal）：' + fruit.name + ' ' + g + ' g（补足当日热量）')
    }
  }

  const sumDelta = r0(sumKcal - t.target)
  const deltaText = Math.abs(sumDelta) <= 60
    ? '与目标基本一致'
    : (sumDelta < 0 ? '比目标少约 ' + Math.abs(sumDelta) + ' kcal' : '比目标多约 ' + sumDelta + ' kcal')

  const head = '按你给的 ' + m.height + ' cm / ' + m.weight + ' kg / ' + (m.goal || '维持') +
    (m.train ? ' / 每周 ' + m.train + ' 练' : '') +
    ' 估算（性别未知按男性、年龄按 ' + AGE_DEFAULT + ' 岁；' + (t.factorLabel || '活动量按常规估算') + '）：'
  const body = [
    '基础代谢约 ' + t.bmr + ' kcal，日消耗约 ' + t.tdee + ' kcal，目标 ' + t.target + ' kcal；' +
    '蛋白 ' + t.protein + ' g、脂肪 ' + t.fat + ' g、碳水 ' + t.carb + ' g。' + (t.note ? '（' + t.note + '）' : ''),
    '',
    lines.join('\n'),
    '',
    '今天这套合计约 ' + r0(sumKcal) + ' kcal、蛋白 ' + r0(sumP) + ' g（' + deltaText + '）。主食可用红薯/玉米按热量等值替换，蛋白源可换鱼虾或豆腐。',
    '以上按每 100 g 可食部口径折算，烹调油按 9 kcal/g 计，做法不同会有差异。仅供参考，不能替代医生或营养师建议。'
  ].join('\n')

  const citations = Object.keys(used).map(function (name, i) {
    const it = used[name]
    return {
      n: i + 1, type: 'food', id: it.id || '', name: it.name, basis: 'per100g',
      per100g: { kcal: it.kcal, protein: it.protein, carb: it.carb, fat: it.fat }
    }
  })

  return { text: head + '\n' + body, calc: t, citations: citations }
}

/**
 * 记忆里是否够算方案：身高体重是硬门槛，目标缺省时按维持算但文本会写清楚
 * @param {object} m
 * @returns {{ok:boolean, missing:Array<string>}}
 */
function ready(m) {
  const missing = []
  if (!(Number(m.height) >= 120 && Number(m.height) <= 230)) missing.push('身高')
  if (!(Number(m.weight) >= 30 && Number(m.weight) <= 200)) missing.push('体重')
  return { ok: missing.length === 0, missing: missing }
}

module.exports = { build: build, targets: targets, ready: ready, ACT_LABEL: ACT_LABEL, ACT: ACT }
