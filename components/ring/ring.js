Component({
  properties: {
    percent: { type: Number, value: 0 },   // 0-100，调用方负责钳制
    value: { type: String, value: '' },     // 中心大数字
    unit: { type: String, value: '' },      // 中心小字
    over: { type: Boolean, value: false },  // 超标：弧换成红色，不再增加弧度
    empty: { type: Boolean, value: false }  // 无目标：只画轨道
  }
})
