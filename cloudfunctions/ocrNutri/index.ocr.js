// 云函数 ocrNutri —— 【真实 OCR 版，备用文件】
//
// 用法：先用同目录的 index.js（测试版）把链路跑通，再把这个文件的内容整体覆盖到 index.js，
//       然后右键 ocrNutri →「上传并部署：云端安装依赖」。
//
// 前置条件（缺一个都会返回错误，不会静默失败）：
//   1. 腾讯云已开通「通用文字识别 OCR」，且账号不欠费
//   2. 云函数控制台 → ocrNutri → 版本与配置 → 环境变量，配好：
//        OCR_SECRET_ID   = 腾讯云 SecretId
//        OCR_SECRET_KEY  = 腾讯云 SecretKey
//        OCR_REGION      = ap-guangzhou（就近选，不填默认广州）
//   3. package.json 里已有 tencentcloud-sdk-nodejs-ocr，部署时必须选「云端安装依赖」
//
// 为什么不走「先传云存储再让 OCR 读 URL」：
//   这个云环境的数据库是 PostgreSQL 模式（nosql:false），传统云存储不可用，
//   所以前端把图片转成 base64 直接塞进云函数，由云函数调 OCR 的 ImageBase64 参数。
//
// 注意：图片 base64 上限控制在 700KB 以内（前端 foodedit.js 已拦），
//       超过的话微信云函数入参会有大小限制风险，也更容易触发 OCR 的超时。

const cloud = require('wx-server-sdk')
const tencentcloud = require('tencentcloud-sdk-nodejs-ocr')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const OcrClient = tencentcloud.ocr.v20181119.Client

// 密钥只放云函数环境变量，前端永远接触不到
const SECRET_ID = process.env.OCR_SECRET_ID || ''
const SECRET_KEY = process.env.OCR_SECRET_KEY || ''
const REGION = process.env.OCR_REGION || 'ap-guangzhou'

// 把腾讯云的英文错误码翻译成"下一步该干什么"，避免只看到一串 AuthFailure 猜不出原因
function explain(code) {
  if (!code) return ''
  if (code.indexOf('AuthFailure') === 0) return '密钥不对或没有权限：检查 SecretId/SecretKey 是否复制完整、是否属于同一个账号'
  if (code.indexOf('FailedOperation') === 0) return '服务侧失败：确认「通用文字识别 OCR」已开通且未欠费'
  if (code.indexOf('RequestLimitExceeded') === 0) return '调用频率超限：等几分钟再试'
  if (code.indexOf('ResourceUnavailable') === 0) return '资源不可用：稍后重试或换一个可用地域'
  if (code === 'ImageBlur' || code === 'ImageSizeTooLarge' || code === 'ImageSizeTooSmall') return '图片质量不合适：重拍一张更清晰、更靠近的'
  return ''
}

exports.main = async function (event) {
  const raw = event && event.imageBase64
  if (!raw) return { ok: false, error: 'NO_IMAGE', message: '前端没有把图片数据传上来' }
  if (!SECRET_ID || !SECRET_KEY) {
    return { ok: false, error: 'NO_CREDENTIAL', message: '云函数没读到 OCR_SECRET_ID / OCR_SECRET_KEY 环境变量' }
  }

  // 兼容前端可能带上的 data:image/xxx;base64, 前缀
  const b64 = String(raw).replace(/^data:image\/[a-zA-Z]+;base64,/, '')
  if (b64.length < 100) return { ok: false, error: 'IMAGE_TOO_SMALL', message: '图片数据太短，可能读取失败' }

  const client = new OcrClient({
    credential: { secretId: SECRET_ID, secretKey: SECRET_KEY },
    region: REGION,
    profile: { httpProfile: { endpoint: 'ocr.tencentcloudapi.com', reqTimeout: 20 } }
  })

  try {
    // GeneralAccurateOCR = 通用高精度版，对成分表这种密集小字比标准版稳
    const resp = await client.GeneralAccurateOCR({ ImageBase64: b64 })
    const lines = (resp.TextDetections || []).map(function (t) { return t.DetectedText })
    return { ok: true, text: lines.join('\n'), lines: lines }
  } catch (e) {
    const code = (e && (e.code || (e.body && e.body.code))) || ''
    return {
      ok: false,
      error: 'OCR_FAIL',
      code: code,
      hint: explain(code),
      message: String((e && e.message) || e).slice(0, 200)
    }
  }
}
