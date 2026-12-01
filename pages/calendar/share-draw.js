/**
 * 当日记录分享卡绘制模块（V3.1 热量圆环版）
 * --------------------------------------------
 * 单一来源：pages/calendar/calendar.js 与 ui-proto/share-card/canvas-verify.html
 * 共用同一份绘制与高度计算逻辑，避免两处实现漂移。
 *
 * 坐标系：750 宽逻辑像素，高度随内容自适应。
 *
 * 数据契约（d）：
 *   date            'YYYY-MM-DD'
 *   dateText        { main: '11月4日 · 星期三', year: '2026' }
 *   kcal / kcalGoal 当日摄入与目标（kcalGoal <= 0 表示未设目标）
 *   c / p / f       三大营养素已摄入（g）
 *   gCarb/gPro/gFat 三大营养素目标（g，<=0 表示未设，圆环只画轨道）
 *   meals           [{ type, list: [{ name, g, k }] }]
 *   weather/mood    预留字段（字符串，空则对应胶囊不绘制）
 *
 * 缺失策略：所有可选字段缺失时整块收缩，不留空白占位。
 * 高度同步：calcShareHeight 与 drawShareCard 共用 heroH 等布局函数，
 * drawShareCard 结束时返回最终 y，调用方可断言与 calcShareHeight 一致。
 */
// 环境自适应引入：小程序走 CommonJS；浏览器验证稿注入 window.__dateUtil / window.__shareConfig
var IS_NODE = typeof require === 'function' && typeof module !== 'undefined' && module.exports
var D = IS_NODE ? require('../../utils/date.js') : window.__dateUtil
var shareCfg = IS_NODE ? require('./share-config.js') : window.__shareConfig

var SHARE_W = 750

/* ================= 通用绘制工具 ================= */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

// 文本超宽时截断并追加省略号（canvas 不自动换行，防出界）
function truncateText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text
  var ell = '…'
  var s = text
  while (s.length > 1 && ctx.measureText(s + ell).width > maxW) {
    s = s.slice(0, -1)
  }
  return s + ell
}

// 圆环：轨道 + 进度弧（顶部 -90° 起始，圆角端帽；pct 钳制 0~100）
function drawRing(ctx, cx, cy, r, strokeW, pct, stroke, track, shadowColor) {
  ctx.save()
  ctx.lineCap = 'round'
  if (track) {
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.strokeStyle = track
    ctx.lineWidth = strokeW
    ctx.stroke()
  }
  if (pct > 0 && stroke) {
    if (shadowColor) {
      ctx.shadowColor = shadowColor
      ctx.shadowBlur = strokeW * 0.6
      ctx.shadowOffsetY = strokeW * 0.2
    }
    ctx.beginPath()
    if (pct >= 100) {
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
    } else {
      ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + pct / 100 * Math.PI * 2)
    }
    ctx.strokeStyle = stroke
    ctx.lineWidth = strokeW
    ctx.stroke()
  }
  ctx.restore()
}

// 品牌刀叉图标（与 UI 内 SVG 一致的简化路径）
function drawFork(ctx, x, y, w, color) {
  var s = w / 24
  ctx.save()
  ctx.strokeStyle = color || '#FFFFFF'
  ctx.lineWidth = 2.4
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(x + 6.5 * s, y + 3 * s)
  ctx.quadraticCurveTo(x + 4.4 * s, y + 8 * s, x + 5.7 * s, y + 11.5 * s)
  ctx.lineTo(x + 6.7 * s, y + 13.5 * s)
  ctx.lineTo(x + 6.7 * s, y + 21 * s)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x + 10 * s, y + 3 * s)
  ctx.lineTo(x + 10 * s, y + 13.5 * s)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x + 14.5 * s, y + 3 * s)
  ctx.lineTo(x + 14.5 * s, y + 13.5 * s)
  ctx.moveTo(x + 19 * s, y + 3 * s)
  ctx.lineTo(x + 19 * s, y + 13.5 * s)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x + 10 * s, y + 8.5 * s)
  ctx.lineTo(x + 19 * s, y + 8.5 * s)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x + 14.5 * s, y + 12.8 * s)
  ctx.quadraticCurveTo(x + 16.4 * s, y + 15.6 * s, x + 17.5 * s, y + 15.8 * s)
  ctx.lineTo(x + 17.5 * s, y + 21 * s)
  ctx.stroke()
  ctx.restore()
}

