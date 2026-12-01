const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const tencentcloud = require('tencentcloud-sdk-nodejs-ocr')
const OcrClient = tencentcloud.ocr.v20181119.Client

const SECRET_ID = process.env.OCR_SECRET_ID || ''
const SECRET_KEY = process.env.OCR_SECRET_KEY || ''
const REGION = process.env.OCR_REGION || 'ap-guangzhou'

exports.main = async function (event) {
  const raw = event && event.imageBase64
  if (!raw) return { ok: false, error: 'NO_IMAGE' }
  if (!SECRET_ID || !SECRET_KEY) return { ok: false, error: 'NO_CREDENTIAL' }

  // 去除base64前缀
  const b64 = String(raw).replace(/^data:image\/[a-zA-Z]+;base64,/, '')
  if (b64.length < 100) return { ok: false, error: 'IMAGE_TOO_SMALL' }

  const client = new OcrClient({
    credential: { secretId: SECRET_ID, secretKey: SECRET_KEY },
    region: REGION,
    profile: { httpProfile: { endpoint: 'ocr.tencentcloudapi.com', reqTimeout: 20 } }
  })

  try {
    const resp = await client.GeneralAccurateOCR({ ImageBase64: b64 })
    const lines = (resp.TextDetections || []).map(function (t) { return t.DetectedText })
    return { ok: true, text: lines.join('\n'), lines: lines }
  } catch (e) {
    return { ok: false, error: 'OCR_FAIL', message: String((e && e.message) || e).slice(0, 200) }
  }
}
