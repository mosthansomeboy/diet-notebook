// 底部抽屉容器：mask + 把手 + 标题 + slot。
// 内容由使用方渲染，使用方 wxss 对 slot 生效；这里只管容器、尺寸与手势。
//
// 向后兼容：show / title / sub / close 事件语义未变，默认 size='auto'，
// settings 页等既有调用方无需改动。
Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    sub: { type: String, value: '' },
    // auto：内容自适应（旧行为）；half：半屏；full：近全屏
    size: { type: String, value: 'auto' },
    // 把手区上滑是否可展开
    expandable: { type: Boolean, value: false },
    // 由使用方控制的展开态（配合 expand 事件做双向）
    expanded: { type: Boolean, value: false },
    // 点遮罩是否关闭
    maskClosable: { type: Boolean, value: true },
    // 无内边距、无标题的纯容器（对话面板这类自带布局的内容用）
    bare: { type: Boolean, value: false },
    // 显式高度（px），> 0 时优先于 size
    height: { type: Number, value: 0 },
    // 遮罩下方需让出的高度（px），用于键盘弹起时整体上抬
    lift: { type: Number, value: 0 }
  },

  data: {
    boxH: 0,
    dragY: 0
  },

  observers: {
    'show, size, height, expanded': function () {
      if (!this.data.show) return
      this.layout()
    }
  },

  methods: {
    // 空处理器：sheet 本体上挂 catchtap，拦住「点内容也关掉抽屉」的冒泡
    noop: function () { },

    layout: function () {
      var h = Number(this.data.height) || 0
      if (!h) {
        var win = {}
        try {
          win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        } catch (e) {}
        var vh = win.windowHeight || 667
        if (this.data.size === 'half') h = Math.round(vh * 0.6)
        else if (this.data.size === 'full') h = Math.round(vh * 0.94)
      }
      this.setData({ boxH: h })
    },

    onMask: function () {
      if (this.data.maskClosable) this.triggerEvent('close')
    },

    // 阻止遮罩层滚动穿透
    stopMove: function () { },

    onGrabStart: function (e) {
      this._sy = e.touches[0].clientY
      this._st = Date.now()
    },

    onGrabMove: function (e) {
      var dy = e.touches[0].clientY - this._sy
      // 下拉阻尼，避免整层跟手过快
      this.setData({ dragY: dy < 0 ? dy : dy * 0.4 })
    },

    onGrabEnd: function () {
      var dy = this.data.dragY
      var dt = Date.now() - this._st
      this.setData({ dragY: 0 })
      if (dy < -24 || (dt > 0 && dy / dt < -0.5)) {
        if (this.data.expandable) this.triggerEvent('expand')
        return
      }
      if (dy > 60) this.triggerEvent('close')
    }
  }
})
