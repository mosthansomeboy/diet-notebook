var S = require('../../utils/store.js')
var N = require('../../utils/nutri.js')
var DB = require('../../utils/footdb.js')
var kb = require('../../utils/kb.js')
var FZ = require('../../utils/fuzzy.js')
var share = require('../../utils/share.js')

Page({
  // 自定义 tabBar 选中态（0 今日 / 1 食物库 / 2 记录 / 3 我的）
  syncTabBar: function (n) {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ cur: n })
    }
  },
  data: {
    kw: '',
    cur: '常用',
    cats: ['常用', '全部'].concat(DB.CATS),
    list: [],
    total: 0,
    swipeOpen: '',
    kb: 0
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    return share.app({ title: '食卡日记的食物库：碳水 / 蛋白 / 脂肪一眼看清' })
  },
  onShareTimeline: function () {
    return share.timeline({ title: '食卡日记的食物库：碳水 / 蛋白 / 脂肪一眼看清' })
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
    this.syncTabBar(1)
    this.loadList()
    S.onReady(this.loadList.bind(this))
  },

  loadList: function () {
    var kw = (this.data.kw || '').trim().toLowerCase()
    var cur = this.data.cur
    // 已删除的不出现在列表；预置与自建一起参与搜索与筛选
    var all = S.getFoodsVisible()
    var view = all.map(function (f) {
      return {
        id: f.id, name: f.name, cat: f.cat,
        c: f.c, p: f.p, f: f.f,
        use: f.use || 0, builtin: !!f.builtin,
        src: f.src || '',
        kj: f.kj || 0,
        k: N.kcalOf(f)
      }
    })

    var list
    if (kw) {
      // 有搜索词：跳过分类，直接在全部食物里搜（中文+全拼+首字母）
      list = view.filter(function (f) { return FZ.match(f, kw) })
    } else if (cur === '常用') {
      var used = view.filter(function (f) { return f.use > 0 })
      if (used.length) {
        list = used.sort(function (a, b) { return b.use - a.use }).slice(0, 40)
      } else {
        // 新用户还没有任何使用记录时，「常用」不能是空的，先给前 12 条食物
        list = view.slice(0, 12)
      }
    } else if (cur !== '全部') {
      list = view.filter(function (f) { return f.cat === cur })
    } else {
      list = view.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'zh') })
    }

    this.setData({
      list: list,
      total: all.length,
      swipeOpen: ''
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

  openFood: function (e) {
    wx.navigateTo({ url: '/pages/foodedit/foodedit?id=' + e.currentTarget.dataset.id })
  },

  /* ============ 左滑删除 ============ */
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
    var used = S.countFoodUsage(id)
    wx.showModal({
      title: '删除「' + f.name + '」',
      content: used > 0
        ? ('该食物已在 ' + used + ' 条记录中使用，删除后历史记录仍保留数据')
        : '删除后不在食物库显示，历史记录不受影响',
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

  /* ============ 新建食物：由悬浮球组件承载跳转 ============ */

  onFoodSaved: function () {
    this.loadList()
  }
})
