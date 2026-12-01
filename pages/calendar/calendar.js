var app = getApp()
var S = require('../../utils/store.js')
var N = require('../../utils/nutri.js')
var D = require('../../utils/date.js')
var shareCfg = require('./share-config.js')
var share = require('../../utils/share.js')

// 一屏显示 7 天
var WIN = 7

Page({
  // 自定义 tabBar 选中态（0 今日 / 1 食物库 / 2 记录 / 3 我的）
  syncTabBar: function (n) {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ cur: n })
    }
  },
  data: {
    wds: ['日', '一', '二', '三', '四', '五', '六'],
    year: 2026,
    month: 1,
    monthStr: '01',
    cells: [],
    selected: '',

    // ===== 图表 =====
    days: [],          // [{date, d, kcal, hasK, w, hasW, isToday}]
    kPct: [],          // 摄入柱高百分比（只跟可见窗口有关）
    wPct: [],          // 体重柱高百分比；没称的那天是 0（不画柱）
    innerW: 100,       // 内层宽度百分比 = 天数/7*100
    ykMax: 0,          // 摄入轴：窗口最大值
    ykMid: 0,          // 摄入轴：中间刻度
    wHiText: '',       // 体重轴：窗口最高体重
    wMidText: '',      // 体重轴：中值
    wLoText: '',       // 体重轴：窗口最低体重
    winText: '',       // 「10/14 – 10/20」
    anchor: '',        // 默认定位到哪一天
    hasW: false,

    // ===== 当日明细抽屉 =====
    dd: { show: false, date: '', kcal: 0, c: 0, p: 0, f: 0, meals: [] },

    mStat: {
      days: 0, avg: 0, avgC: 0, avgP: 0, avgF: 0, ok: 0, sum: 0,
      wCount: 0, wLast: null, wChg: 0, wChgAbs: '0.0'
    },
    yStat: { days: 0, months: [] },
    authState: 'guest'
  },

  // 整改（审核合规）：不再强制登录。未登录（guest）也可查看本机日历与记录。
  onLoad: function () {
    var t = D.today().split('-')
    this.setData({
      year: Number(t[0]),
      month: Number(t[1]),
      monthStr: t[1],
      selected: D.today()
    })
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    return share.app({ title: '我的减脂记录日历：每天吃了多少热量一目了然' })
  },
  onShareTimeline: function () {
    return share.timeline({ title: '我的减脂记录日历：每天热量一目了然' })
  },

  onReady: function () {
    // 只量滚动区宽度：把 scrollLeft 换算成「第几天」，供拖动时定位窗口。
    // 柱高与 Y 轴只依赖天数，不依赖宽度，所以量完不需要再重算一次。
    var self = this
    wx.createSelectorQuery().select('.cs').boundingClientRect(function (r) {
      if (r && r.width) self._colW = r.width / WIN
    }).exec()
  },

  onShow: function () {
    // 自定义 tabBar 不会自动跟随页面，进入时同步选中态
    this.syncTabBar(2)
    var auth = S.getAuthState()
    if (auth !== this.data.authState) this.setData({ authState: auth })
    // 数据没变就跳过整页重算：tab 来回切、从今日页返回都不会再白跑一遍
    this.build()
    S.onReady(this.build.bind(this))
  },

  // 本地模式下重试云连接
  retryConnect: function () {
    var self = this
    wx.showToast({ title: '正在连接云端', icon: 'none' })
    S.bootstrap().then(function () {
      self.setData({ authState: S.getAuthState() })
      self.build(true)
    })
  },

  /* 整页只做一次 setData：年月 / 日历格 / 月度汇总 / 年度总览 / 图表柱高 / Y 轴一起下发。
     旧实现分 4 次 setData（切月 setData + buildStatic + buildChart + recalcAxis），每次都要过一遍渲染层通信。
     y、m 可选：切月时把新月份一起塞进同一个 pack，避免先渲染一次空月份再渲染数据。 */
  build: function (force, y, m) {
    var ver = S.getDataVersion()
    var yy = (y === undefined || y === null) ? this.data.year : y
    var mm = (m === undefined || m === null) ? this.data.month : m
    if (!force && this._built && this._ver === ver && this._y === yy && this._m === mm) return
    var pack = { year: yy, month: mm }
    this.fillStatic(pack, yy, mm)
    this.fillChart(pack, yy, mm)
    // 版本号要在取数之后再读：首次进来会触发内置食材导入，导入会推进版本
    this._ver = S.getDataVersion()
    this._y = yy
    this._m = mm
    this._built = true
    this.setData(pack)
  },

  /* ================= 静态部分：日历格 / 月汇总 / 年度总览 =================
     取数统一走 S.getDayStats()（一次遍历全部有记录的日期，带版本缓存），
     不再按「12 个月 × 每天」反复算日汇总——那是切月卡顿的主因。 */
  fillStatic: function (pack, y, m) {
    var first = D.monthFirstDow(y, m)
    var total = D.daysInMonth(y, m)
    var t = D.today()
    var goal = S.getGoal()
    var kcalGoal = N.goalKcal(goal)
    var stats = S.getDayStats()
    var prefix = y + '-' + D.pad(m) + '-'

    /* ---------- 日历格 + 本月汇总（一次循环拿全） ---------- */
    var cells = []
    for (var i = 0; i < first; i++) cells.push({ k: 'b' + i, in: false })

    var sumC = 0, sumP = 0, sumF = 0, sumK = 0, days = 0, ok = 0
    var wCount = 0, wFirst = null, wLast = null

    for (var d = 1; d <= total; d++) {
      var date = prefix + D.pad(d)
      var st = stats[date]
      var has = !!(st && st.count > 0)
      var hasW = !!(st && st.w !== null)
      cells.push({
        k: date, in: true, date: date, d: d,
        has: has,
        hasW: hasW,
        kcal: has ? st.kcal : 0,
        today: date === t,
        over: has && kcalGoal > 0 && st.kcal > kcalGoal * 1.1
      })
      if (has) {
        days++
        sumC += st.c; sumP += st.p; sumF += st.f; sumK += st.kcal
        if (kcalGoal > 0 && st.kcal <= kcalGoal * 1.1) ok++
      }
      if (hasW) {
        wCount++
        if (wFirst === null) wFirst = st.w
        wLast = st.w
      }
    }
    var wChg = wCount > 1 ? Math.round((wLast - wFirst) * 10) / 10 : 0

    /* ---------- 年度总览（柱高 = 月日均 kcal） ----------
       只遍历「有记录的日期」，不是 12×31 次逐日查询 */
    var yPrefix = y + '-'
    var agg = []
    for (var mi = 0; mi < 12; mi++) agg.push({ days: 0, sum: 0 })
    for (var key in stats) {
      if (!stats.hasOwnProperty(key) || key.slice(0, 5) !== yPrefix) continue
      var s2 = stats[key]
      if (!s2 || s2.count <= 0) continue
      var ai = Number(key.slice(5, 7)) - 1
      if (ai < 0 || ai > 11) continue
      agg[ai].days++
      agg[ai].sum += s2.kcal
    }

    var months = []
    var yDays = 0
    for (var mm = 1; mm <= 12; mm++) {
      var a = agg[mm - 1]
      yDays += a.days
      months.push({ m: mm, days: a.days, avg: a.days ? Math.round(a.sum / a.days) : 0 })
    }
    var maxAvg = 0
    months.forEach(function (mo) { if (mo.avg > maxAvg) maxAvg = mo.avg })
    months.forEach(function (mo) {
      mo.pct = (mo.avg > 0 && maxAvg > 0) ? Math.max(4, Math.round(mo.avg / maxAvg * 100)) : 0
    })

    pack.monthStr = D.pad(m)
    pack.cells = cells
    pack.hasW = wCount > 0
    pack.mStat = {
      days: days,
      avg: days ? Math.round(sumK / days) : 0,
      avgC: days ? N.r1(sumC / days) : 0,
      avgP: days ? N.r1(sumP / days) : 0,
      avgF: days ? N.r1(sumF / days) : 0,
      ok: ok,
      sum: Math.round(sumK),
      wCount: wCount,
      wLast: wLast,
      wChg: wChg,
      wChgAbs: Math.abs(wChg).toFixed(1)
    }
    pack.yStat = { days: yDays, months: months }
  },

  /* ================= 图表：本月逐日，一屏 7 天，可横拖 ================= */
  fillChart: function (pack, y, m) {
    var total = D.daysInMonth(y, m)
    var t = D.today()
    var stats = S.getDayStats()
    var prefix = y + '-' + D.pad(m) + '-'
    var days = []
    for (var d = 1; d <= total; d++) {
      var date = prefix + D.pad(d)
      var st = stats[date]
      var cnt = st ? st.count : 0
      var w = st ? st.w : null
      days.push({
        date: date,
        d: d,
        kcal: cnt > 0 ? st.kcal : 0,
        hasK: cnt > 0,
        w: w,
        hasW: w !== null,
        isToday: date === t
      })
    }

    // 默认定位：包含今天的那一屏；本月不含今天就定位到月末那一屏
    var todayIdx = -1
    for (var i = 0; i < days.length; i++) if (days[i].isToday) todayIdx = i
    var startIdx
    if (todayIdx >= 0) startIdx = Math.max(0, Math.min(todayIdx - (WIN - 1), days.length - WIN))
    else startIdx = Math.max(0, days.length - WIN)
    if (startIdx < 0) startIdx = 0

    this._days = days
    pack.days = days
    pack.innerW = Math.round(days.length / WIN * 10000) / 100
    pack.anchor = days.length ? 'c' + days[startIdx].date : ''
    this.fillAxis(pack, startIdx)
  },

  // 计算可见 7 天的柱高与 Y 轴，结果写进 pack（不单独 setData，和整页数据合并下发）
  fillAxis: function (pack, fromIdx) {
    var days = this._days || this.data.days
    if (!days || !days.length) return
    var from = (fromIdx === undefined || fromIdx === null)
      ? Math.max(0, Math.min(days.length - WIN, Number(this.data.winFrom) || 0))
      : fromIdx
    if (from < 0) from = 0
    var to = Math.min(days.length - 1, from + WIN - 1)

    var maxK = 0, wLo = null, wHi = null
    for (var i = from; i <= to; i++) {
      if (days[i].hasK && days[i].kcal > maxK) maxK = days[i].kcal
      if (days[i].hasW) {
        if (wLo === null || days[i].w < wLo) wLo = days[i].w
        if (wHi === null || days[i].w > wHi) wHi = days[i].w
      }
    }

    // 摄入：按窗口最大值归一化，最小 4% 保证看得见
    var kPct = days.map(function (x) {
      if (!x.hasK || maxK <= 0) return 0
      return Math.max(4, Math.round(x.kcal / maxK * 100))
    })

    // 体重改回柱状图：按窗口 min~max 压到 8%~92%，否则 0.5kg 的波动在图上等于一条直线。
    // 没称的日子高度为 0、不画柱（不是贴底的短柱）。柱状图不标每个点的数值，读数全靠左侧三档 Y 轴。
    var span = (wLo !== null && wHi !== null) ? (wHi - wLo) : 0
    var wPct = days.map(function (x) {
      if (!x.hasW) return 0
      if (span <= 0) return 50
      return Math.round((x.w - wLo) / span * 84) + 8
    })

    // 体重轴三档：最高 / 中值 / 最低，保留一位小数；窗口内一次都没称就整列留空
    var wHiText = wHi === null ? '' : wHi.toFixed(1)
    var wLoText = wLo === null ? '' : wLo.toFixed(1)
    var wMidText = wHi === null ? '' : (Math.round((wHi + wLo) / 2 * 10) / 10).toFixed(1)

    var a = days[from], b = days[to]
    pack.kPct = kPct
    pack.wPct = wPct
    pack.ykMax = maxK
    pack.ykMid = Math.round(maxK / 2)
    pack.wHiText = wHiText
    pack.wMidText = wMidText
    pack.wLoText = wLoText
    pack.winFrom = from
    pack.winText = a.d + '日 – ' + b.d + '日'
  },

  // 横向拖动停手后只重算窗口内的柱高与 Y 轴（不重算日历格和汇总）
  recalcAxis: function (fromIdx) {
    var pack = {}
    this.fillAxis(pack, fromIdx)
    this.setData(pack)
  },

  // 滚动中什么都不做；停手 140ms 后才重算（iOS 松手后还有惯性，防抖能一并覆盖）
  onScroll: function (e) {
    this._sx = e.detail.scrollLeft
    var self = this
    clearTimeout(this._t)
    this._t = setTimeout(function () {
      var cw = self._colW
      if (!cw || cw <= 0) return
      var idx = Math.round(self._sx / cw)
      if (idx === self.data.winFrom) return
      self.recalcAxis(Math.max(0, Math.min(self.data.days.length - WIN, idx)))
    }, 140)
  },

  onUnload: function () {
    clearTimeout(this._t)
  },

  /* ================= 点某天看明细 ================= */
  tapBar: function (e) {
    this.openDetail(e.currentTarget.dataset.d)
  },

  openDetail: function (date) {
    if (!date) return
    var rec = S.getDay(date) || { items: {} }
    var items = rec.items || {}
    var meals = S.getMeals(date).map(function (mm) {
      var list = (items[mm.id] || []).map(function (e) {
        var per = S.resolveEntryPer100(e)
        var nut = N.calcFoodIntake({ c100: per.c100, p100: per.p100, f100: per.f100, kj100: per.kj100, g: e.g })
        return { name: per.name, g: e.g, k: Math.round(N.kcal(nut.c, nut.p, nut.f)) }
      })
      return { type: mm.type, icon: mm.icon, list: list }
    })
    var nut2 = dayNut(date)
    this.setData({
      selected: date,
      dd: {
        show: true,
        date: date,
        kcal: nut2.kcal,
        c: N.r1(nut2.c),
        p: N.r1(nut2.p),
        f: N.r1(nut2.f),
        meals: meals.filter(function (x) { return x.list.length > 0 })
      }
    })
  },

  closeDetail: function () {
    this.setData({ 'dd.show': false })
  },

  /* ===== 保存当日记录为图片（用户主动点击触发，符合审核规范） ===== */
  saveDetailImage: function () {
    var self = this
    var dd = this.data.dd
    if (!dd || !dd.date) return

    var goal = S.getGoal()
    var kcalGoal = N.goalKcal(goal)
    var data = {
      date: dd.date,
      dateText: shareDraw.shareDateText(dd.date),
      kcal: dd.kcal,
      kcalGoal: kcalGoal,
      left: kcalGoal - dd.kcal,
      over: kcalGoal > 0 && dd.kcal > kcalGoal,
      c: dd.c, p: dd.p, f: dd.f,
      gCarb: goal.carb, gPro: goal.pro, gFat: goal.fat,
      meals: dd.meals,
      // 预留字段：天气/心情暂无数据来源，缺省为空（对应胶囊不绘制）
      weather: '', mood: ''
    }

    // 先取渲染配置（已缓存则同步返回；未缓存则从云数据库拉取，失败回退默认配置）
    wx.showLoading({ title: '生成图片…', mask: true })
    shareCfg.getShareConfig(function (cfg) {
      var H = shareDraw.calcShareHeight(data, cfg)
      wx.createSelectorQuery().select('#shareCanvas')
        .fields({ node: true, size: true })
        .exec(function (res) {
          var node = res && res[0] && res[0].node
          if (!node) {
            wx.hideLoading()
            wx.showToast({ title: '生成失败，请重试', icon: 'none' })
            return
          }
          node.width = shareDraw.SHARE_W
          node.height = H
          var ctx = node.getContext('2d')
          shareDraw.drawShareCard(ctx, data, H, cfg)
          wx.canvasToTempFilePath({
            canvas: node,
            success: function (r) {
              wx.hideLoading()
              self.saveToAlbum(r.tempFilePath)
            },
            fail: function () {
              wx.hideLoading()
              wx.showToast({ title: '生成图片失败，请重试', icon: 'none' })
            }
          })
        })
    })
  },

  saveToAlbum: function (filePath) {
    wx.saveImageToPhotosAlbum({
      filePath: filePath,
      success: function () {
        wx.showToast({ title: '已保存到相册', icon: 'success' })
      },
      fail: function (err) {
        var msg = String((err && err.errMsg) || '')
        if (msg.indexOf('auth') >= 0 || msg.indexOf('deny') >= 0 || msg.indexOf('authorize') >= 0) {
          wx.showModal({
            title: '需要相册权限',
            content: '保存分享图需要访问相册，请在设置中开启「添加到相册」权限。',
            confirmText: '去设置',
            cancelText: '取消',
            confirmColor: '#B0602F',
            success: function (r) {
              if (r.confirm) wx.openSetting()
            }
          })
        } else {
          wx.showToast({ title: '保存失败，请重试', icon: 'none' })
        }
      }
    })
  },

  // 抽屉里点「去今日页记录」
  goToday: function () {
    var date = this.data.dd.date
    this.setData({ 'dd.show': false, selected: date })
    app.globalData.jumpDate = date
    wx.switchTab({ url: '/pages/index/index' })
  },

  noop: function () {},

  /* ================= 月份切换 =================
     只算「当前月 + 年度汇总」，一次 setData 完成，已加载过的月份不再走网络/存储 */
  prevMonth: function () {
    var y = this.data.year, m = this.data.month - 1
    if (m < 1) { m = 12; y-- }
    this.build(true, y, m)
  },

  nextMonth: function () {
    var y = this.data.year, m = this.data.month + 1
    if (m > 12) { m = 1; y++ }
    this.build(true, y, m)
  },

  onMonthChange: function (e) {
    var a = e.detail.value.split('-')
    this.build(true, Number(a[0]), Number(a[1]))
  },

  jumpMonth: function (e) {
    this.build(true, this.data.year, Number(e.currentTarget.dataset.m))
  }
})

function dayNut(date) {
  var rec = S.getDay(date)
  var tc = 0, tp = 0, tf = 0, count = 0
  var items = rec.items || {}
  Object.keys(items).forEach(function (k) {
    ;(items[k] || []).forEach(function (e) {
      var per = S.resolveEntryPer100(e)
      var nut = N.calcFoodIntake({ c100: per.c100, p100: per.p100, f100: per.f100, kj100: per.kj100, g: e.g })
      tc += nut.c; tp += nut.p; tf += nut.f
      count++
    })
  })
  return {
    c: tc, p: tp, f: tf,
    kcal: Math.round(N.kcal(tc, tp, tf)),
    count: count
  }
}

// 分享图绘制（V3.1 热量圆环版）：逻辑抽离到 share-draw.js，此处仅做桥接
var shareDraw = require('./share-draw.js')
