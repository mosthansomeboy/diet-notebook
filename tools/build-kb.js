#!/usr/bin/env node
'use strict'

/**
 * 语料 → BM25 索引 构建脚本（零第三方依赖）
 *
 * 用法：
 *   node tools/build-kb.js                          # kb/docs → cloudfunctions/ai/kb-index.json
 *   node tools/build-kb.js --src tmp/kbtest --out tmp/kbtest/index.json
 *   node tools/build-kb.js --pretty                 # 输出带缩进的索引，便于 diff 排查
 *
 * 纪律（见 docs/RAG检索层方案.md §6）：
 *   - 语料更新 = 重跑本脚本 + 重发云函数，不做线上热更
 *   - chunk id 只由 doc|sectionPath|序位 决定，与正文内容无关，改字不影响评测集里的 id
 *   - 索引带 version = hash(正文 + 切块参数 + 分词空间)，评测结果与 version 绑定落盘
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '..')
const LIB = path.join(ROOT, 'cloudfunctions', 'ai', 'lib', 'retrieve.js')
const R = require(LIB)

const PARAMS = {
  targetMax: 550,   // 常规块上限（目标区间 350–550）
  hardMax: 800,     // 硬上限，超过必须切
  overlap: 50,      // 相邻块重叠 1 句（约 40–60 字）
  minKeep: 40       // 不足此长度的尾块并回上一块，避免碎片
}

// 分词器版本：tokenize 逻辑改动不进 PARAMS，必须显式进 version 哈希，
// 否则「改了分词但 version 不变」，评测结果会绑到旧行为上。
const TOKENIZER_TAG = 'lex-v2'

function arg(name, def) {
  const i = process.argv.indexOf('--' + name)
  if (i < 0) return def
  const v = process.argv[i + 1]
  return v && !v.startsWith('--') ? v : true
}

const SRC = path.resolve(ROOT, String(arg('src', path.join('kb', 'docs'))))
const OUT = path.resolve(ROOT, String(arg('out', path.join('cloudfunctions', 'ai', 'kb-index.json'))))
const TAG_FILE = path.resolve(ROOT, String(arg('tagfile', path.join('kb', 'tags.json'))))
const LEX_FILE = path.resolve(ROOT, String(arg('lex', path.join('kb', 'lexicon.json'))))
const PRETTY = arg('pretty', false) === true

/* ---------------- 词典 ---------------- */

/**
 * 分析词表。索引会内嵌快照（index.lex），运行时据此装载，
 * 因此分词结果与运行的 Node 版本 / ICU 完整度无关。
 */
function loadLexicon() {
  if (!fs.existsSync(LEX_FILE)) {
    console.warn('[build-kb] 词表缺失：' + LEX_FILE + '，word 空间将退化为 bigram')
    return { version: 0, terms: [] }
  }
  const raw = JSON.parse(fs.readFileSync(LEX_FILE, 'utf8'))
  const terms = Array.isArray(raw.terms) ? raw.terms.filter((t) => typeof t === 'string' && t.trim()) : []
  if (!terms.length) console.warn('[build-kb] 词表为空，word 空间将退化为 bigram')
  return { version: raw.version || 1, terms }
}

/* ---------------- 标签词表 ---------------- */

function loadVocab() {
  const raw = JSON.parse(fs.readFileSync(TAG_FILE, 'utf8'))
  const zh2slug = new Map()
  for (const zh of Object.keys(raw.tags || {})) zh2slug.set(zh, raw.tags[zh].slug)
  return { version: raw.version || 1, zh2slug, sink: (raw.sink && raw.sink.slug) || 'other' }
}

/* ---------------- front-matter ---------------- */

/**
 * 极简 front-matter 解析，只支持一层 key: value 与 [a, b] 数组。
 * 不做 YAML 子集解析器——语料是我们自己写的，契约越窄越不容易出错。
 */
