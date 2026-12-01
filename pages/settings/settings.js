var S = require('../../utils/store.js')
var N = require('../../utils/nutri.js')
var U = require('../../utils/unit.js')
var D = require('../../utils/date.js')

var ACT_KEYS = ['sedentary', 'light', 'moderate', 'active', 'veryActive']
var ACT_LABELS = ACT_KEYS.map(function (k) { return N.ACTIVITY_LABEL[k] })

// 数字项：单位/区间随「体重单位」切换
var NUM_CFG = {
  age: { title: '年龄', unit: '岁', sub: '10-100 岁，用于基础代谢公式' },
  height: { title: '身高', unit: 'cm', sub: '100-250cm，用于 BMI 与基础代谢' },
  weight: { title: '体重', unit: 'kg', sub: '25-300kg，用于目标热量与三大营养素' },
  bodyFat: { title: '体脂率', unit: '%', sub: '3-60%，只用于展示' }
}

Page({
  data: {
    user: { gender: '', height: 0, weight: 0, age: 0, activity: '', bodyFat: 0, school: '', weeklyLoss: 0.25, weightUnit: 'kg', reminderOn: false, reminderTime: '' },

    genderText: '',
    genderIdx: -1,
    genderRange: ['男', '女'],

    actText: '',
    actIdx: -1,
    actLabels: ACT_LABELS,

    unitLabel: 'kg',
    weightText: '未设置',
    startDate: '',

    schoolSheet: { show: false, draft: '' },
    sync: { state: 'ok', text: '' },
    authState: 'guest',

    ed: {
      show: false, title: '', sub: '', unit: '',
      value: '', quicks: [], result: null, payload: {}
    }
  },

  onLoad: function () {
    var now = new Date()
    var pad = function (n) { return (n < 10 ? '0' : '') + n }
    this._defaultTime = pad(now.getHours()) + ':' + pad(now.getMinutes())
  },

  onShow: function () {
    this.refresh()
    S.onReady(this.refresh.bind(this))
  },

  refresh: function () {
    var u = S.getUser()
    var gIdx = u.gender === 'male' ? 0 : (u.gender === 'female' ? 1 : -1)
    var aIdx = ACT_KEYS.indexOf(u.activity)
    this.setData({
      user: u,
      genderText: gIdx === 0 ? '男' : (gIdx === 1 ? '女' : '未设置'),
      genderIdx: gIdx,
      actText: aIdx >= 0 ? ACT_LABELS[aIdx] : '未设置',
      actIdx: aIdx,
      unitLabel: U.label(),
      weightText: u.weight ? (U.toDisp(u.weight) + ' ' + U.label()) : '未设置',
      startDate: S.getMeta().startDate,
      authState: S.getAuthState(),
      sync: syncView(S.getSyncState())
    })
  },

  /* ============ 个人资料 ============ */
  onGenderChange: function (e) {
    var i = Number(e.detail.value)
    S.saveUser({ gender: i === 0 ? 'male' : 'female' }, { keepGoal: true })
    this.refresh()
    wx.showToast({ title: '已保存', icon: 'success' })
  },

  onActChange: function (e) {
    var i = Number(e.detail.value)
    var key = ACT_KEYS[i]
    if (!key) return
    S.saveUser({ activity: key }, { keepGoal: true })
    this.refresh()
    wx.showToast({ title: '已保存', icon: 'success' })
  },

  onStartChange: function (e) {
    var meta = S.getMeta()
    meta.startDate = e.detail.value
    S.saveMeta(meta)
    this.refresh()
  },

  // 数字项走 numedit：mode 用 settings 前缀，避免与目标编辑的 payload 撞
  editNum: function (e) {
    var field = e.currentTarget.dataset.field
    var cfg = NUM_CFG[field]
    if (!cfg) return
    var u = this.data.user
    var isWeight = field === 'weight'
    this.setData({
      ed: {
        show: true,
        title: cfg.title,
        sub: cfg.sub,
        unit: isWeight ? U.label() : cfg.unit,
        value: isWeight ? (u.weight ? String(U.toDisp(u.weight)) : '') : (u[field] ? String(u[field]) : ''),
        quicks: [],
        result: null,
        payload: { mode: 'settings', field: field }
      }
    })
  },

  onEdInput: function () {
    // 数字项没有即时换算预览
  },

  onEdCancel: function () {
    this.setData({ 'ed.show': false })
  },

  onEdConfirm: function (e) {
    var raw = e.detail.value
    var p = (e.detail && e.detail.payload) || {}
    if (p.mode !== 'settings') return
    var f = p.field
    var v = Number(raw)
    var bad = isNaN(v) || v <= 0
    var lo = 0, hi = 0
    if (f === 'height') { lo = 100; hi = 250 }
    if (f === 'age') { lo = 10; hi = 100 }
    if (f === 'bodyFat') { lo = 3; hi = 60 }
    if (f === 'weight') {
      lo = U.isJin() ? 50 : 25
      hi = U.isJin() ? 600 : 300
    }
    if (lo && (v < lo || v > hi)) bad = true
    if (bad) {
      wx.showToast({ title: NUM_CFG[f].title + '需在 ' + lo + '~' + hi + NUM_CFG[f].unit, icon: 'none' })
      return
    }
    var patch = {}
    if (f === 'weight') patch.weight = U.fromDisp(v)
    else if (f === 'height' || f === 'age') patch[f] = Math.round(v)
    else patch[f] = Math.round(v * 10) / 10
    S.saveUser(patch, { keepGoal: true })
    this.setData({ 'ed.show': false })
    this.refresh()
    wx.showToast({ title: '已保存', icon: 'success' })
  },

  /* 学校：文本，用底部抽屉输入 */
  editSchool: function () {
    this.setData({ schoolSheet: { show: true, draft: this.data.user.school || '' } })
  },
  closeSchool: function () {
    this.setData({ 'schoolSheet.show': false })
  },
  onSchoolInput: function (e) {
    this.setData({ 'schoolSheet.draft': e.detail.value })
  },
  saveSchool: function () {
    S.saveUser({ school: String(this.data.schoolSheet.draft || '').trim() }, { keepGoal: true })
    this.setData({ 'schoolSheet.show': false })
    this.refresh()
    wx.showToast({ title: '已保存', icon: 'success' })
  },

  /* ============ 单位 ============ */
  setUnit: function (e) {
    var v = e.currentTarget.dataset.v
    if (v !== 'jin' && v !== 'kg') return
    S.saveUser({ weightUnit: v }, { keepGoal: true })
    this.refresh()
    wx.showToast({ title: v === 'jin' ? '已切换为斤' : '已切换为公斤', icon: 'none' })
  },

  /* ============ 提醒 ============ */
  toggleReminder: function () {
    var on = !this.data.user.reminderOn
    S.saveUser({ reminderOn: on }, { keepGoal: true })
    this.setData({ 'user.reminderOn': on })
    wx.showToast({ title: on ? '已开启每日提醒' : '已关闭提醒', icon: 'none' })
  },
  onTimeChange: function (e) {
    var t = e.detail.value
    S.saveUser({ reminderTime: t, reminderOn: true }, { keepGoal: true })
    this.refresh()
    wx.showToast({ title: '提醒时间 ' + t, icon: 'none' })
  },

  /* ============ 同步与重算 ============ */
  retryConnect: function () {
    var self = this
    wx.showToast({ title: '正在连接云端', icon: 'none' })
    S.bootstrap().then(function () { self.refresh() })
  },
  // 只有这里显式走 auto，允许按资料覆盖目标
  recalc: function () {
    var g = S.applyAutoGoal()
    this.refresh()
    wx.showToast({
      title: g ? '已按资料重算目标' : '资料不全，无法计算',
      icon: 'none'
    })
  }
})

function syncView(st) {
  st = st || { state: 'ok' }
  if (st.state === 'offline') return { state: 'offline', text: st.error || '未连接云端，数据只存本机' }
  if (st.state === 'busy') return { state: 'busy', text: '正在同步 ' + st.pending + ' 项…' }
  if (st.state === 'dirty') return { state: 'dirty', text: '有改动未上传' + (st.error ? '：' + st.error : '，下次打开会自动重试') }
  return { state: 'ok', text: '云端已同步' }
}
