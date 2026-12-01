var S = require('../../utils/store.js')
var A = require('../../utils/avatar.js')
var share = require('../../utils/share.js')

Page({
  data: {
    statusBar: 20,
    nickname: '',
    avatarUrl: '',
    checking: true,   // 正在等云端登录结果
    cloudOk: false    // 云端是否可用（拿到 openid）
  },

  onLoad: function () {
    var self = this
    var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    this.setData({ statusBar: (info && info.statusBarHeight) || 20 })

    // 已登录（云或本机模式）：直接进首页。
    // tabBar 页只能用 switchTab，navigateTo / redirectTo 会失败。
    if (S.isAuthed()) {
      wx.switchTab({ url: '/pages/index/index' })
      return
    }

    var p = S.getProfile()
    this.setData({ nickname: p.nickname || '', avatarUrl: p.avatarUrl || '' })

    var done = false
    function settle(res) {
      if (done) return
      done = true
      var openid = (res && res.openid) || S.getOpenid()
      self.setData({ checking: false, cloudOk: !!openid })
    }
    // app.js 的 bootstrap 已在启动时发起，这里只是等它的结果，不重复请求
    S.authReady().then(settle, function () { settle(null) })
    // 兜底：云函数卡住时不让用户一直看加载态
    setTimeout(function () { settle(null) }, 5000)
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    // 登录页分享一律回首页，不把别人引到登录流程里
    return share.app()
  },
  onShareTimeline: function () {
    return share.timeline()
  },

  onAvatar: function (e) {
    var tmp = e.detail && e.detail.avatarUrl
    if (!tmp) return
    var self = this
    this.setData({ avatarUrl: tmp })
    A.uploadAvatar(tmp).then(function (url) {
      if (url) self.setData({ avatarUrl: url })
    })
  },

  onNick: function (e) {
    this.setData({ nickname: e.detail.value })
  },

  // 写资料 + 进首页。调用前必须已 markAuthed（cloud / local），
  // 保证首页 onLoad/onShow 的 isAuthed() 一定为 true，不会误弹回登录页。
  saveAndGo: function () {
    var nick = String(this.data.nickname || '').trim()
    var av = String(this.data.avatarUrl || '')
    if (nick || av) S.saveProfile({ nickname: nick, avatarUrl: av })
    wx.switchTab({ url: '/pages/index/index' })
  },

  /* ---------------- 登录进入（防重复点击 + 超时兜底） ---------------- */
  _busy: false,
  enter: function () {
    if (this._busy) return          // 登录流程进行中，忽略第二次点击
    if (this.data.checking) {
      wx.showToast({ title: '正在连接云端…', icon: 'none', duration: 800 })
      return
    }
    if (this.data.cloudOk) {
      // 云端已拿到 openid：先写登录态，再进首页
      this._busy = true
      S.markAuthed('cloud', S.getOpenid())
      this.saveAndGo()
      this._busy = false
      return
    }
    // 还没拿到 openid（含刚退出登录）：先重连一次，再决定是否用本机模式
    this.connectThenEnter()
  },

  connectThenEnter: function () {
    var self = this
    if (this._busy) return
    this._busy = true
    this.setData({ checking: true })

    var settled = false
    function finish() { if (!settled) { settled = true; self._busy = false } }
    // 超时兜底：云端过慢时给出降级选项，不让用户一直卡在「正在连接」
    var timer = setTimeout(function () {
      if (settled) return
      settled = true
      self._busy = false
      self.setData({ checking: false })
      self.askLocal()
    }, 10000)

    S.bootstrap().then(function (a) {
      finish()
      clearTimeout(timer)
      var openid = (a && a.openid) || S.getOpenid()
      self.setData({ checking: false, cloudOk: !!openid })
      if (!openid) { self.askLocal(); return }
      S.markAuthed('cloud', openid)
      self.saveAndGo()
    }).catch(function () {
      finish()
      clearTimeout(timer)
      self.setData({ checking: false })
      self.askLocal()
    })
  },

  askLocal: function () {
    var self = this
    wx.showModal({
      title: '云端暂时连不上',
      content: '可以先用本机模式记录，数据只存在这台手机，连上后再同步。',
      confirmText: '用本机模式',
      cancelText: '再试一次',
      confirmColor: '#B0602F',
      success: function (r) {
        if (r.confirm) {
          S.markLocal()
          self.saveAndGo()
        } else {
          self.connectThenEnter()
        }
      }
    })
  },

  skip: function () {
    S.markLocal()
    this.saveAndGo()
  }
})
