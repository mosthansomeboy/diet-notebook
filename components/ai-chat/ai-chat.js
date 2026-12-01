// 食小卡 · 对话面板（自包含）
// 订阅 utils/ai.js 的内核事件，自己不持有任何请求逻辑；
// 全屏页与半屏抽屉都只写一个 <ai-chat/>，避免两套实现漂移。
var ai = require('../../utils/ai.js')
var kb = require('../../utils/kb.js')

Component({
  options: {
    // 允许外部用 class 调整宿主尺寸（抽屉与页面高度不同）
    addGlobalClass: false
  },

  properties: {
    // 抽屉态：压缩垂直留白，首屏尽量多露消息
    compact: { type: Boolean, value: false },
    // 是否自行做键盘避让：全屏页要；抽屉里由外层 sheet 上抬，避免双重补偿
    keyboardAware: { type: Boolean, value: true }
  },

  data: {
    msgs: [],
    busy: false,
    input: '',
    canSend: false,
    intoView: '',
    quicks: [],
    kb: 0,
    padB: '',
    kbOn: false
  },

  lifetimes: {
    attached: function () {
      var self = this
      this._off = ai.subscribe(function (e) { self.onKernel(e) })
      this.setData({ quicks: ai.QUICKS })
      ai.ensureHello()
      this.sync()
      this._unKb = kb.watch(function (h) {
        self.applyKb(h)
      })
    },
    detached: function () {
      if (this._off) {
        this._off()
        this._off = null
      }
      if (this._unKb) {
        this._unKb()
        this._unKb = null
      }
    }
  },

  methods: {
    // 键盘高度 → 底部内边距。textarea 已关掉 adjust-position，
    // 否则系统会再滚一次页面，形成双重位移。
    applyKb: function (h) {
      var on = this.data.keyboardAware && h > 0
      this.setData({
        kb: h || 0,
        kbOn: on,
        padB: on ? 'padding-bottom:' + h + 'px;' : ''
      })
    },
    lastIntoView: function (list) {
      if (!list || !list.length) return ''
      return 'm' + list[list.length - 1].id
    },

    sync: function () {
      var s = ai.state()
      this.setData({
        msgs: s.msgs,
        busy: s.busy,
        intoView: this.lastIntoView(s.msgs)
      })
    },

    // 内核事件：patch 走路径级 setData，append/reset 整表同步
    onKernel: function (e) {
      if (e.type === 'patch') {
        var i = e.index
        var row = e.msgs[i] || {}
        var upd = { busy: e.busy, intoView: 'm' + row.id }
        for (var k in e.patch) {
          if (!e.patch.hasOwnProperty(k)) continue
          upd['msgs[' + i + '].' + k] = e.patch[k]
        }
        this.setData(upd)
        return
      }
      this.sync()
    },

    onInput: function (e) {
      var v = e.detail.value || ''
      this.setData({ input: v, canSend: !!v.trim() })
    },

    tapQuick: function (e) {
      var q = e.currentTarget.dataset.q || ''
      if (!q || this.data.busy) return
      ai.send(q)
    },

    send: function () {
      var q = (this.data.input || '').trim()
      if (!q || this.data.busy) return
      this.setData({ input: '', canSend: false })
      ai.send(q)
    }
  }
})
