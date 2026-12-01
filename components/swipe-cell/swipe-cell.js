// 左滑出删除键：内容层位移 + 右侧绝对定位的删除区
// 只监听 touch，不写 catchtouchmove —— 否则会吃掉页面纵向滚动。
// 手势靠「方向锁」区分：横向位移明显大于纵向才接管，否则立刻放手。
Component({
  properties: {
    name: { type: String, value: '' },      // 本行唯一标识
    active: { type: String, value: '' },    // 父级记录「当前展开的是谁」，同屏只开一行
    width: { type: Number, value: 140 },    // 删除区宽度（rpx）
    readonly: { type: Boolean, value: false } // 只读：不渲染删除区、不接管左滑（预置食材用）
  },

  data: {
    dx: 0,
    dragging: false,
    aw: 70                // 删除区宽度（px），attached 里按屏宽折算
  },

  observers: {
    'active': function (v) {
      // 别的行被打开 → 自己收起
      if (v !== this.data.name && this.data.dx !== 0) {
        this.setData({ dx: 0, dragging: false })
      }
    }
  },

  lifetimes: {
    attached: function () {
      var w = 375
      try {
        var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        w = (info && info.windowWidth) || 375
      } catch (e) { }
      // rpx -> px：1px = 750 / windowWidth rpx
      this.setData({ aw: Math.round(this.data.width * w / 750) })
    }
  },

  methods: {
    onStart: function (e) {
      if (this.data.readonly) return
      var t = e.touches && e.touches[0]
      if (!t) return
      this._x = t.clientX
      this._y = t.clientY
      this._base = this.data.dx
      this._lock = ''            // '' 未定 | 'h' 横向 | 'v' 纵向
      this._t0 = Date.now()
    },

    onMove: function (e) {
      if (this._lock === 'v') return
      var t = e.touches && e.touches[0]
      if (!t) return
      var dx = t.clientX - this._x
      var dy = t.clientY - this._y

      if (!this._lock) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return    // 手指抖动，先不动
        if (Math.abs(dx) > Math.abs(dy) * 1.2) this._lock = 'h'
        else { this._lock = 'v'; return }                   // 判定纵向：立刻放弃，且不 setData
      }

      var next = this._base + dx
      var aw = this.data.aw
      if (next > 0) next = 0
      if (next < -aw) next = -aw
      if (Math.abs(next - this.data.dx) < 2) return
      this.setData({ dx: next, dragging: true })
    },

    onEnd: function () {
      if (this._lock !== 'h') {
        this._lock = ''
        if (this.data.dragging) this.setData({ dragging: false })
        return
      }
      var aw = this.data.aw
      var dx = this.data.dx
      var moved = dx - this._base
      var fast = (Date.now() - this._t0) < 250
      var open = (fast && Math.abs(moved) > 20) ? (moved < 0) : (Math.abs(dx) > aw * 0.4)

      if (open) {
        this.setData({ dx: -aw, dragging: false })
        this.triggerEvent('open', { name: this.data.name })
      } else {
        this.setData({ dx: 0, dragging: false })
        this.triggerEvent('close', { name: this.data.name })
      }
      this._lock = ''
    },

    // 展开状态下点内容区：只收起，不触发内容里的按钮
    onCoverTap: function () {
      if (this.data.dx >= 0) return
      this.setData({ dx: 0, dragging: false })
      this.triggerEvent('close', { name: this.data.name })
    },

    onDel: function () {
      this.setData({ dx: 0, dragging: false })
      this.triggerEvent('del', { name: this.data.name })
    }
  }
})