// 天气图标（太阳：圆 + 8 向光线）
function drawSun(ctx, x, y, s, color) {
  var cx = x + s / 2
  var cy = y + s / 2
  var r = s * 0.19
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1.5, s * 0.085)
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()
  for (var i = 0; i < 8; i++) {
    var a = i * Math.PI / 4
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a) * r * 1.75, cy + Math.sin(a) * r * 1.75)
    ctx.lineTo(cx + Math.cos(a) * r * 2.35, cy + Math.sin(a) * r * 2.35)
    ctx.stroke()
  }
  ctx.restore()
}

// 心情图标（笑脸：圆 + 下弯嘴 + 双眼）
function drawMood(ctx, x, y, s, color) {
  var cx = x + s / 2
  var cy = y + s / 2
  var r = s * 0.42
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1.5, s * 0.085)
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy + r * 0.15, r * 0.52, Math.PI * 0.2, Math.PI * 0.8)
  ctx.stroke()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(cx - r * 0.38, cy - r * 0.22, Math.max(1, s * 0.045), 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.arc(cx + r * 0.38, cy - r * 0.22, Math.max(1, s * 0.045), 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/* ================= 布局计算（calcShareHeight 与 drawShareCard 共用） ================= */

function shareDateText(date) {
  var p = String(date).split('-')
  return { main: (+p[1]) + '月' + (+p[2]) + '日 · ' + D.dowName(date), year: p[0] }
}

// hero 左列高度（天气/心情胶囊行缺失时整行收缩）
function heroLeftH(d, c) {
  var h = c.eyebrowLH + c.dateGap1 + c.dateLH
  if (d.weather || d.mood) h += c.chipsGap + c.chipH
  h += c.goalGap + c.goalPillH
  return h
}

function heroBodyH(d, c) {
  return Math.max(heroLeftH(d, c), c.ringD)
}

function heroH(d, c) {
  return c.heroPadTop + c.logoSize + c.heroGap + heroBodyH(d, c) + c.heroPadBottom
}

function calcShareHeight(d, c) {
  var cfg = c || shareCfg.DEFAULT_SHARE_CFG
  var h = heroH(d, cfg)
    + cfg.nutMargin + cfg.nutH
    + cfg.divMarginTop + cfg.divMarginBottom // 分隔线骑线绘制、不占高度，故不计 divLine/footLine
  var ms = d.meals || []
  if (!ms.length) {
    h += cfg.mealPadTop + cfg.mealHeadH + cfg.mealPadBottom
  } else {
    ms.forEach(function (m, i) {
      if (i > 0) h += cfg.mealLine
      h += cfg.mealPadTop + cfg.mealHeadH + (m.list ? m.list.length : 0) * cfg.foodRowH + cfg.mealPadBottom
    })
  }
  h += cfg.footMargin + cfg.footPadTop + cfg.footRowH + cfg.padBottom
  return Math.ceil(h)
}

/* ================= 主绘制流程 ================= */

function drawShareCard(ctx, d, H, c) {
  var cfg = c || shareCfg.DEFAULT_SHARE_CFG
  var W = SHARE_W
  var x = cfg.padX
  var y = 0

  // 白底
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, W, H)

  /* ---------- Hero 渐变横幅 ---------- */
  var hh = heroH(d, cfg)
  var hg = ctx.createLinearGradient(0, 0, W, hh)
  hg.addColorStop(0, cfg.heroGradA)
  hg.addColorStop(1, cfg.heroGradB)
  ctx.fillStyle = hg
  ctx.fillRect(0, 0, W, hh)

  // 品牌行：白色半透明圆角 logo + 品牌名 + 右侧描边胶囊
  var by = cfg.heroPadTop
  ctx.fillStyle = 'rgba(255,255,255,0.22)'
  roundRect(ctx, x, by, cfg.logoSize, cfg.logoSize, cfg.logoRadius)
  ctx.fill()
  drawFork(ctx, x + cfg.logoSize * 0.22, by + cfg.logoSize * 0.22, cfg.logoSize * 0.56, cfg.heroWhite)
  ctx.fillStyle = cfg.heroWhite
  ctx.font = 'bold ' + cfg.brandFont + 'px sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillText(cfg.brandName, x + cfg.logoSize + cfg.logoGap, by + cfg.logoSize / 2)
  if (cfg.showHeroTag) {
    ctx.font = '500 ' + cfg.tagFont + 'px sans-serif'
    var tagW = ctx.measureText(cfg.heroTagText).width + cfg.tagPadX * 2
    var tagX = W - cfg.padX - tagW
    var tagY = by + (cfg.logoSize - cfg.tagH) / 2
    ctx.strokeStyle = cfg.heroTagBorder
    ctx.lineWidth = 2
    roundRect(ctx, tagX, tagY, tagW, cfg.tagH, cfg.tagH / 2)
    ctx.stroke()
    ctx.fillStyle = cfg.heroText
    ctx.fillText(cfg.heroTagText, tagX + cfg.tagPadX, tagY + cfg.tagH / 2)
  }

  // 主体：左列（标题/日期/胶囊/目标行） + 右侧热量大圆环
  var bodyY = cfg.heroPadTop + cfg.logoSize + cfg.heroGap
  var bodyH = heroBodyH(d, cfg)

  // 眉题
  ctx.fillStyle = cfg.heroText2
  ctx.font = '600 ' + cfg.eyebrowFont + 'px sans-serif'
  ctx.fillText(cfg.heroEyebrow, x, bodyY + cfg.eyebrowLH / 2)

  // 日期
  var dateMid = bodyY + cfg.eyebrowLH + cfg.dateGap1 + cfg.dateLH / 2
  ctx.fillStyle = cfg.heroWhite
  ctx.font = 'bold ' + cfg.dateFont + 'px sans-serif'
  var dMainW = ctx.measureText(d.dateText.main).width
  ctx.fillText(d.dateText.main, x, dateMid)
  if (cfg.showDateYear && d.dateText.year) {
    ctx.fillStyle = cfg.heroText2
    ctx.font = '300 ' + cfg.dateYearFont + 'px sans-serif'
    ctx.fillText(d.dateText.year, x + dMainW + cfg.dateYearGap, dateMid)
  }

  // 天气 / 心情胶囊（缺省整行收缩）
  var hasChips = !!(d.weather || d.mood)
  if (hasChips) {
    var chipTop = bodyY + cfg.eyebrowLH + cfg.dateGap1 + cfg.dateLH + cfg.chipsGap
    var chipMid = chipTop + cfg.chipH / 2
    var chipX = x
    var chips = []
    if (d.weather) chips.push({ text: d.weather, icon: 'sun' })
    if (d.mood) chips.push({ text: d.mood, icon: 'mood' })
    chips.forEach(function (ch) {
      ctx.font = '500 ' + cfg.chipFont + 'px sans-serif'
      var tw = ctx.measureText(ch.text).width
      var cw = cfg.chipIcon + 6 + tw + cfg.chipPadX * 2
      ctx.fillStyle = cfg.heroChipBg
      roundRect(ctx, chipX, chipTop, cw, cfg.chipH, cfg.chipH / 2)
      ctx.fill()
      var iconX = chipX + cfg.chipPadX
      var iconY = chipMid - cfg.chipIcon / 2
      if (ch.icon === 'sun') drawSun(ctx, iconX, iconY, cfg.chipIcon, cfg.heroWhite)
      else drawMood(ctx, iconX, iconY, cfg.chipIcon, cfg.heroWhite)
      ctx.fillStyle = cfg.heroWhite
      ctx.fillText(ch.text, iconX + cfg.chipIcon + 6, chipMid)
      chipX += cw + cfg.chipGap
    })
  }

  // 目标行：目标文字 + 白底剩余/已超胶囊
  var goalTop = bodyY + cfg.eyebrowLH + cfg.dateGap1 + cfg.dateLH
    + (hasChips ? cfg.chipsGap + cfg.chipH : 0) + cfg.goalGap
  var goalMid = goalTop + cfg.goalPillH / 2
  var gx = x
  if (d.kcalGoal > 0) {
    ctx.font = '400 ' + cfg.goalFont + 'px sans-serif'
    var gt1 = '目标 '
    var gt3 = ' ' + cfg.kcalSuffix
    var gt2 = String(d.kcalGoal)
    var gw1 = ctx.measureText(gt1).width
    var gw3 = ctx.measureText(gt3).width
    ctx.fillStyle = cfg.heroText
    ctx.fillText(gt1, gx, goalMid)
    ctx.font = '600 ' + cfg.goalFont + 'px sans-serif'
    ctx.fillText(gt2, gx + gw1, goalMid)
    ctx.font = '400 ' + cfg.goalFont + 'px sans-serif'
    ctx.fillText(gt3, gx + gw1 + ctx.measureText(gt2).width, goalMid)
    gx += gw1 + ctx.measureText(gt2).width + gw3 + cfg.goalTextGap
  } else {
    ctx.font = '400 ' + cfg.goalFont + 'px sans-serif'
    ctx.fillStyle = cfg.heroText
    ctx.fillText(cfg.goalMissingText, gx, goalMid)
    gx += ctx.measureText(cfg.goalMissingText).width + cfg.goalTextGap
  }
  var pillText = d.over
    ? ('已超 ' + (d.kcal - d.kcalGoal) + ' ' + cfg.kcalSuffix)
    : ('剩余 ' + d.left + ' ' + cfg.kcalSuffix)
  ctx.font = '600 ' + cfg.goalPillFont + 'px sans-serif'
  var pillW = ctx.measureText(pillText).width + cfg.goalPillPadX * 2
  ctx.fillStyle = cfg.heroWhite
  roundRect(ctx, gx, goalTop, pillW, cfg.goalPillH, cfg.goalPillH / 2)
  ctx.fill()
  ctx.fillStyle = d.over ? cfg.colorOverInk : cfg.colorOkInk
  ctx.fillText(pillText, gx + cfg.goalPillPadX, goalMid)

  // 右侧热量大圆环：白色描边 + 暖褐轻投影，环心叠大数字
  var rx = W - cfg.padX - cfg.ringD
  var ry = bodyY + (bodyH - cfg.ringD) / 2
  var rcx = rx + cfg.ringD / 2
  var rcy = ry + cfg.ringD / 2
  var ringR = (cfg.ringD - cfg.ringStroke) / 2
  var pct = d.kcalGoal > 0 ? Math.min(100, d.kcal / d.kcalGoal * 100) : 0
  drawRing(ctx, rcx, rcy, ringR, cfg.ringStroke, pct, cfg.heroWhite, cfg.heroRingTrack, cfg.heroRingShadow)
  var numText = String(d.kcal)
  ctx.font = 'bold ' + cfg.ringNumFont + 'px sans-serif'
  var numW = ctx.measureText(numText).width
  ctx.font = '500 ' + cfg.ringNumUnitFont + 'px sans-serif'
  var unitW = ctx.measureText(cfg.kcalSuffix).width
  var startNumX = rcx - (numW + cfg.ringNumGap + unitW) / 2
  ctx.font = 'bold ' + cfg.ringNumFont + 'px sans-serif'
  ctx.fillStyle = cfg.heroWhite
  ctx.fillText(numText, startNumX, rcy - 15)
  ctx.font = '500 ' + cfg.ringNumUnitFont + 'px sans-serif'
  ctx.fillText(cfg.kcalSuffix, startNumX + numW + cfg.ringNumGap, rcy - 15)
  var subText = d.kcalGoal > 0 ? (cfg.doneText + Math.round(pct) + '%') : cfg.goalMissingText
  ctx.font = '400 ' + cfg.ringSubFont + 'px sans-serif'
  ctx.fillStyle = cfg.heroText
  ctx.fillText(subText, rcx - ctx.measureText(subText).width / 2, rcy + 29)

  y = hh

  /* ---------- 三大营养素（条形进度卡） ---------- */
  y += cfg.nutMargin
  var cardW = (W - cfg.padX * 2 - cfg.nutGap * 2) / 3
  var nuts = [
    { label: '碳水', v: d.c, g: d.gCarb, bar: cfg.colorCarb },
    { label: '蛋白质', v: d.p, g: d.gPro, bar: cfg.colorPro },
    { label: '脂肪', v: d.f, g: d.gFat, bar: cfg.colorFat }
  ]
  nuts.forEach(function (nk, i) {
    var cx0 = cfg.padX + i * (cardW + cfg.nutGap)
    var ccx = cx0 + cardW / 2
    ctx.fillStyle = cfg.colorNutBg
    roundRect(ctx, cx0, y, cardW, cfg.nutH, cfg.nutRadius)
    ctx.fill()
    var over = nk.g > 0 && nk.v > nk.g
    // 数值 + g 组合块以卡片中心为轴水平居中
    var vText = cfg.nutrientDecimal ? (Math.round(nk.v * 10) / 10) + '' : String(Math.round(nk.v))
    ctx.font = 'bold ' + cfg.nutVFont + 'px sans-serif'
    var vw = ctx.measureText(vText).width
    ctx.font = '400 ' + cfg.nutUFont + 'px sans-serif'
    var uw = ctx.measureText('g').width
    var vx = ccx - (vw + 1 + uw) / 2
    var vy = y + cfg.nutPadTop + cfg.nutVFont / 2
    ctx.textAlign = 'left'
    ctx.font = 'bold ' + cfg.nutVFont + 'px sans-serif'
    ctx.fillStyle = over ? cfg.colorOverInk : cfg.colorInk
    ctx.fillText(vText, vx, vy)
    ctx.font = '400 ' + cfg.nutUFont + 'px sans-serif'
    ctx.fillStyle = cfg.colorInk3
    ctx.fillText('g', vx + vw + 1, vy)
    // 标签居中
    ctx.fillStyle = cfg.colorInk2
    ctx.font = cfg.nutLFont + 'px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(nk.label + '·目标' + nk.g + 'g', ccx, vy + cfg.nutVFont / 2 + cfg.nutLGap + cfg.nutLFont / 2)
    ctx.textAlign = 'left'
    // 进度条：超标转警示红，进度钳制 100%
    var npct = nk.g > 0 ? Math.min(100, nk.v / nk.g * 100) : 0
    var barW = cardW - cfg.nutBarPadX * 2
    var barY = y + cfg.nutH - cfg.nutBarPadBottom - cfg.nutBarH
    ctx.fillStyle = cfg.colorTrack
    roundRect(ctx, cx0 + cfg.nutBarPadX, barY, barW, cfg.nutBarH, cfg.nutBarH / 2)
    ctx.fill()
    if (npct > 0) {
      ctx.fillStyle = over ? cfg.colorOverInk : nk.bar
      roundRect(ctx, cx0 + cfg.nutBarPadX, barY, Math.max(barW * npct / 100, cfg.nutBarH), cfg.nutBarH, cfg.nutBarH / 2)
      ctx.fill()
    }
  })
  y += cfg.nutH

  /* ---------- 分隔线 ---------- */
  y += cfg.divMarginTop
  ctx.strokeStyle = cfg.colorLine
  ctx.lineWidth = cfg.divLine
  ctx.beginPath()
  ctx.moveTo(x, y + 1)
  ctx.lineTo(W - cfg.padX, y + 1)
  ctx.stroke()
  y += cfg.divMarginBottom

  /* ---------- 食物清单 ---------- */
  var dots = [cfg.colorCarb, cfg.colorPro, cfg.colorFat, cfg.colorGradA]
  var ms = d.meals || []
  if (!ms.length) {
    y += cfg.mealPadTop
    ctx.fillStyle = cfg.colorInk3
    ctx.font = '26px sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(cfg.emptyText, x, y + cfg.mealHeadH / 2)
    y += cfg.mealHeadH + cfg.mealPadBottom
  } else {
    ms.forEach(function (m, mi) {
      if (mi > 0) {
        ctx.strokeStyle = cfg.colorLine2
        ctx.lineWidth = cfg.mealLine
        ctx.beginPath()
        ctx.moveTo(x, y + 1)
        ctx.lineTo(W - cfg.padX, y + 1)
        ctx.stroke()
        y += cfg.mealLine
      }
      y += cfg.mealPadTop
      ctx.fillStyle = dots[mi % 4]
      roundRect(ctx, x, y + (cfg.mealHeadH - cfg.mealBarH) / 2, cfg.mealBarW, cfg.mealBarH, cfg.mealBarRadius)
      ctx.fill()
      ctx.fillStyle = cfg.colorInk
      ctx.font = '600 ' + cfg.mealNameFont + 'px sans-serif'
      ctx.textBaseline = 'middle'
      ctx.fillText(m.type, x + cfg.mealNameGap, y + cfg.mealHeadH / 2)
      var sum = 0
      ;(m.list || []).forEach(function (it) { sum += it.k })
      var sumText = sum + ' ' + cfg.kcalSuffix
      ctx.font = '600 ' + cfg.mealSumFont + 'px sans-serif'
      var sumW = ctx.measureText(sumText).width
      ctx.fillStyle = cfg.colorNutBg
      roundRect(ctx, W - cfg.padX - sumW - cfg.mealSumPadX * 2, y + (cfg.mealHeadH - cfg.mealSumH) / 2, sumW + cfg.mealSumPadX * 2, cfg.mealSumH, cfg.mealSumRadius)
      ctx.fill()
      ctx.fillStyle = cfg.colorInk2
      ctx.textAlign = 'right'
      ctx.fillText(sumText, W - cfg.padX - cfg.mealSumPadX, y + cfg.mealHeadH / 2)
      ctx.textAlign = 'left'
      y += cfg.mealHeadH
      ;(m.list || []).forEach(function (it) {
        var fgText = it.g + 'g'
        ctx.font = cfg.foodFont + 'px sans-serif'
        var fgW = ctx.measureText(fgText).width
        ctx.fillStyle = cfg.colorInk2
        ctx.fillText(truncateText(ctx, it.name, cfg.foodGColX - x - cfg.foodPadLeft - 12 - fgW - 12), x + cfg.foodPadLeft, y + cfg.foodRowH / 2)
        ctx.fillStyle = cfg.colorInk3
        ctx.textAlign = 'right'
        ctx.fillText(fgText, cfg.foodGColX, y + cfg.foodRowH / 2)
        ctx.fillStyle = cfg.colorInk2
        ctx.fillText(it.k, W - cfg.padX, y + cfg.foodRowH / 2)
        ctx.textAlign = 'left'
        y += cfg.foodRowH
      })
      y += cfg.mealPadBottom
    })
  }

  /* ---------- 底部 ---------- */
  y += cfg.footMargin
  ctx.strokeStyle = cfg.colorLine
  ctx.lineWidth = cfg.footLine
  ctx.beginPath()
  ctx.moveTo(x, y + 1)
  ctx.lineTo(W - cfg.padX, y + 1)
  ctx.stroke()
  y += cfg.footPadTop
  if (cfg.showSlogan) {
    ctx.fillStyle = cfg.colorInk3
    ctx.font = '300 ' + cfg.footSloganFont + 'px sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(cfg.slogan, x, y + cfg.footRowH / 2)
  }
  if (cfg.showFooterBrand) {
    ctx.fillStyle = cfg.colorBrand
    ctx.font = '600 ' + cfg.footBrandFont + 'px sans-serif'
    var bNameW = ctx.measureText(cfg.brandName).width
    ctx.fillText(cfg.brandName, W - cfg.padX - cfg.footIcon - 9 - bNameW, y + cfg.footRowH / 2)
    drawFork(ctx, W - cfg.padX - cfg.footIcon, y + cfg.footRowH / 2 - cfg.footIcon / 2, cfg.footIcon, cfg.colorBrand)
  }
  y += cfg.footRowH
  y += cfg.padBottom

  return y
}

var shareDraw = {
  SHARE_W: SHARE_W,
  shareDateText: shareDateText,
  calcShareHeight: calcShareHeight,
  drawShareCard: drawShareCard,
  // 暴露内部工具供测试与验证稿使用
  _internals: {
    heroH: heroH,
    drawRing: drawRing
  }
}

// 环境自适应导出（同 share-config.js）
if (typeof module !== 'undefined' && module.exports) {
  module.exports = shareDraw
} else if (typeof window !== 'undefined') {
  window.__shareDraw = shareDraw
}

