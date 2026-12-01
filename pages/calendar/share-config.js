/**
 * 分享卡渲染配置（V3.1 热量圆环版）
 * --------------------------------------------
 * 所有样式参数抽离到此处，支持两种来源：
 * 1. 云数据库集合 share_card_config / doc('default')：实时修改，无需重发代码包；
 * 2. 本文件 DEFAULT_SHARE_CFG：兜底默认值（即当前 V3.1 定稿视觉）。
 * 云配置缺哪个字段，就用默认值补哪个字段（仅按 DEFAULT_SHARE_CFG 的键合并，
 * 云端残留的旧版键会被忽略）。
 * 单位说明：以下 px 均指 750 宽 canvas 坐标系下的逻辑像素（由 400px 宽 HTML
 * 预览稿 ×1.875 换算）。
 */
var DEFAULT_SHARE_CFG = {
  /* ---------- 页面 ---------- */
  padX: 52,            // 卡片左右内边距（hero 左列 / 营养区 / 餐列表 / 底部共用）
  padBottom: 41,

  /* ---------- Hero 渐变横幅 ---------- */
  heroPadTop: 41,
  heroGap: 30,         // 品牌行与主体区间距
  heroPadBottom: 40,
  logoSize: 64,
  logoRadius: 19,
  logoGap: 19,
  brandFont: 30,
  tagFont: 19,         // 「每日记录」描边胶囊字号
  tagH: 34,
  tagPadX: 19,
  tagGap: 15,          // tag 文字与描边内缘间距
  /* 左列纵向节奏（与 drawShareCard 的 y 推进共用同一公式，见 share-draw.js） */
  eyebrowFont: 19,     // 「今日热量」眉题
  eyebrowLH: 26,
  dateFont: 38,
  dateYearFont: 21,
  dateYearGap: 13,
  dateGap1: 14,        // 眉题到日期间距
  dateLH: 46,
  chipsGap: 20,        // 日期到天气/心情胶囊行间距（无胶囊时整行收缩）
  chipFont: 22,
  chipIcon: 24,
  chipH: 42,
  chipPadX: 22,
  chipGap: 15,
  goalGap: 22,         // 胶囊行到目标行间距
  goalFont: 22,
  goalTextGap: 15,
  goalPillFont: 19,
  goalPillH: 38,
  goalPillPadX: 22,
  /* 右侧热量大圆环 */
  ringD: 221,
  ringStroke: 19,
  ringNumFont: 45,
  ringNumUnitFont: 19,
  ringNumGap: 8,
  ringSubFont: 18,

  /* ---------- 三大营养素（条形进度卡） ---------- */
  nutMargin: 38,
  nutGap: 19,
  nutH: 124,
  nutRadius: 26,
  nutPadTop: 24,
  nutVFont: 26,
  nutUFont: 15,
  nutLFont: 18,
  nutLGap: 12,
  nutBarH: 8,
  nutBarPadX: 18,
  nutBarPadBottom: 24,

  /* ---------- 分隔线 ---------- */
  divMarginTop: 41,
  divLine: 2,
  divMarginBottom: 11,

  /* ---------- 餐列表 ---------- */
  mealPadTop: 26,
  mealHeadH: 40,
  mealPadBottom: 4,
  mealLine: 2,
  mealBarW: 8,
  mealBarH: 34,
  mealBarRadius: 4,
  mealNameFont: 26,
  mealNameGap: 19,
  mealSumFont: 20,
  mealSumH: 36,
  mealSumPadX: 21,
  mealSumRadius: 18,
  foodFont: 22,
  foodRowH: 60,
  foodPadLeft: 26,
  foodGColX: 588,

  /* ---------- 底部 ---------- */
  footMargin: 34,
  footLine: 2,
  footPadTop: 26,
  footSloganFont: 20,
  footBrandFont: 21,
  footIcon: 24,
  footRowH: 26,

  /* ---------- 颜色 ---------- */
  colorBrand: '#B0602F',
  colorInk: '#2D2A26',
  colorInk2: '#8A837C',
  colorInk3: '#B9B2AA',
  colorNutBg: '#FBF8F4',
  colorTrack: '#EDE6DD',
  colorLine: '#F0EBE4',
  colorLine2: '#F7F4F0',
  colorCarb: '#E3A85C',
  colorPro: '#D97A49',
  colorFat: '#BE5E3A',
  colorGradA: '#F0A97E',
  colorGradB: '#D97A49',
  colorOkInk: '#2E7D5B',
  colorOkBg: '#EAF5EF',
  colorOverInk: '#C9524F',
  colorOverBg: '#FBEEEC',
  /* hero 渐变横幅 */
  heroGradA: '#F2A97D',
  heroGradB: '#D97A49',
  heroWhite: '#FFFFFF',
  heroText: 'rgba(255,255,255,0.85)',
  heroText2: 'rgba(255,255,255,0.8)',
  heroChipBg: 'rgba(255,255,255,0.18)',
  heroTagBorder: 'rgba(255,255,255,0.4)',
  heroRingTrack: 'rgba(255,255,255,0.28)',
  heroRingShadow: 'rgba(140,62,18,0.4)',

  /* ---------- 文案 ---------- */
  brandName: '食卡小本',
  slogan: '记录每一餐，看见每一点变化',
  emptyText: '这天没有记录',
  kcalSuffix: 'kcal',
  heroTagText: '每日记录',
  heroEyebrow: '今日热量',
  goalMissingText: '未设目标',
  doneText: '已完成 ',

  /* ---------- 数值格式 ---------- */
  nutrientDecimal: false, // true：营养素显示一位小数；false：取整

  /* ---------- 显隐开关 ---------- */
  showDateYear: true,
  showSlogan: true,
  showFooterBrand: true,
  showHeroTag: true
}

var cached = null
var pending = null

// 取分享卡渲染配置：优先缓存，其次云数据库，最后默认配置
function getShareConfig(cb) {
  if (cached) { cb(cached); return }
  if (!wx.cloud) { cached = DEFAULT_SHARE_CFG; cb(cached); return }
  if (pending) { pending.push(cb); return }
  pending = [cb]
  wx.cloud.database().collection('share_card_config').doc('default').get({
    success: function (res) {
      var data = res && res.data ? res.data : {}
      var cfg = {}
      Object.keys(DEFAULT_SHARE_CFG).forEach(function (k) {
        cfg[k] = (typeof data[k] !== 'undefined') ? data[k] : DEFAULT_SHARE_CFG[k]
      })
      cached = cfg
      flush(cfg)
    },
    fail: function () {
      cached = DEFAULT_SHARE_CFG
      flush(cached)
    }
  })
}

function flush(cfg) {
  if (!pending) return
  pending.forEach(function (c) { c(cfg) })
  pending = null
}

var shareConfig = {
  getShareConfig: getShareConfig,
  DEFAULT_SHARE_CFG: DEFAULT_SHARE_CFG
}

// 环境自适应导出：小程序走 CommonJS；浏览器验证稿（canvas-verify.html）挂 window
if (typeof module !== 'undefined' && module.exports) {
  module.exports = shareConfig
} else if (typeof window !== 'undefined') {
  window.__shareConfig = shareConfig
}
