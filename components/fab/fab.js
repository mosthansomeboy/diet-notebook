// 可拖动悬浮球组件：点击跳转、拖动贴边、记住左右位置
// 纯原生 touch 实现，不依赖 movable-area，不拦截页面其他区域手势
Component({
  properties: {
    // 点击跳转地址；传空字符串则不跳转
    url: {
      type: String,
      value: '/pages/foodedit/foodedit'
    },
    // 按钮直径（rpx）
    size: {
      type: Number,
      value: 112
    },
    // 是否显示（false 时仅 CSS 隐藏，组件常驻不销毁，避免真机重建丢失）
    show: {
      type: Boolean,
      value: true
    }
  },

  data: {
    x: 0,          // left（px）
    y: 0,          // top（px）
    snap: false    // 是否处于吸附动画态
  },

  lifetimes: {
    attached: function () {
      this._calcBounds()
      this._restorePos()
    }
  },

  methods: {
    // 计算可移动范围（px）
    _calcBounds: function () {
      var sys = wx.getSystemInfoSync()
      var W = sys.windowWidth
      var H = sys.windowHeight
      var size = this.data.size * W / 750
      // 顶部：导航栏胶囊下方
      var topMin = 80
      try {
        var menu = wx.getMenuButtonBoundingClientRect()
        if (menu && menu.bottom) topMin = menu.bottom + 16
      } catch (e) {}
      // 底部：避开底部操作条、安全区
      var safeBottom = (sys.safeArea && H > sys.safeArea.bottom) ? (H - sys.safeArea.bottom) : 0
      var topMax = H - 170 - safeBottom
      if (topMax < topMin + size) topMax = topMin + size
      this._W = W
      this._size = size
      this._topMin = topMin
      this._topMax = topMax
    },

    // 恢复上次停靠的左右侧
    _restorePos: function () {
      var half = this._size / 2
      var side = wx.getStorageSync('fab_side')
      // 存储值异常时兜底回右侧
      if (side !== 'left' && side !== 'right') side = 'right'
      var x = side === 'left' ? -half : this._W - half
      var y = this._topMin + (this._topMax - this._topMin) * 0.45
      // 边界兜底：坐标非法或越界时强制拉回安全区，避免真机跑到屏幕外看不见
      if (isNaN(x) || isNaN(y)) { x = this._W - half; y = this._topMin }
      y = Math.max(this._topMin, Math.min(y, this._topMax))
      this.setData({ x: x, y: y })
    },

    onTouchStart: function (e) {
      // 关闭吸附动画，拖动才跟手
      this.setData({ snap: false })
      var t = e.touches[0]
      this._sx = t.clientX
      this._sy = t.clientY
      this._ox = this.data.x
      this._oy = this.data.y
      this._moved = false
    },

    onTouchMove: function (e) {
      var t = e.touches[0]
      var dx = t.clientX - this._sx
      var dy = t.clientY - this._sy
      // 小于阈值视为点击/抖动，不算拖动
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      this._moved = true
      var half = this._size / 2
      var x = Math.min(Math.max(this._ox + dx, -half), this._W - half)
      var y = Math.min(Math.max(this._oy + dy, this._topMin), this._topMax)
      this.setData({ x: x, y: y })
    },

    onTouchEnd: function () {
      // 吸附到最近的左右边缘，贴边隐藏一半
      var half = this._size / 2
      var center = this.data.x + half
      var left = center < this._W / 2
      var x = left ? -half : this._W - half
      this.setData({ x: x, snap: true })
      wx.setStorageSync('fab_side', left ? 'left' : 'right')
    },

    onTap: function () {
      // 刚拖动过就忽略本次点击，避免误跳转
      if (this._moved) {
        this._moved = false
        return
      }
      var url = this.data.url
      if (url) wx.navigateTo({ url: url })
    }
  }
})