function splitFrontMatter(raw) {
  const text = raw.replace(/\r\n/g, '\n')
  if (!text.startsWith('---')) return { fm: {}, body: text }
  const end = text.indexOf('\n---', 3)
  if (end < 0) return { fm: {}, body: text }
  const head = text.slice(4, end)
  const body = text.slice(text.indexOf('\n', end + 1) + 1)
  const fm = {}
  for (const line of head.split('\n')) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/)
    if (!m) continue
    const k = m[1]
    let v = m[2].trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      v = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    } else {
      v = v.replace(/^["']|["']$/g, '')
    }
    fm[k] = v
  }
  return { fm, body }
}

/* ---------------- 切块 ---------------- */

function splitSentences(text) {
  // 保留标点，避免拼接后语义断裂
  return text.split(/(?<=[。！？!?；;])/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

function hardSplit(s, max) {
  const out = []
  let i = 0
  while (i < s.length) {
    out.push(s.slice(i, i + max))
    i += max
  }
  return out
}

/** 把一节正文切成 350–550 字的块，块间重叠约 1 句 */
function packSection(text) {
  const body = text.replace(/\n{3,}/g, '\n\n').trim()
  if (!body) return []
  if (body.length <= PARAMS.hardMax) return [body]

  const sents = splitSentences(body).flatMap((s) => (s.length > PARAMS.hardMax ? hardSplit(s, PARAMS.hardMax) : [s]))
  const out = []
  let cur = ''
  for (const s of sents) {
    if (!cur) { cur = s; continue }
    if (cur.length + s.length <= PARAMS.targetMax) { cur += s; continue }
    out.push(cur.trim())
    const tail = splitSentences(cur).slice(-1)[0] || ''
    cur = (tail.length <= PARAMS.overlap ? tail : '') + s
    while (cur.length > PARAMS.hardMax) {
      out.push(cur.slice(0, PARAMS.hardMax).trim())
      cur = cur.slice(PARAMS.hardMax - PARAMS.overlap).trim()
    }
  }
  if (cur.trim()) out.push(cur.trim())

  // 碎片并回上一块
  if (out.length > 1 && out[out.length - 1].length < PARAMS.minKeep) {
    const last = out.pop()
    out[out.length - 1] = (out[out.length - 1] + ' ' + last).trim()
  }
  return out
}

/** 按标题层级切节：一个节 = 一个可独立回答问题的语义单元 */
function sectionsOf(body, fallbackTitle) {
  const lines = body.split('\n')
  const stack = { h1: '', h2: '', h3: '' }
  let title = fallbackTitle || ''
  const out = []
  let buf = []
  let hasBody = false // 只有标题没有正文的「空节」不产块，避免生成 4 字的垃圾 chunk

  const flush = () => {
    const text = buf.join('\n').trim()
    const p = [stack.h1 || title, stack.h2, stack.h3].filter(Boolean).join(' > ')
    if (text && hasBody) out.push({ section: p || title || '(未命名)', text })
    buf = []
    hasBody = false
  }

  for (const line of lines) {
    const m = line.match(/^(#{1,3})\s+(.*)$/)
    if (m) {
      const lvl = m[1].length
      const t = m[2].trim()
      flush()
      if (lvl === 1) { stack.h1 = t; stack.h2 = ''; stack.h3 = ''; title = t }
      else if (lvl === 2) { stack.h2 = t; stack.h3 = '' }
      else { stack.h3 = t }
      buf.push(t) // 标题本身留在块里，利于向量/关键词命中
      continue
    }
    if (line.trim()) hasBody = true
    buf.push(line)
  }
  flush()
  return out
}

/* ---------------- 主流程 ---------------- */

function walk(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) out.push(...walk(p))
    else if (/\.(md|json)$/i.test(name)) out.push(p)
  }
  return out
}

function slugify(s) {
  const ascii = String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (ascii) return ascii
  // 纯中文名退 hash，保证可复现且不依赖文件名编码
  return 'doc-' + crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 8)
}

/* ---------------- 事实卡（JSON） ---------------- */

/** 卡片内不得出现诊断/用药/疗程类表述；命中即拒收，不做"改一改就过" */
const BAN_WORDS = /(诊断|确诊|用药|处方|疗程|吃药|药物剂量|打针|手术|治愈)/

const STRENGTH = ['A', 'B', 'C']

/**
 * 校验 + 转 chunk。卡片是「一卡 = 一个 chunk」，检索字段 = text + claims 正文 + figure，
 * figure 单独存一份供数值一致性脚本比对（不进检索字段时会漏掉 4.184 这类查询）。
 * @returns {object|null} 不合格返回 null（错误写进 errors，构建整体失败）
 */
function buildCard(file, rel, vocab, errors, warnings) {
  let card
  try {
    card = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    errors.push(rel + '：JSON 解析失败 ' + e.message)
    return null
  }

  const req = ['id', 'title', 'tags', 'lang', 'source_type', 'effective_from', 'claims', 'caveats', 'references', 'text']
  for (const k of req) {
    if (card[k] === undefined || card[k] === null || card[k] === '') errors.push(rel + '：缺字段 ' + k)
  }
  if (!/^[a-z0-9][a-z0-9-]{3,40}$/i.test(String(card.id || ''))) errors.push(rel + '：id 需为 4–41 位字母数字与连字符')

  const rawTags = Array.isArray(card.tags) ? card.tags : []
  if (!rawTags.length) errors.push(rel + '：tags 不能为空')
  if (rawTags.length > 3) errors.push(rel + '：tags 最多 3 个，实为 ' + rawTags.length)
  const tags = []
  for (const t of rawTags) {
    const slug = vocab.zh2slug.get(String(t).trim())
    if (!slug) errors.push(rel + '：tag「' + t + '」不在封闭词表（卡片不允许归入 ' + vocab.sink + '，必须改标注）')
    else tags.push(slug)
  }

  const caveats = Array.isArray(card.caveats) ? card.caveats : []
  if (!caveats.length) errors.push(rel + '：caveats 为空，按验收清单视为不通过（须写适用人群与前提）')

  const refs = Array.isArray(card.references) ? card.references : []
  if (!refs.length) errors.push(rel + '：references 不能为空')

  // seeAlso：跨卡「指针」——本卡只说「见某卡」，数值定义在目标卡里。
  // 目标是否存在由主流程统一校验（此时所有卡还没读完，不能在这里判）。
  const seeAlso = Array.isArray(card.seeAlso) ? card.seeAlso.map(String) : []
  seeAlso.forEach((s, i) => {
    if (!/^[a-z0-9][a-z0-9-]{3,40}$/i.test(s)) errors.push(rel + ' seeAlso[' + i + ']：id 格式非法（' + s + '）')
  })

  const claims = Array.isArray(card.claims) ? card.claims : []
  if (!claims.length) errors.push(rel + '：claims 不能为空')
  if (claims.length > 12) errors.push(rel + '：claims 过多（' + claims.length + '），一张卡最多 12 条')

  claims.forEach((c, i) => {
    const pin = rel + ' claims[' + i + ']'
    if (!c.no || !c.text) errors.push(pin + '：缺 no 或 text')
    if (STRENGTH.indexOf(c.strength) < 0) errors.push(pin + '：strength 必须是 A/B/C')
    if (/\d/.test(String(c.text || '')) && !c.figure) errors.push(pin + '：文本含数字但缺 figure（必须给单位与基准）')
  })

  const text = String(card.text || '')
  if (text.length < 150) errors.push(rel + '：text 过短（' + text.length + ' 字），无法支撑 5–8 条 claim 的展开')
  if (text.length < 250 || text.length > 600) warnings.push(rel + '：text 长度 ' + text.length + ' 字，超出建议区间 300–500')

  const joined = [text].concat(claims.map((c) => c.text || '')).concat(caveats).join(' ')
  if (BAN_WORDS.test(joined)) errors.push(rel + '：出现诊断/用药/疗程类表述，拒收')

  if (errors.length) return null

  const docKey = slugify(String(card.id))
  const claimsNorm = claims.map((c) => ({ no: c.no, text: c.text, figure: c.figure || '', strength: c.strength }))
  const figures = claimsNorm.filter((c) => c.figure).map((c) => ({ no: c.no, figure: c.figure }))
  // 标题×2 作为轻量 BM25F 提升：卡片正文都很长，标题命中是最强的主题信号，
  // 不加这一项时「增肌要吃多少蛋白」会被提到蛋白粉的辟谣卡反超。
  const searchText = [card.title, card.title, text]
    .concat(claimsNorm.map((c) => c.text))
    .concat(claimsNorm.map((c) => c.figure))
    .join(' ')

  return {
    id: crypto.createHash('sha1').update(docKey + '|' + card.title + '|1.1').digest('hex').slice(0, 10),
    doc: card.title,
    docKey,
    file: rel,
    section: card.title,
    tags,
    lang: card.lang || 'zh',
    license: 'self-authored',
    effective_from: String(card.effective_from),
    ord: '1.1',
    text,
    len: Math.max(1, searchText.length),
    searchText, // 仅用于建倒排，写盘前删除
    cardId: card.id,
    sourceType: card.source_type || 'self-authored',
    caveats,
    references: refs,
    claims: claimsNorm,
    figures,
    seeAlso
  }
}

function main() {
  const vocab = loadVocab()
  const lex = loadLexicon()
  R.useLexicon(lex.terms, 'v' + lex.version)
  const files = walk(SRC)
  if (!files.length) {
    console.error('[build-kb] 语料目录为空：' + SRC)
    process.exit(1)
  }

  const chunks = []
  const warnings = []
  const errors = []
  const srcFiles = []
  const seenCardIds = new Set()

  for (const file of files) {
    const rel = path.relative(SRC, file).replace(/\\/g, '/')

    // 事实卡（JSON）与长文档（Markdown）走两条路径
    if (/\.json$/i.test(file)) {
      // 每张卡用独立的错误桶：否则一张卡出错会让后面所有卡被判 null，
      // 进而产生一串「seeAlso 指向不存在的卡」的假报错，掩盖真正的问题。
      const cardErrors = []
      const card = buildCard(file, rel, vocab, cardErrors, warnings)
      cardErrors.forEach((e) => errors.push(e))
      if (card) {
        if (seenCardIds.has(card.cardId)) errors.push(rel + '：card id 重复 ' + card.cardId)
        seenCardIds.add(card.cardId)
        chunks.push(card)
        srcFiles.push({ file: rel, doc: card.doc, chunks: 1, effective_from: card.effective_from, type: 'card' })
      }
      continue
    }

    const { fm, body } = splitFrontMatter(fs.readFileSync(file, 'utf8'))
    const docName = fm.doc || fm.title || path.basename(file, '.md')
    const docKey = slugify(String(docName))
    if (!fm.license) warnings.push(rel + '：缺 license 字段（准入清单要求可再分发）')
    if (!fm.effective_from) warnings.push(rel + '：缺 effective_from（冲突裁决需要）')

    const rawTags = fm.tags || []
    const tags = []
    for (const t of Array.isArray(rawTags) ? rawTags : [rawTags]) {
      const slug = vocab.zh2slug.get(String(t).trim())
      if (slug) tags.push(slug)
      else {
        tags.push(vocab.sink)
        warnings.push(rel + '：tag「' + t + '」不在封闭词表，已归入 ' + vocab.sink)
      }
    }
    if (!tags.length) tags.push(vocab.sink)

    const secs = sectionsOf(body, docName)
    let n = 0
    for (const sec of secs) {
      const pieces = packSection(sec.text)
      pieces.forEach((text, i) => {
        n++
        const ordinal = n + '.' + (i + 1)
        const id = crypto.createHash('sha1').update(docKey + '|' + sec.section + '|' + ordinal).digest('hex').slice(0, 10)
        chunks.push({
          id,
          doc: docName,
          docKey,
          file: rel,
          section: sec.section,
          tags,
          lang: fm.lang || 'zh',
          license: fm.license || '',
          effective_from: fm.effective_from || '',
          ord: ordinal,
          text,
          len: Math.max(1, text.length)
        })
      })
    }
    srcFiles.push({ file: rel, doc: docName, chunks: n, effective_from: fm.effective_from || '' })
  }

  // 双分词空间倒排：word（词典最大匹配）+ bi（二元组兜底）
  // 两者都不依赖运行时 ICU，构建与运行结果一致
  // seeAlso 校验必须在全部语料读完后再做：指向不存在的卡属于硬错误，
  // 否则运行时会静默丢掉一个数值来源（「指针卡」单独命中时模型无数字可用）。
  const cardIds = new Set(chunks.filter((c) => c.cardId).map((c) => c.cardId))
  chunks.filter((c) => c.cardId).forEach((c) => {
    (c.seeAlso || []).forEach((t) => {
      if (!cardIds.has(t)) errors.push(c.file + '：seeAlso 指向不存在的卡 ' + t)
    })
  })

  const spaces = ['word', 'bi']
  const post = { word: {}, bi: {} }
  const build = (space) => {
    const map = post[space]
    chunks.forEach((c, i) => {
      const tf = new Map()
      // 卡片的检索字段 = 正文 + claims + figure；长文档就是正文
      for (const t of R.tokenize(c.searchText || c.text, space)) tf.set(t, (tf.get(t) || 0) + 1)
      for (const [t, n] of tf) {
        if (!map[t]) map[t] = []
        map[t].push([i, n])
      }
    })
  }
  if (spaces.indexOf('word') >= 0) build('word')
  build('bi')

  if (errors.length) {
    console.error('[build-kb] 校验失败 ' + errors.length + ' 项，索引未生成：')
    errors.slice(0, 30).forEach((e) => console.error('  ✗ ' + e))
    process.exit(1)
  }

  const N = chunks.length
  const avgLen = chunks.reduce((s, c) => s + c.len, 0) / N
  const version = crypto.createHash('sha1')
    .update(chunks.map((c) => c.id + '\t' + (c.searchText || c.text)).join('\n') + '\n' + JSON.stringify(PARAMS) +
      spaces.join(',') + TOKENIZER_TAG + 'tag' + vocab.version + 'lex' + lex.version + lex.terms.length)
    .digest('hex').slice(0, 12)

  // searchText 只是建倒排的中间量，写盘前剔除（卡片正文仍在 text/claims 里）
  chunks.forEach((c) => { delete c.searchText })

  const index = {
    meta: {
      version,
      builtAt: new Date().toISOString(),
      tokenizer: lex.terms.length ? 'lexicon-maxmatch + bigram-fallback' : 'cjk-bigram-only',
      lexiconVersion: 'v' + lex.version,
      lexiconSize: lex.terms.length,
      spaces,
      N,
      avgLen: Math.round(avgLen * 10) / 10,
      k1: 1.2,
      b: 0.75,
      params: PARAMS,
      tagVocabVersion: vocab.version,
      corpus: SRC.replace(ROOT + path.sep, '').replace(/\\/g, '/'),
      srcFiles,
      warnings
    },
    chunks,
    lex: lex.terms,
    post
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const json = PRETTY ? JSON.stringify(index, null, 2) : JSON.stringify(index)
  fs.writeFileSync(OUT, json, 'utf8')

  // 按 UTF-8 字节统计：String.length 数的是码元，中文每字 1 而实际 3 字节，
  // 用 length 会低估约 40%，而云函数包体上限是按字节算的
  const kb = (Buffer.byteLength(json, 'utf8') / 1024).toFixed(0)
  console.log('[build-kb] 语料文件 ' + files.length + '，chunk ' + N + '，avgLen ' + index.meta.avgLen + '，分词 ' + index.meta.tokenizer)
  console.log('[build-kb] version ' + version + '，索引 ' + kb + ' KB → ' + OUT.replace(ROOT + path.sep, ''))
  if (warnings.length) {
    console.log('[build-kb] 警告 ' + warnings.length + ' 条：')
    warnings.slice(0, 20).forEach((w) => console.log('  - ' + w))
  }
  if (Number(kb) >= 5120) console.log('[build-kb] 注意：索引已 ≥5MB，需按 tag 分片（方案 §6 分片阈值）')
}

main()
