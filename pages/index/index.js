var app = getApp()
var S = require('../../utils/store.js')
var N = require('../../utils/nutri.js')
var D = require('../../utils/date.js')
var share = require('../../utils/share.js')
var GOAL_LABEL = { carb: '碳水', pro: '蛋白质', fat: '脂肪' }

Page({
  // 自定义 tabBar 选中态（0 今日 / 1 食物库 / 2 记录 / 3 我的）
  syncTabBar: function (n) {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ cur: n })
    }
  },
  data: {
    date: '',
    dateMd: '',
    year: '',
    dowName: '',
    goal: { carb: 0, pro: 0, fat: 0 },
    goalSet: false,
    goalSrc: 'none',
    kcalGoal: 0,
    swipeOpen: '',
    today: { carb: 0, pro: 0, fat: 0, kcal: 0 },
    pct: { carb: 0, pro: 0, fat: 0 },
    bars: [],
    kcalPct: 0,
    leftKcal: 0,
    leftText: '',
    overKcal: false,
    authState: 'guest',
    meals: [],       // 全部餐次（三餐 + 加餐），下标 mi 在它上面连续
    mainMeals: [],   // 三餐
    snacks: [],      // 加餐
    fitDays: 0,
    weekNum: 0,
    weight: null,
    weightDiff: null,
    weightCmpDate: '',
    ed: {
      show: false, title: '', sub: '', unit: '',
      value: '', quicks: [], result: null,
      payload: {}, removable: false,
      // 输入形态与按钮文案：默认大号数字（体重/克重/目标），改名时切 text
      mode: 'digit', maxlen: 8, okText: ''
    },
    // 改餐次时间的底部抽屉
    ts: {
      show: false, id: '', title: '', sub: '',
      value: '08:00', defOn: false, defDefault: false
    }
  },
  // 整改（审核合规）：不再强制登录。未登录（guest）也能直接使用全部功能，
  // 所有记录先存本机，登录仅用于云端备份/多设备同步，由「我的」页主动触发。
  onLoad: function () {
    this.setData({ date: D.today() })
    var self = this
    // 首帧可能早于云数据就绪，就绪后再刷一次，避免看到空数据
    S.onReady(function () { self.refresh() })
  },
  onShow: function () {
    // 自定义 tabBar 不会自动跟随页面，进入时同步选中态
    this.syncTabBar(0)
    if (app.globalData.jumpDate) {
      this.setData({ date: app.globalData.jumpDate })
      app.globalData.jumpDate = ''
    }
    this.refresh()
  },
  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    // 当天已有记录时把热量带进标题，转发出去更有说服力
    var kcal = (this.data.today && this.data.today.kcal) || 0
    return share.app({
      title: kcal > 0
        ? ('我今天吃了 ' + kcal + ' kcal，一起用食卡日记打卡吧')
        : share.DEFAULT_TITLE
    })
  },
  onShareTimeline: function () {
    var kcal = (this.data.today && this.data.today.kcal) || 0
    return share.timeline({
      title: kcal > 0 ? ('今日 ' + kcal + ' kcal · 食卡日记') : share.DEFAULT_TITLE
    })
  },

  /* ============ 渲染刷新函数 ============ */
  refresh: function () {
    var date = this.data.date
    var goal = S.getGoal()
    var meta = S.getMeta()
    var rec = S.getDay(date)
    var kcalGoal = N.goalKcal(goal)
    var tc = 0, tp = 0, tf = 0
    var meals = S.getMeals(date).map(function (m, mi) {
      var raw = (rec.items && rec.items[m.id]) || []
      var sc = 0, sp = 0, sf = 0
      var items = raw.map(function (e, i) {
        // 每100g 优先取食物库最新值（改食物 → 历史餐自动跟随刷新）；
        // 食物已删除时回退条目自带快照，数值保留不再联动
        var per = S.resolveEntryPer100(e)
        var nut = N.calcFoodIntake({ c100: per.c100, p100: per.p100, f100: per.f100, kj100: per.kj100, g: e.g })
        sc += nut.c; sp += nut.p; sf += nut.f
        return {
          key: m.id + '_' + i,
          fid: e.fid, name: per.name, g: e.g, live: per.live,
          c: nut.c, p: nut.p, f: nut.f, kcal: nut.kcal,
          per: { c: per.c100, p: per.p100, f: per.f100, kj: per.kj100 }
        }
      })
      tc += sc; tp += sp; tf += sf
      return {
        id: m.id, kind: m.kind, cls: m.cls, mi: mi,
        type: m.type, icon: m.icon, time: m.time, defTime: m.defTime,
        // 自定义名字要带出来：改名抽屉靠它预填，空串代表「没改过、用自动编号」
        name: m.name || '',
        items: items,
        sc: N.r1(sc), sp: N.r1(sp), sf: N.r1(sf),
        sk: Math.round(N.kcal(sc, sp, sf))
      }
    })
    var tk = Math.round(N.kcal(tc, tp, tf))
    // 目标是否已设置：由 store 的 goal.set 决定，不再回落到默认值
    var goalSet = goal.set === true && kcalGoal > 0
    var overKcal = goalSet && tk > kcalGoal
    var leftText = !goalSet ? ''
      : (overKcal ? ('已超 ' + (tk - kcalGoal) + ' kcal') : ('剩余 ' + (kcalGoal - tk) + ' kcal'))
    var bars = [
      barOf('carb', '碳水', tc, goal.carb, goalSet),
      barOf('pro', '蛋白质', tp, goal.pro, goalSet),
      barOf('fat', '脂肪', tf, goal.fat, goalSet)
    ]
    var fitDays = D.diffDays(meta.startDate || date, date) + 1
    var w = S.getWeight(date)
    var lw = S.lastWeight(date)
    var wDiff = null, wCmpDate = ''
    if (w !== null && lw) {
      // ========== 修改1：体重差值保留两位小数 ==========
      var dv = Math.round((w - lw.w) * 100) / 100
      wDiff = {
        v: dv,
        dir: dv < 0 ? 'down' : (dv > 0 ? 'up' : 'same'),
        // ========== 修改2：显示两位小数 ==========
        text: (dv > 0 ? '↑' : (dv < 0 ? '↓' : '—')) + Math.abs(dv).toFixed(2) + 'kg'
      }
      wCmpDate = lw.date.slice(5)
    }
    this.setData({
      dateMd: D.md(date),
      year: String(date).slice(0, 4),
      dowName: D.dowName(date),
      goal: goal,
      goalSet: goalSet,
      goalSrc: goal.src || 'none',
      kcalGoal: kcalGoal,
      today: { carb: N.r1(tc), pro: N.r1(tp), fat: N.r1(tf), kcal: tk },
      pct: {
        carb: pctOf(tc, goal.carb),
        pro: pctOf(tp, goal.pro),
        fat: pctOf(tf, goal.fat)
      },
      bars: bars,
      kcalPct: pctOf(tk, kcalGoal),
      leftKcal: kcalGoal - tk,
      leftText: leftText,
      overKcal: overKcal,
      authState: S.getAuthState(),
      meals: meals,
      mainMeals: meals.filter(function (x) { return x.kind === 'main' }),
      snacks: meals.filter(function (x) { return x.kind === 'snack' }),
      fitDays: fitDays > 0 ? fitDays : 0,
      weekNum: fitDays > 0 ? Math.ceil(fitDays / 7) : 0,
      weight: w,
      weightDiff: wDiff,
      weightCmpDate: wCmpDate,
      swipeOpen: ''
    })
  },
  /* ============ 日期切换 ============ */
  onDateChange: function (e) {
    this.setData({ date: e.detail.value })
    this.refresh()
  },
  prevDay: function () {
    this.setData({ date: D.addDays(this.data.date, -1) })
    this.refresh()
  },
  nextDay: function () {
    this.setData({ date: D.addDays(this.data.date, 1) })
    this.refresh()
  },
  /* ============ 修改营养素目标 ============ */
  editGoal: function (e) {
    var key = e.currentTarget.dataset.key
    var goal = this.data.goal
    var k = N.goalKcal(goal)
    this.setData({
      ed: {
        show: true,
        title: '修改' + GOAL_LABEL[key] + '目标',
        sub: '目标热量 = 碳水×4 + 蛋白质×4 + 脂肪×9',
        unit: 'g',
        value: String(goal[key]),
        quicks: [],
        result: { c: goal.carb, p: goal.pro, f: goal.fat, k: k },
        payload: { mode: 'goal', key: key },
        removable: false
      }
    })
  },
  /* ============ 修改总热量目标 ============ */
  editKcalGoal: function () {
    var goal = this.data.goal
    var k = N.goalKcal(goal)
    this.setData({
      ed: {
        show: true,
        title: '修改目标热量',
        sub: '碳水 / 蛋白质 / 脂肪 按当前比例自动调整',
        unit: 'kcal',
        value: String(k),
        quicks: [1400, 1600, 1800, 2000, 2200],
        result: { c: goal.carb, p: goal.pro, f: goal.fat, k: k },
        payload: { mode: 'kcalGoal' },
        removable: false
      }
    })
  },
  /* ============ 修改食物克重 ============ */
  editGram: function (e) {
    var mi = Number(e.currentTarget.dataset.mi)
    var fi = Number(e.currentTarget.dataset.fi)
    var f = this.data.meals[mi].items[fi]
    if (!f) return
    this.setData({
      ed: {
        show: true,
        title: f.name,
        sub: '每100g：碳水 ' + f.per.c + ' · 蛋白 ' + f.per.p + ' · 脂肪 ' + f.per.f,
        unit: 'g',
        value: String(f.g),
        quicks: quicksOf(f.per, f.g),
        result: { c: f.c, p: f.p, f: f.f, k: f.kcal },
        payload: { mode: 'gram', mi: mi, fi: fi, per: f.per },
        removable: true
      }
    })
  },
  /* ============ 修改体重 ============ */
  editWeight: function () {
    var w = this.data.weight
    this.setData({
      ed: {
        show: true,
        title: '记录体重',
        sub: '单位 kg · 留空可清除',
        unit: 'kg',
        value: (w === null ? '' : String(w)),
        quicks: [],
        result: null,
        payload: { mode: 'weight' },
        removable: false
      }
    })
  },
  /* ============ 弹窗输入实时预览 ============ */
  onEdInput: function (e) {
    var val = e.detail.value
    var p = e.detail.payload
    // 只更新预览 result，不回写 value（回写会经 numedit observers 重置 inner 造成回弹）
    if (p.mode === 'gram') {
      var nut = N.calc(p.per, val)
      this.setData({ 'ed.result': { c: nut.c, p: nut.p, f: nut.f, k: nut.kcal } })
    } else if (p.mode === 'kcalGoal') {
      var L = Number(val) || 0
      var rg = L > 0 ? N.rescaleGoal(this.data.goal, L)
        : { carb: this.data.goal.carb, pro: this.data.goal.pro, fat: this.data.goal.fat, kcal: 0 }
      this.setData({ 'ed.result': { c: rg.carb, p: rg.pro, f: rg.fat, k: rg.kcal } })
    } else if (p.mode === 'goal') {
      var g = { carb: this.data.goal.carb, pro: this.data.goal.pro, fat: this.data.goal.fat }
      g[p.key] = Number(val) || 0
      this.setData({
        'ed.result': {
          c: g.carb, p: g.pro, f: g.fat,
          k: Math.round(N.kcal(g.carb, g.pro, g.fat))
        }
      })
    }
  },

  onEdCancel: function () {
    var ed = this.data.ed
    ed.show = false
    this.setData({ ed: ed })
  },
  onEdRemove: function (e) {
    var p = (e.detail && e.detail.payload) || {}
    var ed = this.data.ed
    ed.show = false
    this.setData({ ed: ed })
    if (p.mode !== 'gram') return
    var meal = this.data.meals[p.mi]
    var f = meal && meal.items && meal.items[p.fi]
    if (!f) return
    var self = this
    wx.showModal({
      title: '移除「' + f.name + '」',
      content: '从' + meal.type + '中移除 ' + f.g + 'g',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.removeEntry(self.data.date, meal.id, p.fi)
        self.refresh()
      }
    })
  },
  /* ============ 弹窗确认 ============ */
  onEdConfirm: function (e) {
    var raw = e.detail.value
    var p = e.detail.payload
    if (p.mode === 'rename') {
      // 加餐改名：空白压缩（全角空格、连续空格并成一个）→ 首尾去空 → 按码点截断到 8 个字
      var name = String(raw === null || raw === undefined ? '' : raw).replace(/[\s\u3000]+/g, ' ').trim()
      var chars = typeof Array.from === 'function' ? Array.from(name) : name.split('')
      var cut = chars.length > 8
      if (cut) name = chars.slice(0, 8).join('')
      S.renameSnack(this.data.date, p.id, name)
      var ed0 = this.data.ed
      ed0.show = false
      this.setData({ ed: ed0 })
      this.refresh()
      wx.showToast({
        title: cut ? ('最多 8 个字，已截断为「' + name + '」')
          : (name ? ('已改名为「' + name + '」') : '已恢复自动编号'),
        icon: 'none'
      })
      return
    }
    if (p.mode === 'weight') {
      var s = String(raw === null || raw === undefined ? '' : raw).trim()
      if (s === '') {
        S.saveWeight(this.data.date, null)
      } else {
        var wv = Number(s)
        if (isNaN(wv) || wv <= 0 || wv > 400) {
          wx.showToast({ title: '请输入有效体重', icon: 'none' })
          return
        }
        // ========== 修改3：保存体重时保留两位小数 ==========
        S.saveWeight(this.data.date, Math.round(wv * 100) / 100)
      }
    } else {
      var val = Number(raw)
      if (isNaN(val) || val < 0) val = 0
      if (p.mode === 'gram') {
        var mi = p.mi, fi = p.fi
        var meal = this.data.meals[mi]
        var f = meal.items[fi]
        if (!f) return
        S.updateEntry(this.data.date, meal.id, fi, { g: val })
      } else if (p.mode === 'kcalGoal') {
        if (!(val > 0) || val > 9999) {
          wx.showToast({ title: '请输入 1~9999 的热量', icon: 'none' })
          return
        }
        S.saveGoal(N.rescaleGoal(S.getGoal(), val))
      } else if (p.mode === 'goal') {
        var g = S.getGoal()
        g[p.key] = val
        g.kcal = Math.round(N.kcal(g.carb, g.pro, g.fat))
        S.saveGoal(g)
      }
    }
    var ed = this.data.ed
    ed.show = false
    this.setData({ ed: ed })
    this.refresh()
  },
  /* ============ 删除条目 ============ */
  confirmRemove: function (mi, fi) {
    var self = this
    var meal = this.data.meals[mi]
    var f = meal && meal.items && meal.items[fi]
    if (!f) return
    wx.showModal({
      title: '删除「' + f.name + '」',
      content: '从' + meal.type + '中移除 ' + f.g + 'g',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.removeEntry(self.data.date, meal.id, fi)
        self.refresh()
      }
    })
  },
  askDelete: function (e) {
    this.confirmRemove(Number(e.currentTarget.dataset.mi), Number(e.currentTarget.dataset.fi))
  },
  /* ============ 左滑 ============ */
  onSwipeOpen: function (e) {
    this.setData({ swipeOpen: e.detail.name })
  },
  onSwipeClose: function (e) {
    if (this.data.swipeOpen === e.detail.name) this.setData({ swipeOpen: '' })
  },
  onSwipeDel: function (e) {
    var name = e.detail && e.detail.name
    if (!name) return
    var meals = this.data.meals || []
    for (var mi = 0; mi < meals.length; mi++) {
      var items = meals[mi].items || []
      for (var fi = 0; fi < items.length; fi++) {
        if (items[fi].key === name) {
          this.setData({ swipeOpen: '' })
          this.confirmRemove(mi, fi)
          return
        }
      }
    }
    this.setData({ swipeOpen: '' })
  },
  /* ============ 餐次时间 / 加餐 ============ */
  // 点时间胶囊 → 打开自绘时间抽屉（原来是原生 picker，样式不可控）。
  // 三餐带「设为每日默认」开关；加餐只改当天，开关隐藏。
  openTime: function (e) {
    var id = e.currentTarget.dataset.id
    var meal = findView(this.data.meals, id)
    if (!meal) return
    var isMain = meal.kind === 'main'
    var def = isMain ? (S.getMealDefaults()[id] || '') : ''
    var cur = meal.time || def || '08:00'
    this.setData({
      ts: {
        show: true,
        id: id,
        title: '改「' + meal.type + '」的时间',
        sub: isMain ? '当天生效 · 也可设为以后每天默认' : '只改当天这一顿加餐',
        value: cur,
        defOn: isMain,
        // 和默认时间不一致时，开关默认打开（多半就是想改掉默认）
        defDefault: isMain && def !== '' && def !== cur
      }
    })
  },

  onTimeConfirm: function (e) {
    var p = (e.detail || {})
    var ts = this.data.ts
    var id = ts.id
    var time = p.time
    ts.show = false
    this.setData({ ts: ts })
    if (!id || !time) return
    var meal = findView(this.data.meals, id)
    if (!meal) return
    var asDef = meal.kind === 'main' && !!p.asDefault
    S.setMealTime(this.data.date, id, time, asDef)
    this.refresh()
    wx.showToast({
      title: asDef ? ('已改为 ' + time + '，并设为默认') : ('已改为 ' + time + '，只改今天'),
      icon: 'none'
    })
  },

  onTimeCancel: function () {
    var ts = this.data.ts
    ts.show = false
    this.setData({ ts: ts })
  },

  // 新增加餐：先按当前时间建一顿（5 分钟取整），名字留空自动编号，随后可改名/改时间
  addSnack: function () {
    var m = S.addSnack(this.data.date)
    this.refresh()
    wx.showToast({ title: '已新增加餐 ' + (m.time || ''), icon: 'none' })
  },

  // 点加餐名字 → 改名。用与体重同一个底部抽屉（numedit 的 text 模式），不再走 wx.showModal：
  // 系统 modal 的圆角/按钮/输入框样式完全不可控，和「记录体重」抽屉不是一套视觉。
  renameSnack: function (e) {
    var id = e.currentTarget.dataset.id
    var meal = findView(this.data.snacks, id)
    if (!meal) return
    this.setData({
      ed: {
        show: true,
        mode: 'text',
        maxlen: 8,
        okText: '改名',
        title: '给「' + meal.type + '」改个名字',
        sub: '最多 8 个字 · 留空恢复自动编号',
        // 输入框彻底留白：占位提示也不放，改名的提示只留在副标题上
        placeholder: '',
        unit: '',
        // 不预填当前名字：改名即重新输入，预填旧名字反而要用户先手动删掉
        value: '',
        quicks: [],
        result: null,
        payload: { mode: 'rename', id: id },
        removable: false
      }
    })
  },

  // 长按加餐标题行（图标 + 名字 + 时间）→ 轻震一下 → 弹确认框，移除整顿加餐（连同它的食物条目）。
  // 三餐没有这个入口：snacks 里只有加餐；标题行以外的区域不挂长按，避免和食物行、时间选择器抢手势。
  removeSnack: function (e) {
    var id = e.currentTarget.dataset.id
    var self = this
    var date = this.data.date
    var meal = findView(this.data.snacks, id)
    if (!meal) return
    var n = (meal.items || []).length
    // 长按的操作反馈：先震动再弹窗，避免误触时没有感知
    if (typeof wx.vibrateShort === 'function') {
      wx.vibrateShort({ type: 'light', fail: function () {} })
    }
    wx.showModal({
      title: '移除「' + meal.type + '」',
      content: n > 0 ? ('这一顿还有 ' + n + ' 条食物，会一起移除。') : '这一顿还没有记录食物。',
      confirmText: '移除',
      confirmColor: '#C9524F',
      success: function (r) {
        if (!r.confirm) return
        var res = S.removeSnack(date, id)
        self.refresh()
        wx.showToast({ title: res.ok ? '已移除' : '移除失败，请重试', icon: 'none' })
      }
    })
  },

  /* ============ 页面跳转 ============ */
  goPick: function (e) {
    var id = e.currentTarget.dataset.id
    var name = e.currentTarget.dataset.name || ''
    wx.navigateTo({
      url: '/pages/picker/picker?date=' + this.data.date +
        '&mealId=' + id + '&mn=' + encodeURIComponent(name)
    })
  },
  // 目标未设置时跳「我的」补资料
  goProfile: function () {
    wx.switchTab({ url: '/pages/mine/mine' })
  },
  // 本地模式下重试云连接
  retryConnect: function () {
    var self = this
    wx.showToast({ title: '正在连接云端', icon: 'none' })
    S.bootstrap().then(function () { self.refresh() })
  },
  openFood: function (e) {
    var fid = e.currentTarget.dataset.fid
    if (!S.findFood(fid)) {
      wx.showToast({ title: '该食物已从食物库删除', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/pages/foodedit/foodedit?id=' + fid })
  }
})
// 辅助函数
function findView(list, id) {
  for (var i = 0; i < (list || []).length; i++) if (list[i].id === id) return list[i]
  return null
}
function pctOf(now, goal) {
  if (!goal || goal <= 0) return 0
  var p = Math.round(now / goal * 100)
  return p > 100 ? 100 : (p < 0 ? 0 : p)
}
// 营养素进度行：over 单独用严格大于判断，不受宽度封顶 100 的影响
function barOf(key, label, now, target, on) {
  return {
    key: key,
    label: label,
    v: N.r1(now),
    goal: target,
    pct: pctOf(now, target),
    over: !!(on && target > 0 && now > target)
  }
}
function quicksOf(per, cur) {
  var list = [50, 100, 150, 200]
  var uniq = {}
  var out = []
  if (cur && list.indexOf(cur) < 0) { out.push(cur); uniq[cur] = 1 }
  list.forEach(function (n) {
    if (!uniq[n]) { uniq[n] = 1; out.push(n) }
  })
  return out
}