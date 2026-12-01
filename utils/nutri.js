// 营养计算内核：一切以「每 100g 成分表」为基准，按克重换算
// 1 kcal = 4.184 kJ（通用换算系数，营养标签换算用）
var KJ_PER_KCAL = 4.184
function r1(n) { return Math.round(n * 10) / 10 }
function kcal(c, p, f) {
  return (Number(c) || 0) * 4 + (Number(p) || 0) * 4 + (Number(f) || 0) * 9
}
// 每 100g 热量(kcal)：预置食材带的是 USDA 直接给出的热量，优先用它；
// 其次按能量(kJ)折算；都没有才按三大营养素推算。
function kcalOf(per) {
  per = per || {}
  var kc = Number(per.kcal)
  if (kc > 0) return Math.round(kc)
  var kj = Number(per.kj)
  if (kj > 0) return Math.round(kj / KJ_PER_KCAL)
  return Math.round(kcal(per.c, per.p, per.f))
}
// 由三大营养素推算每 100g 能量(kJ)：内置食物没填能量时用于展示
function kjFromMacros(c, p, f) {
  return Math.round(kcal(c, p, f) * KJ_PER_KCAL)
}
// per: 每100g 的 {c,p,f,kj?}；g: 克重
function calc(per, g) {
  per = per || {}
  var k = (Number(g) || 0) / 100
  var c = r1((Number(per.c) || 0) * k)
  var p = r1((Number(per.p) || 0) * k)
  var f = r1((Number(per.f) || 0) * k)
  var out = { c: c, p: p, f: f, kcal: Math.round(kcalOf(per) * k) }
  var kj = Number(per.kj)
  if (kj > 0) out.kj = Math.round(kj * k)
  return out
}
function per100kcal(per) {
  return kcalOf(per)
}
/* ---------------- 每日目标 ---------------- */
// 目标热量：以 goal.kcal 为唯一口径；老数据没有 kcal 就用三大营养素算出来
function goalKcal(g) {
  g = g || {}
  var k = Number(g.kcal)
  if (isFinite(k) && k > 0) return Math.round(k)
  return Math.round(kcal(g.carb, g.pro, g.fat))
}
// 把目标热量 L 按原三项的「能量占比」拆回克数，再回补取整残差。
// 返回的 kcal 是三项实际达成的值，保证页面上的「碳×4＋蛋×4＋脂×9」与目标热量一致。
function rescaleGoal(g, L) {
  g = g || {}
  var c0 = Math.max(0, Number(g.carb) || 0)
  var p0 = Math.max(0, Number(g.pro) || 0)
  var f0 = Math.max(0, Number(g.fat) || 0)
  var target = Math.round(Number(L) || 0)
  var sum = c0 * 4 + p0 * 4 + f0 * 9
  if (!(target > 0)) return { carb: c0, pro: p0, fat: f0, kcal: Math.round(sum) || 0 }
  // 三项全空：用默认配比 194/124/70 的能量占比
  var ec = c0 * 4, ep = p0 * 4, ef = f0 * 9
  if (!(sum > 0)) {
    ec = 194 * 4; ep = 124 * 4; ef = 70 * 9
    sum = ec + ep + ef
  }
  var c = Math.max(0, Math.round(target * ec / sum / 4))
  var p = Math.max(0, Math.round(target * ep / sum / 4))
  var f = Math.max(0, Math.round(target * ef / sum / 9))
  // 回补取整残差：|残差| 每轮严格递减，最多几轮就收敛
  var diff = target - (c * 4 + p * 4 + f * 9)
  var guard = 0
  while (diff !== 0 && guard++ < 20) {
    if (diff > 0) {
      if (diff >= 9) f += 1
      else if (diff >= 4) { if (c >= p) c += 1; else p += 1 }
      else break                      // 差 1~3 kcal，4/9 的整数倍无法消除，接受
    } else {
      if (diff <= -9 && f > 0) f -= 1
      else if (diff <= -4 && (c > 0 || p > 0)) {
        if (c >= p && c > 0) c -= 1
        else if (p > 0) p -= 1
        else c -= 1
      } else break
    }
    diff = target - (c * 4 + p * 4 + f * 9)
  }
  // 残差只剩 ±1~3 时，用「脂肪与碳水互换」精确抹平（9 与 4 的整数组合），
  // 保证用户输入 2200，页面反算出来也是 2200。
  var d = target - (c * 4 + p * 4 + f * 9)
  var combos = {
    '1': [1, -2], '-1': [-1, 2],
    '2': [2, -4], '-2': [-2, 4],
    '3': [-1, 3], '-3': [1, -3]
  }
  var cb = combos[String(d)]
  if (cb) {
    var nf = f + cb[0]
    var nc = c + cb[1]
    if (nf >= 0 && nc >= 0) { f = nf; c = nc }
  }
  // 极小目标（如 1 kcal）取整后会全为 0，兜一个最小可行值，避免目标热量变成 0
  var totalKcal = c * 4 + p * 4 + f * 9
  if (totalKcal <= 0 && target > 0) {
    f = Math.max(1, Math.round(target / 9))
    totalKcal = f * 9
  }
  return { carb: c, pro: p, fat: f, kcal: totalKcal }
}
/* ---------------- 成分表文本解析 ---------------- */
// 常见微量元素词表（自由添加 + 识别都用它）
var EXTRA_WORDS = [
  '钠', '钾', '钙', '铁', '锌', '镁', '磷', '硒', '碘', '铜', '锰',
  '膳食纤维', '糖', '乳糖', '饱和脂肪', '反式脂肪', '胆固醇',
  '维生素A', '维生素C', '维生素D', '维生素E', '维生素B1', '维生素B2', '烟酸', '叶酸'
]
var UNIT_MAP = { '毫克': 'mg', '克': 'g', '微克': 'μg', 'ug': 'μg', 'mg': 'mg', 'g': 'g' }
// 把一条食物文本成分表解析成每100g数值
// 支持： "每100g：能量 268kJ 碳水化合物 25.9g 蛋白质 2.6g 脂肪 0.3g 钠 120mg"
function parseTable(text) {
  if (!text) return null
  var t = String(text)
  var res = { c: null, p: null, f: null, kj: null, extra: [] }
  // 「饱和脂肪 / 反式脂肪」里也含「脂肪」二字，先替掉，避免被当成总脂肪
  var base = t.replace(/饱和脂肪|反式脂肪酸|反式脂肪/g, '◇')

  // ========== 优化：能量多重单位容错匹配 ==========
  // 匹配规则：能量关键词 + 数字 + 可选单位
  // 千焦类单位：kj / 千焦 / 焦 / 无单位（默认按千焦处理，符合国内食品标签惯例）
  // 千卡类单位：kcal / 千卡 / 大卡 / cal
  var energyReg = /(?:能量|热量|energy)[^0-9]{0,8}([0-9]+(?:\.[0-9]+)?)\s*(kj|千焦|焦|kcal|千卡|大卡|cal)?/i
  var me = t.match(energyReg)
  if (me) {
    var num = parseFloat(me[1])
    var unit = (me[2] || '').toLowerCase()
    if (!isNaN(num) && num > 0) {
      // 千焦类：直接保存
      if (['kj', '千焦', '焦', ''].includes(unit)) {
        res.kj = Math.round(num)
      }
      // 千卡类：换算成千焦保存
      if (['kcal', '千卡', '大卡', 'cal'].includes(unit)) {
        res.kj = Math.round(num * KJ_PER_KCAL)
      }
    }
  }

  var cRe = /(?:碳水化合物|碳水|糖类|carbs?)[^0-9]{0,8}([0-9]+(?:\.[0-9]+)?)/i
  var pRe = /(?:蛋白质|蛋白|protein)[^0-9]{0,8}([0-9]+(?:\.[0-9]+)?)/i
  var fRe = /(?:脂肪|fat)[^0-9]{0,8}([0-9]+(?:\.[0-9]+)?)/i
  var m = base.match(cRe); if (m) res.c = parseFloat(m[1])
  m = base.match(pRe); if (m) res.p = parseFloat(m[1])
  m = base.match(fRe); if (m) res.f = parseFloat(m[1])

  // 微量元素：词 + 数字 + 单位（「糖类」不算糖）
  EXTRA_WORDS.forEach(function (w) {
    var pat = w === '糖' ? '糖(?!类)' : w
    var re = new RegExp(pat + '[^0-9]{0,6}([0-9]+(?:\\.[0-9]+)?)\\s*(mg|g|μg|ug|毫克|克|微克)', 'i')
    var mm = t.match(re)
    if (!mm) return
    var raw = mm[2].toLowerCase()
    res.extra.push({ n: w, v: String(parseFloat(mm[1])), u: UNIT_MAP[raw] || raw })
  })
  var got = res.c !== null || res.p !== null || res.f !== null || res.kj !== null || res.extra.length > 0
  if (!got) return null
  return res
}
/* ---------------- 身体指标与目标推算 ----------------
   活动系数 1.2/1.375/1.55/1.725/1.9 为行业通用值，原始出处待核；
   400kcal 缺口、蛋白 2.0g/kg、脂肪 0.8g/kg 来自产品需求指定。 */
var ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, veryActive: 1.9 }
var ACTIVITY_LABEL = {
  sedentary: '久坐（几乎不运动）',
  light: '轻度（每周 1-3 次）',
  moderate: '中度（每周 3-5 次）',
  active: '高度（每周 6-7 次）',
  veryActive: '极高（体力工作/一天两练）'
}
function numOrNull(v) {
  var n = Number(v)
  return (isFinite(n) && n > 0) ? n : null
}
// 性别归一：同时接受 male/female 与 男/女
function normGender(g) {
  var s = String(g || '').trim().toLowerCase()
  if (s === 'male' || s === 'm' || s === '男') return 'male'
  if (s === 'female' || s === 'f' || s === '女') return 'female'
  return ''
}
// BMI = 体重kg / 身高m²，保留 1 位小数
function calcBMI(weightKg, heightCm) {
  var w = numOrNull(weightKg), h = numOrNull(heightCm)
  if (!w || !h) return null
  var m = h / 100
  return r1(w / (m * m))
}
// 基础代谢（Mifflin-St Jeor）：男 10w+6.25h-5a+5；女 10w+6.25h-5a-161
// 资料缺任意一项或超出合理范围时返回 null，由调用方展示「补全资料」
function calcBMR(u) {
  u = u || {}
  var w = numOrNull(u.weight), h = numOrNull(u.height), a = numOrNull(u.age)
  var g = normGender(u.gender)
  if (!w || !h || !a || !g) return null
  if (h < 100 || h > 250 || w < 25 || w > 300 || a < 10 || a > 100) return null
  var base = 10 * w + 6.25 * h - 5 * a
  return Math.round(base + (g === 'male' ? 5 : -161))
}
// 每日总消耗 = 基础代谢 × 活动系数
function calcTDEE(u) {
  u = u || {}
  var bmr = calcBMR(u)
  var f = ACTIVITY[(u && u.activity) || '']
  if (!bmr || !f) return null
  return Math.round(bmr * f)
}
// 减脂目标 = 总消耗 - 400kcal，下限取基础代谢本身。
// 不能用 BMR×1.2 做下限：久坐用户的 TDEE 恰好等于 BMR×1.2，会把目标托回 TDEE，缺口变成 0。
function calcTarget(u, deficit) {
  var tdee = calcTDEE(u)
  var bmr = calcBMR(u)
  if (!tdee || !bmr) return null
  var cut = Number(deficit)
  if (!(cut > 0)) cut = 400
  var t = tdee - cut
  if (t < bmr) t = bmr
  return Math.round(t)
}
// 三大营养素：蛋白 2.0g/kg、脂肪 0.8g/kg、余量给碳水。
// 碳水算成负数时按「蛋白占 70% 能量、脂肪占 30%」重算并返回 warn，任何情况下不返回负数。
function calcMacro(kcalTarget, weightKg) {
  var kcal = Math.round(Number(kcalTarget) || 0)
  var w = numOrNull(weightKg)
  if (kcal <= 0 || !w) return null
  var pro = r1(w * 2.0)
  var fat = r1(w * 0.8)
  var carb = r1((kcal - pro * 4 - fat * 9) / 4)
  if (carb < 0) {
    pro = r1(kcal * 0.7 / 4)
    fat = r1(kcal * 0.3 / 9)
    return { carb: 0, pro: pro, fat: fat, kcal: Math.round(pro * 4 + fat * 9), warn: 'LOW_KCAL_REBALANCE' }
  }
  return { carb: carb, pro: pro, fat: fat, kcal: kcal, warn: '' }
}
// 一条餐食条目的实际摄入。条目字段就是 picker 写入的那套命名：
// c100/p100/f100/kj100 为每 100g 值，g 为克重
function calcFoodIntake(e) {
  e = e || {}
  return calc({ c: e.c100, p: e.p100, f: e.f100, kj: e.kj100 }, e.g)
}
// 成分表自检：能量与「碳水×4＋蛋白×4＋脂肪×9」偏差超过 10% 给警告（不阻断保存）。
// 基准优先用 kj/4.184，没有千焦才用 kcal 字段。
// 蔬菜饮料等三大营养素合计 <10g 的条目跳过，相对误差没有意义；
// 膳食纤维 ≥3g 时按纤维 2kcal/g 修正碳水，阈值放宽到 20%，避免把高纤维食物误判成错。
function validateFoodData(f) {
  f = f || {}
  var c = Number(f.c) || 0, p = Number(f.p) || 0, fat = Number(f.f) || 0
  var out = { level: 'ok', dev: 0, msg: '' }
  if (c < 0 || p < 0 || fat < 0) {
    out.level = 'warn'
    out.dev = 0
    out.msg = '营养素不能为负数'
    return out
  }
  if (c + p + fat < 10) return out
  var kj = Number(f.kj)
  var kc = Number(f.kcal)
  var declared = kj > 0 ? (kj / KJ_PER_KCAL) : (kc > 0 ? kc : 0)
  if (!(declared > 0)) return out
  var fiber = 0
  ;(f.extra || []).forEach(function (x) {
    if (x && String(x.n || '').indexOf('膳食纤维') >= 0) fiber = Number(x.v) || 0
  })
  var atw = 4 * c + 4 * p + 9 * fat
  var tol = 0.1
  if (fiber >= 3) {
    atw = 4 * Math.max(0, c - fiber) + 2 * fiber + 4 * p + 9 * fat
    tol = 0.2
  }
  var dev = Math.abs(atw - declared) / declared
  out.dev = Math.round(dev * 1000) / 10
  if (dev > tol) {
    out.level = 'warn'
    out.msg = '能量与三大营养素偏差 ' + out.dev + '%'
  }
  return out
}
module.exports = {
  r1: r1,
  kcal: kcal,
  kcalOf: kcalOf,
  kjFromMacros: kjFromMacros,
  calc: calc,
  per100kcal: per100kcal,
  goalKcal: goalKcal,
  rescaleGoal: rescaleGoal,
  parseTable: parseTable,
  EXTRA_WORDS: EXTRA_WORDS,
  ACTIVITY: ACTIVITY,
  ACTIVITY_LABEL: ACTIVITY_LABEL,
  normGender: normGender,
  calcBMI: calcBMI,
  calcBMR: calcBMR,
  calcTDEE: calcTDEE,
  calcTarget: calcTarget,
  calcMacro: calcMacro,
  calcFoodIntake: calcFoodIntake,
  validateFoodData: validateFoodData
}
