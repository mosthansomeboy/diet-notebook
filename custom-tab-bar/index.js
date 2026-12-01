// 自定义 TabBar：4 个导航项 + 正中「食小卡」凸起按钮
//
// 为什么自定义：原生 tabBar 是系统原生层，永远压在页面内容之上，
// 半屏抽屉的输入框会被它盖住（改 z-index 无效）。改自定义后 tabBar 变为
// 页面内的普通节点，抽屉才能稳定盖在其上，输入框始终可点。
//
// 层级：tabBar 500 < 对话抽屉 600（见 components/sheet 的 .sm-mask）
var kb = require('../utils/kb.js')

var ITEMS = [
  { idx: 0, text: '今日', url: '/pages/index/index' },
  { idx: 1, text: '食物库', url: '/pages/foods/foods' },
  { idx: 2, text: '记录', url: '/pages/calendar/calendar' },
  { idx: 3, text: '我的', url: '/pages/mine/mine' }
]

Component({
  data: {
    cur: 0,
    open: false,
    boxH: 0,
    lift: 0
  },

  lifetimes: {
    attached: function () {
      var win = {}
      try {
        win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      } catch (e) {}
      this._vh = win.windowHeight || 667
      this._kb = 0
      this.watchKb()
    },
    detached: function () {
      if (this._unKb) {
        this._unKb()
        this._unKb = null
      }
    }
  },

  methods: {
    watchKb: function () {
      var self = this
      this._unKb = kb.watch(function (h) {
        self._kb = h || 0
        if (self.data.open) self.relayout()
      })
    },

    // 抽屉高度：键盘弹起时收缩并整体上抬，保证输入框落在键盘之上
    relayout: function () {
      var vh = this._vh
      var kbH = this._kb || 0
      var base = Math.round(vh * 0.66)
      var h = Math.max(260, Math.min(base, vh - kbH - 12))
      this.setData({ boxH: h, lift: kbH })
    },

    onTap: function (e) {
      var idx = Number(e.currentTarget.dataset.idx)
      var item = ITEMS[idx]
      if (!item) return
      wx.switchTab({ url: item.url })
    },

    onAi: function () {
      if (this.data.open) return
      this.setData({ open: true })
      this.relayout()
    },

    onClose: function () {
      this.setData({ open: false, lift: 0 })
    },

    onFull: function () {
      this.setData({ open: false, lift: 0 })
      wx.navigateTo({ url: '/pages/ai/ai' })
    }
  }
})
