var kb = require('../../utils/kb.js')

// 按 Unicode 码点计数：一个 emoji / 生僻字算 1 个字，和页面里 renameSnack 的截断口径一致
function charLen(s) {
  var str = String(s === undefined || s === null ? '' : s)
  if (typeof Array.from === 'function') return Array.from(str).length
  return str.length
}

Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    sub: { type: String, value: '' },
    value: { type: String, value: '' },
    unit: { type: String, value: '' },
    placeholder: { type: String, value: '0' },
    quicks: { type: Array, value: [] },
    result: { type: Object, value: null },
    payload: { type: Object, value: {} },
    // 是否显示「移除这条食物」次要操作
    removable: { type: Boolean, value: false },
    // 输入形态：digit=大号数字（体重/克重/目标），text=正文文字（改名）
    mode: { type: String, value: 'digit' },
    // text 模式下的字数上限（同时作为输入框 maxlength 与计数分母）
    maxlen: { type: Number, value: 8 },
    // 主按钮文案，留空用「确定」
    okText: { type: String, value: '' }
  },

  data: {
    inner: '',
    len: 0,
    kb: 0
  },

  observers: {
    // 非受控：只在弹窗打开（show 变 true）时用父传 value 初始化 inner，
    // 输入过程中不再响应 value 变化，避免父组件 setData 把 inner 覆盖回旧值（输入回弹）。
    'show': function (s) {
      if (s) {
        var v = this.data.value
        var str = String(v === undefined || v === null ? '' : v)
        this.setData({ inner: str, len: charLen(str) })
      }
    }
  },

  lifetimes: {
    attached: function () {
      var self = this
      this._unKb = kb.watch(function (h) {
        if (h !== self.data.kb) self.setData({ kb: h })
      })
    },
    detached: function () {
      if (this._unKb) { this._unKb(); this._unKb = null }
    }
  },

  methods: {
    noop: function () { },

    onInput: function (e) {
      var v = e.detail.value
      this.setData({ inner: v, len: charLen(v) })
      this.triggerEvent('input', { value: v, payload: this.data.payload })
    },

    tapQuick: function (e) {
      var v = String(e.currentTarget.dataset.v)
      this.setData({ inner: v, len: charLen(v) })
      this.triggerEvent('input', { value: v, payload: this.data.payload })
    },

    onCancel: function () {
      wx.hideKeyboard && wx.hideKeyboard()
      this.triggerEvent('cancel')
    },

    onConfirm: function () {
      wx.hideKeyboard && wx.hideKeyboard()
      this.triggerEvent('confirm', { value: this.data.inner, payload: this.data.payload })
    },

    onRemove: function () {
      wx.hideKeyboard && wx.hideKeyboard()
      this.triggerEvent('remove', { payload: this.data.payload })
    }
  }
})
