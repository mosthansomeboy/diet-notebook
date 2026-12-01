var S = require('../../utils/store.js')
var A = require('../../utils/avatar.js')
var N = require('../../utils/nutri.js')
var D = require('../../utils/date.js')
var kb = require('../../utils/kb.js')
var share = require('../../utils/share.js')

var GOAL_LABEL = { carb: '碳水', pro: '蛋白质', fat: '脂肪' }
var ACT_KEYS = ['sedentary', 'light', 'moderate', 'active', 'veryActive']
var ACT_LABELS = ACT_KEYS.map(function (k) { return N.ACTIVITY_LABEL[k] })

var BODY_CFG = {
  age: { title: '年龄', unit: '岁', sub: '10-100 岁，用于基础代谢公式' },
  height: { title: '身高', unit: 'cm', sub: '100-250cm，用于 BMI 与基础代谢' },
  weight: { title: '体重', unit: 'kg', sub: '25-300kg，用于目标热量与三大营养素' }
}

Page({
  // 自定义 tabBar 选中态（0 今日 / 1 食物库 / 2 记录 / 3 我的）
  syncTabBar: function (n) {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ cur: n })
    }
  },
  data: {
    goal: { carb: 0, pro: 0, fat: 0 },
    goalSet: false,
    kcalGoal: 0,

    startDate: '',
    fitDays: 0,
    weekNum: 0,
    recordDays: 0,

    profile: { nickname: '', avatarUrl: '' },
    user: { gender: '', height: 0, weight: 0, age: 0, activity: '' },

    genderText: '',
    genderIdx: -1,
    genderRange: ['男', '女'],

    actText: '',
    actIdx: -1,
    actLabels: ACT_LABELS,

    bmi: '',
    bmr: 0,
    tdee: 0,

    authState: 'guest',
    nick: { show: false, draft: '' },
    kb: 0,
    sync: { state: 'ok', text: '' },

    ed: {
      show: false, title: '', sub: '', unit: '',
      value: '', quicks: [], result: null, payload: {}
    }
  },

  onLoad: function () {
    var self = this
    this._unKb = kb.watch(function (h) {
      if (h !== self.data.kb) self.setData({ kb: h })
    })
  },

  onUnload: function () {
    if (this._unKb) { this._unKb(); this._unKb = null }
  },

  onShow: function () {
    // 自定义 tabBar 不会自动跟随页面，进入时同步选中态
    this.syncTabBar(3)
    this.refresh()
    S.onReady(this.refresh.bind(this))
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    return share.app()
  },
  onShareTimeline: function () {
    return share.timeline()
  },

  refresh: function () {
    var goal = S.getGoal()
    var meta = S.getMeta()
    var u = S.getUser()
    var fit = D.diffDays(meta.startDate, D.today()) + 1
    var bmi = N.calcBMI(u.weight, u.height)
    var gIdx = u.gender === 'male' ? 0 : (u.gender === 'female' ? 1 : -1)
    var aIdx = ACT_KEYS.indexOf(u.activity)

    this.setData({
      goal: goal,
      goalSet: N.goalKcal(goal) > 0,
      kcalGoal: N.goalKcal(goal),

      startDate: meta.startDate,
      profile: S.getProfile(),
      user: u,

      genderText: gIdx === 0 ? '男' : (gIdx === 1 ? '女' : '未设置'),
      genderIdx: gIdx,

      actText: aIdx >= 0 ? ACT_LABELS[aIdx] : '未设置',
      actIdx: aIdx,

      bmi: bmi === null ? '' : bmi,
      bmr: N.calcBMR(u) || 0,
      tdee: N.calcTDEE(u) || 0,

      authState: S.getAuthState(),
      sync: syncView(S.getSyncState()),

      recordDays: S.allDates().filter(function (d) {
        var rec = S.getDay(d)
        var n = 0
        Object.keys(rec.items || {}).forEach(function (k) { n += (rec.items[k] || []).length })
        return n > 0
      }).length,

      fitDays: fit > 0 ? fit : 0,
      weekNum: fit > 0 ? Math.ceil(fit / 7) : 0
    })
  },

  /* 目标：点数字即改 */
  editGoal: function (e) {
    var key = e.currentTarget.dataset.key
    var goal = this.data.goal
    this.setData({
      ed: {
        show: true,
        title: '修改' + GOAL_LABEL[key] + '目标',
        sub: '目标热量 = 碳水×4 + 蛋白质×4 + 脂肪×9',
        unit: 'g',
        value: String(goal[key]),
        quicks: [],
        result: { c: goal.carb, p: goal.pro, f: goal.fat, k: this.data.kcalGoal },
        payload: { mode: 'goal', key: key }
      }
    })
  },

  /* 目标热量：点数字直接改，三项按现有占比等比缩放 */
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
        payload: { mode: 'kcalGoal' }
      }
    })
  },

  onEdInput: function (e) {
    var val = e.detail.value
    var p = e.detail.payload || {}

    // 输入过程只更新预览 result，绝不回写 value——
    // 回写 value 会经 numedit 的 observers 把 inner 重置回旧值，造成输入回弹。
    if (p.mode === 'body') return     // 身体数据没有即时换算预览

    if (p.mode === 'kcalGoal') {
      var L = Number(val) || 0
      var rg = L > 0 ? N.rescaleGoal(this.data.goal, L)
            : { carb: this.data.goal.carb, pro: this.data.goal.pro, fat: this.data.goal.fat, kcal: 0 }
      this.setData({ 'ed.result': { c: rg.carb, p: rg.pro, f: rg.fat, k: rg.kcal } })
    } else {
      var g = {
        carb: this.data.goal.carb,
        pro: this.data.goal.pro,
        fat: this.data.goal.fat
      }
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

  onEdConfirm: function (e) {
    var raw = e.detail.value
    var p = e.detail.payload || {}
    var ed = this.data.ed

    // 身体资料：非空、非负、区间校验
    if (p.mode === 'body') {
      var f = p.field
      var v = Number(raw)
      var msg = f === 'height' ? '身高需在 100-250cm'
        : (f === 'weight' ? '体重需在 25-300kg' : '年龄需在 10-100 岁')
      var bad = isNaN(v) || v <= 0
      if (f === 'height' && (v < 100 || v > 250)) bad = true
      if (f === 'weight' && (v < 25 || v > 300)) bad = true
      if (f === 'age' && (v < 10 || v > 100)) bad = true
      if (bad) {
        wx.showToast({ title: msg, icon: 'none' })
        return
      }
      var patch = {}
      if (f === 'height') patch.height = Math.round(v)
      else if (f === 'weight') patch.weight = Math.round(v * 10) / 10
      else patch.age = Math.round(v)
      S.saveUser(patch)
      ed.show = false
      this.setData({ ed: ed })
      this.refresh()
      return
    }

    if (p.mode === 'kcalGoal') {
      var L = Number(raw)
      if (isNaN(L) || !(L > 0) || L > 9999) {
        wx.showToast({ title: '请输入 1~9999 的热量', icon: 'none' })
        return
      }
      S.saveGoal(N.rescaleGoal(S.getGoal(), L))
    } else {
      var val = Number(raw)
      if (isNaN(val) || val < 0) val = 0
      var g = S.getGoal()
      g[p.key] = val
      g.kcal = Math.round(N.kcal(g.carb, g.pro, g.fat))   // 改三项时反算总热量
      S.saveGoal(g)
    }

    ed.show = false
    this.setData({ ed: ed })
    this.refresh()
  },

  /* 起始日 */
  onStartChange: function (e) {
    var meta = S.getMeta()
    meta.startDate = e.detail.value
    S.saveMeta(meta)
    this.refresh()
  },

  /* 身体资料：点行改数字 / 下拉选性别与活动量 */
  editBody: function (e) {
    var field = e.currentTarget.dataset.field
    var cfg = BODY_CFG[field]
    if (!cfg) return
    var u = this.data.user
    this.setData({
      ed: {
        show: true,
        title: cfg.title,
        sub: cfg.sub,
        unit: cfg.unit,
        value: u[field] ? String(u[field]) : '',
        quicks: [],
        result: null,
        payload: { mode: 'body', field: field }
      }
    })
  },

  onGenderChange: function (e) {
    var i = Number(e.detail.value)
    S.saveUser({ gender: i === 0 ? 'male' : 'female' })
    this.refresh()
  },

  onActChange: function (e) {
    var i = Number(e.detail.value)
    var key = ACT_KEYS[i]
    if (!key) return
    S.saveUser({ activity: key })
    this.refresh()
  },

  // 恢复默认食材：只把预置种子里被删掉的放回来，用户自建食物不受影响
  restorePreset: function () {
    var self = this
    wx.showModal({
      title: '恢复默认食材',
      content: '把预置食材里被删除的重新放回食物库。你自己新建的食物不受影响。',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        var res = S.restorePresetFoods()
        self.refresh()
        wx.showToast({
          title: '恢复 ' + res.added + ' 条 · 重置 ' + res.restored + ' 条',
          icon: 'none'
        })
      }
    })
  },

  // 主动登录（审核合规）：未登录时从「我的」页点登录进入，不强制、不弹窗
  goLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' })
  },

  logout: function () {
    var self = this
    wx.showModal({
      title: '退出登录',
      content: '退出后云端同步停止，本机记录仍会保留，可继续本机使用。',
      confirmColor: '#C9524F',
      success: function (r) {
        if (!r.confirm) return
        S.logout()
        self.refresh()
        wx.showToast({ title: '已退出登录', icon: 'none' })
      }
    })
  },

  retryConnect: function () {
    var self = this
    wx.showToast({ title: '正在连接云端', icon: 'none' })
    S.bootstrap().then(function () { self.refresh() })
  },

  /* 微信身份：头像昵称（现行合规方式，需用户主动触发） */
  onChooseAvatar: function (e) {
    var tmp = e.detail && e.detail.avatarUrl
    if (!tmp) return
    var self = this
    // 先显示本地临时图，上传成功后换成云端地址
    this.setData({ 'profile.avatarUrl': tmp })
    A.uploadAvatar(tmp).then(function (url) {
      if (!url) return
      S.saveProfile({ avatarUrl: url })
      self.setData({ 'profile.avatarUrl': url })
      wx.showToast({ title: '头像已保存', icon: 'success' })
    })
  },

  /* 昵称：点开底部抽屉输入（bindinput 实时收集，兼容原生微信昵称填入） */
  noop: function () { },

  editNickname: function () {
    this.setData({ nick: { show: true, draft: S.getProfile().nickname || '' } })
  },

  onNickInput: function (e) {
    this.setData({ 'nick.draft': e.detail.value })
  },

  closeNick: function () {
    wx.hideKeyboard && wx.hideKeyboard()
    this.setData({ 'nick.show': false })
  },

  saveNick: function () {
    var v = String(this.data.nick.draft || '').trim()
    S.saveProfile({ nickname: v })
    wx.hideKeyboard && wx.hideKeyboard()
    this.setData({ nick: { show: false, draft: '' }, profile: S.getProfile() })
    wx.showToast({ title: '已保存', icon: 'success' })
  },

  /* 数据管理 */
  exportData: function () {
    var dates = S.allDates()
    var lines = ['小谭减脂记录', '================']
    dates.forEach(function (d) {
      var rec = S.getDay(d)
      var parts = []
      // items 的 key 是餐次 id（bf/lu/di/sn…），导出文本要换成用户看得懂的餐名
      var mealName = {}
      S.getMeals(d).forEach(function (m) { mealName[m.id] = m.type })
      var tc = 0, tp = 0, tf = 0
      Object.keys(rec.items || {}).forEach(function (k) {
        var arr = (rec.items[k] || []).map(function (e) {
          var nut = N.calcFoodIntake(e)
          tc += nut.c; tp += nut.p; tf += nut.f
          return e.name + ' ' + e.g + 'g'
        })
        if (arr.length) parts.push((mealName[k] || k) + '：' + arr.join('、'))
      })
      if (!parts.length) return
      lines.push(D.dowName(d) + ' ' + d)
      lines.push('  ' + parts.join(' | '))
      lines.push('  碳水 ' + N.r1(tc) + 'g / 蛋白 ' + N.r1(tp) + 'g / 脂肪 ' + N.r1(tf) + 'g / ' + Math.round(N.kcal(tc, tp, tf)) + 'kcal')
    })
    var text = lines.join('\n')
    wx.setClipboardData({
      data: text,
      success: function () {
        wx.showToast({ title: '已复制', icon: 'success' })
      }
    })
  },

  clearFoods: function () {
    var self = this
    wx.showModal({
      title: '清空食物库',
      content: '食物会从列表隐藏，历史记录保留。之后可以用「恢复默认食材」把预置项找回来。',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.clearFoods()
        self.refresh()
        wx.showToast({ title: '已清空', icon: 'success' })
      }
    })
  },

  clearAll: function () {
    wx.showModal({
      title: '清空全部记录',
      content: '所有日期的饮食记录都会被删除，不可恢复',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.clearAll()
        wx.showToast({ title: '已清空', icon: 'success' })
      }
    })
  },

  /* 备份 / 恢复 / 导出 */
  exportBackup: function () {
    wx.navigateTo({ url: '/subpackages/export/pages/exporter/exporter?type=json' })
  },

  exportExcel: function () {
    if (!S.allDates().length) {
      wx.showToast({ title: '暂无记录', icon: 'none' })
      return
    }
    wx.navigateTo({ url: '/subpackages/export/pages/exporter/exporter?type=xlsx' })
  },

  importBackup: function () {
    var self = this
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['json'],
      success: function (res) {
        var p = res.tempFiles[0].path
        wx.getFileSystemManager().readFile({
          filePath: p,
          encoding: 'utf-8',
          success: function (r) {
            var snap = null
            try { snap = JSON.parse(r.data) } catch (e) { snap = null }
            if (!snap || snap._app !== 'diet-mp') {
              wx.showToast({ title: '不是本应用的备份文件', icon: 'none' })
              return
            }
            wx.showModal({
              title: '从备份恢复',
              content: '会覆盖当前的记录、食物库与目标设置，确定继续？',
              confirmColor: '#B0602F',
              success: function (m) {
                if (!m.confirm) return
                try {
                  S.restore(snap)
                  wx.showToast({ title: '已恢复', icon: 'success' })
                  self.refresh()
                } catch (e2) {
                  wx.showToast({ title: '恢复失败', icon: 'none' })
                }
              }
            })
          },
          fail: function () {
            wx.showToast({ title: '读取失败', icon: 'none' })
          }
        })
      }
    })
  }
})

// 把同步状态翻译成一句人话
function syncView(st) {
  st = st || { state: 'ok' }
  if (st.state === 'offline') return { state: 'offline', text: st.error || '未连接云端，数据只存本机' }
  if (st.state === 'busy') return { state: 'busy', text: '正在同步 ' + st.pending + ' 项…' }
  if (st.state === 'dirty') return { state: 'dirty', text: '有改动未上传' + (st.error ? '：' + st.error : '，下次打开会自动重试') }
  return { state: 'ok', text: '云端已同步' }
}
