var S = require('../../utils/store.js')
var N = require('../../utils/nutri.js')
var D = require('../../utils/date.js')
var DB = require('../../utils/footdb.js')
var kb = require('../../utils/kb.js')
var FZ = require('../../utils/fuzzy.js')
var share = require('../../utils/share.js')

Page({
  // 阻止点击弹层内部时冒泡到遮罩（遮罩上绑了 closeGram）
  noop: function () { },

  data: {
    date: '',
    mealId: 'bf',
    mealType: '早餐',
    kw: '',
    cur: '常用',
    cats: ['常用', '全部'].concat(DB.CATS),
    list: [],
    added: 0,
    kb: 0,
    swipeOpen: '',   // 左滑删除：当前展开的食物 id
    gram: {
      show: false, name: '', fid: '',
      c100: 0, p100: 0, f100: 0, kj100: 0,
      g: '100', c: 0, p: 0, f: 0, k: 0, quicks: []
    }
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    // 选食物页属于中途流程，分享回首页
    return share.app()
  },
  onShareTimeline: function () {
    return share.timeline()
  },

  onLoad: function (q) {
    // mealId 是入库用的餐次 id（bf/lu/di/sn…）；mn 只用于标题显示（加餐可能是自定义名）
    var mealId = q.mealId || 'bf'
    var mealName = decodeURIComponent(q.mn || '早餐')
    this.setData({
      date: q.date || D.today(),
      mealId: mealId,
      mealType: mealName
    })
    wx.setNavigationBarTitle({ title: '添加到' + mealName })

    var self = this
    this._unKb = kb.watch(function (h) {
      if (h !== self.data.kb) self.setData({ kb: h })
    })
  },

  onUnload: function () {
    if (this._unKb) { this._unKb(); this._unKb = null }
  },

  onShow: function () {
    this.loadList()
    S.onReady(this.loadList.bind(this))
  },

  /* ============ 列表 ============ */
  loadList: function () {
    var kw = (this.data.kw || '').trim().toLowerCase()
    var cur = this.data.cur
    // 已删除的不出现在列表；预置与自建一起参与搜索与筛选
    var all = S.getFoodsVisible().map(function (f) {
      return {
        id: f.id, name: f.name, cat: f.cat,
        c: f.c, p: f.p, f: f.f, tip: f.tip,
        use: f.use || 0, builtin: !!f.builtin,
        src: f.src || '',
        kj: f.kj || 0,
        k: N.kcalOf(f)
      }
    })

    var list
    if (kw) {
      // 有搜索词：跳过分类，直接在全部食物里搜（中文+全拼+首字母）
      list = all.filter(function (f) { return FZ.match(f, kw) })
    } else if (cur === '常用') {
      var used = all.filter(function (f) { return f.use > 0 })
      if (used.length) {
        list = used.sort(function (a, b) { return b.use - a.use }).slice(0, 40)
      } else {
        // 新用户还没有使用记录时，「常用」不能是空的，先给前 12 条食物
        list = all.slice(0, 12)
      }
    } else if (cur !== '全部') {
      list = all.filter(function (f) { return f.cat === cur })
    } else {
      list = all.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'zh') })
    }

    this.setData({ list: list, swipeOpen: '' })
  },

  /* ============ 左滑删除（自定义食物） ============ */
  onSwipeOpen: function (e) {
    this.setData({ swipeOpen: e.detail.name })
  },

  onSwipeClose: function (e) {
    if (this.data.swipeOpen === e.detail.name) this.setData({ swipeOpen: '' })
  },

  onSwipeDel: function (e) {
    var id = e.detail && e.detail.name
    var self = this
    var f = id && S.findFood(id)
    if (!f) { this.setData({ swipeOpen: '' }); return }
    wx.showModal({
      title: '删除「' + f.name + '」',
      content: '食物库里会移除；已记录的餐食保留当前数值，不再跟随更新',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.removeFood(id)
        self.setData({ swipeOpen: '' })
        self.loadList()
        wx.showToast({ title: '已删除', icon: 'success' })
      }
    })
  },

  onKw: function (e) {
    this.setData({ kw: e.detail.value })
    this.loadList()
  },

  // 点搜索框右侧的清除按钮
  clearKw: function () {
    this.setData({ kw: '' })
    this.loadList()
  },

  tapCat: function (e) {
    // 点分类时清空搜索词，回到分类模式（避免「分类内搜索」）
    this.setData({ cur: e.currentTarget.dataset.c, kw: '' })
    this.loadList()
  },

  /* ============ 选食物 → 输入克重 ============ */
  tapFood: function (e) {
    var i = Number(e.currentTarget.dataset.i)
    var f = this.data.list[i]
    if (!f) return
    var tg = tipGrams(f.tip)
    this._gDraft = String(tg)
    this.setData({
      gram: {
        show: true, name: f.name, fid: f.id,
        c100: f.c, p100: f.p, f100: f.f, kj100: f.kj || 0,
        g: String(tg),
        c: 0, p: 0, f: 0, k: 0,
        quicks: quicksOf(tg)
      }
    })
    this.recalc(String(tg))
  },

  onGramInput: function (e) {
    this.recalc(e.detail.value)
  },

  tapQuick: function (e) {
    var v = String(e.currentTarget.dataset.v)
    this._gDraft = v
    // 点快捷值不是「输入中」，这里可以安全地把值写回输入框
    this.setData({ 'gram.g': v })
    this.recalc(v)
  },

  // 输入过程中只更新派生结果，绝不回写 gram.g。
  // 一旦 setData 正在输入的字段，value="{{gram.g}}" 会被重新下发，输入框就回弹（和 foodedit 同一个原因）。
  recalc: function (val) {
    var v = String(val === undefined || val === null ? '' : val)
    this._gDraft = v
    var g = this.data.gram
    var nut = N.calcFoodIntake({ c100: g.c100, p100: g.p100, f100: g.f100, kj100: g.kj100, g: v })
    this.setData({ 'gram.c': nut.c, 'gram.p': nut.p, 'gram.f': nut.f, 'gram.k': nut.kcal })
  },

  closeGram: function () {
    wx.hideKeyboard && wx.hideKeyboard()
    this._gDraft = undefined
    this.setData({ 'gram.show': false })
  },

  confirmGram: function () {
    var g = this.data.gram
    // 用户输完直接点「加入」时 input 未必先 blur，所以优先取草稿
    var rawG = (this._gDraft === undefined || this._gDraft === null) ? g.g : this._gDraft
    var gram = Number(rawG)
    if (isNaN(gram) || gram <= 0) {
      wx.showToast({ title: '请输入克重', icon: 'none' })
      return
    }
    S.addEntry(this.data.date, this.data.mealId, {
      fid: g.fid, name: g.name, g: gram,
      c100: g.c100, p100: g.p100, f100: g.f100, kj100: g.kj100
    })
    wx.hideKeyboard && wx.hideKeyboard()
    this._gDraft = undefined
    this.setData({ 'gram.show': false, added: this.data.added + 1 })
    wx.showToast({ title: g.name + ' ' + gram + 'g 已加入', icon: 'none' })
    this.loadList()
  },

  /* ============ 新建食物：由悬浮球组件承载跳转 ============ */

  // 从 foodedit 保存回来：直接弹出克重输入，不用再找一遍
  onFoodSaved: function (food) {
    this.loadList()
    if (!food) return
    var list = this.data.list
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === food.id) {
        var tg = tipGrams(food.tip)
        this.setData({
          gram: {
            show: true, name: food.name, fid: food.id,
            c100: food.c, p100: food.p, f100: food.f, kj100: food.kj || 0,
            g: String(tg), c: 0, p: 0, f: 0, k: 0, quicks: quicksOf(tg)
          }
        })
        this.recalc(String(tg))
        return
      }
    }
  },

  done: function () {
    wx.navigateBack()
  }
})

function tipGrams(tip) {
  if (!tip) return 100
  var m = String(tip).match(/([0-9]+(?:\.[0-9]+)?)\s*g/)
  if (m) {
    var v = parseFloat(m[1])
    if (v > 0 && v < 1000) return Math.round(v)
  }
  return 100
}

function quicksOf(base) {
  var out = [], uniq = {}
  ;[base, base * 2, base * 3, 50, 100, 150, 200].forEach(function (n) {
    n = Math.round(n)
    if (n > 0 && !uniq[n]) { uniq[n] = 1; out.push(n) }
  })
  out.sort(function (a, b) { return a - b })
  return out.slice(0, 5)
}
