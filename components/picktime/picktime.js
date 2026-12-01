// 底部抽屉 · 时间选择
// 原生 <picker mode="time"> 的配色/圆角/按钮完全不受控，改为自绘：
// 双列 picker-view（时 / 分）+ 主色淡底选中带 + 常用时间胶囊，容器样式与 numedit 完全一致。
var HOURS = []
var MINS = []
for (var i = 0; i < 24; i++) HOURS.push(pad2(i))
for (var j = 0; j < 60; j++) MINS.push(pad2(j))

function pad2(n) { return (n < 10 ? '0' : '') + n }

function parseTime(v) {
  var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(v === undefined || v === null ? '' : v))
  if (!m) return { h: 8, m: 0 }
  var h = Number(m[1])
  var mi = Number(m[2])
  if (!(h >= 0 && h <= 23)) h = 8
  if (!(mi >= 0 && mi <= 59)) mi = 0
  return { h: h, m: mi }
}

Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    sub: { type: String, value: '' },
    // 当前时间 HH:MM
    value: { type: String, value: '08:00' },
    // 是否显示「设为每日默认」开关（加餐不显示）
    defOn: { type: Boolean, value: true },
    // 开关初始状态
    defDefault: { type: Boolean, value: false }
  },

  data: {
    hours: HOURS,
    mins: MINS,
    hv: 8,
    mv: 0,
    pick: [8, 0],
    on: false,
    timeStr: '08:00',
    quicks: ['07:00', '07:30', '12:00', '18:30', '21:00']
  },

  observers: {
    // 打开时按父传 value 定位滚轮；滚动过程中不回写，避免拖动时被重置。
    // 同时监听 value：父级可能在一次 setData 里既改 show 又改 value，只盯 show 会读到旧值。
    'show, value': function () {
      if (!this.data.show) return
      var t = parseTime(this.data.value)
      this.setData({
        hv: t.h,
        mv: t.m,
        pick: [t.h, t.m],
        timeStr: pad2(t.h) + ':' + pad2(t.m),
        on: this.data.defOn ? !!this.data.defDefault : false
      })
    }
  },

  methods: {
    noop: function () { },

    // 统一收口：滚轮和胶囊都走这里，保证 timeStr 与 pick 永远一致
    setHM: function (h, m) {
      h = Number(h) || 0
      m = Number(m) || 0
      if (h < 0) h = 0
      if (h > 23) h = 23
      if (m < 0) m = 0
      if (m > 59) m = 59
      this.setData({ hv: h, mv: m, pick: [h, m], timeStr: pad2(h) + ':' + pad2(m) })
    },

    onSlide: function (e) {
      var v = (e.detail && e.detail.value) || []
      this.setHM(v[0], v[1])
    },

    tapQuick: function (e) {
      var t = parseTime(e.currentTarget.dataset.v)
      this.setHM(t.h, t.m)
    },

    toggle: function () {
      this.setData({ on: !this.data.on })
    },

    onCancel: function () {
      this.triggerEvent('cancel')
    },

    onConfirm: function () {
      this.triggerEvent('confirm', {
        time: this.data.timeStr,
        asDefault: this.data.defOn ? !!this.data.on : false
      })
    }
  }
})
