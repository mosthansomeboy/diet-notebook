'use strict'

/**
 * 检索内核（纯函数，无任何平台依赖）
 *
 * 谁在用：
 *   - cloudfunctions/ai/lib/retrieve.js  云函数运行时（ai action=retrieve / answer）
 *   - tools/build-kb.js                  离线建索引（复用同一套分词，避免构建/运行时漂移）
 *   - tools/eval-kb.js                   离线跑评测集
 *
 * 设计约束（方案文档 §7 已定案，改动需同步文档）：
 *   1. 分词不依赖原生模块、也不依赖运行时 ICU：用索引自带的词表快照做最大正向匹配，
 *      未命中片段走 CJK 二元组。构建期与运行期因此必然同源。
 *   2. 索引同时保存 word / bi 两套倒排，查询先走 word，全 0 命中再走 bi。
 *      这样「词典切不出词」的查询不会直接变成「无命中 → 误拒答」。
 *   3. 阈值用相对值（top1 与 topN 均分之比）+ 查询词覆盖率，不用绝对分。
 *   4. tag 过滤是软过滤：过滤后不足 topK 就回退到未过滤结果，并置 usedFallback。
 */

/** 功能词停用表：只放不承载检索意图的词，不放领域实词（吃/喝/餐/克 这类不能删） */
const STOP = [
  '的', '了', '是', '在', '和', '与', '或', '及', '有', '没', '不', '别',
  '我', '你', '他', '她', '它', '咱', '们', '这', '那', '哪', '个', '些',
  '吗', '呢', '吧', '啊', '呀', '哦', '嗯', '哈',
  '就', '都', '也', '很', '还', '又', '再', '才', '只', '太', '更', '最', '比较', '非常',
  '要', '会', '能', '可', '可以', '应该', '需', '得', '该',
  '把', '被', '给', '对', '从', '到', '向', '让', '使', '跟', '为', '于', '由',
  '什么', '怎么', '怎样', '如何', '多少', '几', '为什么', '哪些', '哪个',
  // 频次/程度类虚词：8 卡语料里 df 常为 1，idf 最高，会盖过真正的主题词
  '每天', '每日', '一天', '吃多', '合适', '好多', '大概', '大约', '一般', '具体',
  '如果', '但是', '但', '而且', '因为', '所以', '然后', '时候', '一点', '有点', '一下',
  '着', '过', '地', '吗', '嘛', '啦', '哇'
]

const STOP_SET = new Set(STOP)
const CJK_RE = /[\u4e00-\u9fff]/
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g
// 英文词 + 数字量词（100g / 4.184 / 2250 / 5%）。数字必须进来，否则「4.184 是多少」这类查询直接 0 命中
const ASCII_WORD_RE = /[a-zA-Z][a-zA-Z0-9+\-]*|[0-9]+(?:\.[0-9]+)?[a-zA-Z%·]*/g
/**
 * 未进词表的 bigram 兜底碎片（「每天」「吃多」「合适」）在打分里的权重。
 * 8 卡语料里这类碎片 df 常为 1，idf 最高，会和主题词抢排序（实测「蛋白质…」被「碳水卡」压过）。
 * 只降打分权重，不动覆盖率分母——覆盖率口径一旦混进这些碎片，正常查询会整片误伤（见方案 §7.5）。
 */
const W_OOV = 0.3

/* ---------------- 词典（与 ICU 解耦） ---------------- */

/**
 * 词表状态。索引自带宽表快照（index.lex），运行时按 meta.lexiconVersion 做一次装载，
 * 因此「构建期」与「运行期」的词空间必然同源——不再依赖 Intl.Segmenter 是否存在。
 */
let LEXSET = null
let LEXMAX = 2
let LEXVER = ''

/**
 * 显式装载词表（离线构建脚本用；运行时由 retrieve 内部按索引快照装载）
 * @param {string[]} terms
 * @param {string} [version]
 */
function useLexicon(terms, version) {
  const list = Array.isArray(terms) ? terms.filter((t) => typeof t === 'string' && t.length > 0) : []
  LEXSET = new Set(list.map((t) => t.toLowerCase()))
  LEXMAX = list.reduce((m, t) => Math.max(m, t.length), 2)
  LEXVER = String(version || '')
  return { size: list.length, maxLen: LEXMAX }
}

/** 按索引自带快照装载词表（幂等，version 不变则跳过） */
function ensureLex(index) {
  const ver = String((index.meta && index.meta.lexiconVersion) || '0')
  if (LEXSET && LEXVER === ver) return
  useLexicon(Array.isArray(index.lex) ? index.lex : [], ver)
}

/** 统一大小写与空白，保留中文原样 */
function norm(text) {
  return String(text == null ? '' : text).toLowerCase().replace(/[\s\u3000]+/g, ' ')
}

/**
 * 查询侧口语同义词归一（只作用于 query，不作用于语料）。
 * 语料用书面词（外食 / 能量缺口），用户说「外卖」「热量缺口」时若不归一会直接零命中。
 * 只收高频且语义等价的词，不做扩大解释。
 */
const SYNONYMS = [
  ['外卖', '外食'], ['外送', '外食'], ['下馆子', '外食'],
  ['减肥', '减脂'], ['减重', '减脂'], ['瘦身', '减脂'],
  ['热量缺口', '能量缺口'], ['热量盈余', '能量盈余'],
  ['卡路里', 'kcal'], ['大卡', 'kcal']
]

function applySynonyms(text) {
  let t = String(text == null ? '' : text)
  for (const pair of SYNONYMS) t = t.split(pair[0]).join(pair[1])
  return t
}

/** CJK 二元组：连续中文串按 2 字滑窗切，单字段落保留单字 */
function cjkBigrams(run) {
  const out = []
  if (run.length === 1) return [run]
  for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
  return out
}

/** 二元组分词：中文 bigram + 英文/数字整词 */
function biTokens(text) {
  const s = norm(text)
  const out = []
  const runs = s.match(CJK_RUN_RE) || []
  for (const r of runs) {
    for (const t of cjkBigrams(r)) out.push(t)
  }
  const words = s.match(ASCII_WORD_RE) || []
  for (const w of words) if (w.length >= 2) out.push(w)
  return out
}

/**
 * 词典分词：最大正向匹配；未命中的连续片段走 bigram。
 * 好处是食物名/营养术语这类封闭集合不会被通用分词器切碎，且不同 Node/ICU 结果一致。
 */
function lexTokens(text) {
  const s = norm(text)
  if (!LEXSET || !LEXSET.size) return biTokens(text)
  const out = []
  let buf = ''
  let i = 0

  const flush = () => {
    if (!buf) return
    for (const r of (buf.match(CJK_RUN_RE) || [])) out.push(...cjkBigrams(r))
    for (const w of (buf.match(ASCII_WORD_RE) || [])) if (w.length >= 2) out.push(w)
    buf = ''
  }

  while (i < s.length) {
    let hit = ''
    for (let l = Math.min(LEXMAX, s.length - i); l >= 2; l--) {
      const t = s.slice(i, i + l)
      if (LEXSET.has(t)) { hit = t; break }
    }
    if (hit) {
      flush()
      out.push(hit)
      // 长词补一个「词首二字」：蛋白质 → 蛋白。否则用户问「蛋白吃多少」时，
      // 只在语料里出现「蛋白质」的卡完全零命中（BM25 是精确词匹配，不做词干还原）。
      if (hit.length >= 3 && LEXSET.has(hit.slice(0, 2))) out.push(hit.slice(0, 2))
      i += hit.length
      continue
    }
    const c = s[i]
    if (LEXSET.has(c)) { flush(); out.push(c); i += 1; continue }
    buf += c
    i += 1
  }
  flush()
  return out
}

/**
 * 统一分词入口
 * @param {string} text
 * @param {'word'|'bi'} space 索引里记录的分词空间（word = 词典最大匹配）
 * @returns {string[]}
 */
function tokenize(text, space) {
  const raw = space === 'bi' ? biTokens(text) : lexTokens(text)
  const out = []
  for (const t of raw) {
    if (!t || STOP_SET.has(t)) continue
    out.push(t)
  }
  return out
}

/**
 * 检索
 * @param {object} index  build-kb 产出的索引对象
 * @param {string} query  用户原始问题
 * @param {object} [opts]
 * @param {number} [opts.topN=20]   粗召回条数
 * @param {number} [opts.topK=4]    进 prompt 条数
 * @param {string[]} [opts.tags]    期望命中的 tag slug 列表（软过滤）
 * @param {number} [opts.ratio=0.55] 相对阈值系数（占位值，跑基线后反推）
 * @returns {{hits:Array, candidates:Array, space:string, usedFallback:boolean,
 *           valid:boolean, reason:string, top1:number, mean:number, threshold:number,
 *           coverage:number}}
 */
function retrieve(index, query, opts) {
  if (!index || !index.chunks || !index.post) throw new Error('INDEX_INVALID')
  ensureLex(index)
  const o = opts || {}
  const topN = Math.max(1, Math.min(100, Number(o.topN) || 20))
  const topK = Math.max(1, Math.min(10, Number(o.topK) || 4))
  const ratio = isFinite(o.ratio) ? Number(o.ratio) : 0.55
  const minCov = isFinite(o.minCov) ? Number(o.minCov) : 0.34
  const wantTags = Array.isArray(o.tags) ? o.tags.slice(0, 20) : []
  const qNorm = applySynonyms(query) // 只影响查询侧分词，不改语料

  const meta = index.meta || {}
  const k1 = Number(meta.k1) || 1.2
  const b = Number(meta.b) || 0.75
  const N = Number(meta.N) || index.chunks.length
  const avgLen = Number(meta.avgLen) || 1

  // 1. 选分词空间：先 word，全 0 命中再 bi
  const spaces = Array.isArray(meta.spaces) && meta.spaces.length ? meta.spaces : ['word']
  let space = spaces.indexOf('word') >= 0 ? 'word' : spaces[0]
  let sc = scoreSpace(space)
  if ((!sc.rows.length) && spaces.indexOf('bi') >= 0 && space !== 'bi') {
    space = 'bi'
    sc = scoreSpace(space)
  }
  if (!sc.rows.length) {
    return {
      hits: [], candidates: [], space, usedFallback: false, coverage: 0,
      valid: false, reason: 'NO_MATCH', top1: 0, mean: 0, threshold: 0
    }
  }
  const coverage = sc.coverage || 0

  // 2. 排序取 topN
  const scored = sc.rows
  scored.sort((a, c) => c.score - a.score || a.i - c.i)
  const top = scored.slice(0, topN)
  const top1 = top[0].score
  const mean = top.reduce((s, x) => s + x.score, 0) / top.length
  const threshold = mean * ratio

  // 3. tag 软过滤
  let usedFallback = false
  let picked = top
  if (wantTags.length) {
    const f = top.filter((x) => {
      const tags = (index.chunks[x.i] && index.chunks[x.i].tags) || []
      for (const t of wantTags) if (tags.indexOf(t) >= 0) return true
      return false
    })
    if (f.length >= topK) picked = f
    else usedFallback = true
  }

  // 4. 有效性判定：相对分阈值（比的是 top1 与 topN 均分）+ 查询词覆盖率
  //    只用相对分会在「候选很少」时退化成恒真（均分≈top1），所以必须叠一层覆盖率门槛。
  let reason = 'OK'
  if (coverage < minCov) reason = 'LOW_COVERAGE'
  else if (top1 < threshold) reason = 'BELOW_THRESHOLD'
  const valid = reason === 'OK'

  const toHit = (x) => ({
    id: index.chunks[x.i].id,
    doc: index.chunks[x.i].doc,
    section: index.chunks[x.i].section,
    tags: index.chunks[x.i].tags,
    effective_from: index.chunks[x.i].effective_from,
    score: Math.round(x.score * 1000) / 1000,
    text: index.chunks[x.i].text
  })

  return {
    hits: valid ? picked.slice(0, topK).map(toHit) : [],
    candidates: top.slice(0, topN).map(toHit),
    space,
    usedFallback,
    coverage: Math.round(coverage * 100) / 100,
    valid,
    reason,
    top1: Math.round(top1 * 1000) / 1000,
    mean: Math.round(mean * 1000) / 1000,
    threshold: Math.round(threshold * 1000) / 1000
  }

  /** 在给定分词空间内对全部 chunk 打分（BM25），同时回报「按 idf 加权」的查询词覆盖率 */
  function scoreSpace(sp) {    const post = index.post[sp]
    if (!post) return { rows: [], total: 0, matched: 0, coverage: 0 }
    const toks = Array.from(new Set(tokenize(qNorm, sp)))
    if (!toks.length) return { rows: [], total: 0, matched: 0, coverage: 0 }
    const acc = new Map() // chunkIdx -> score
    // 未收录的词按最稀有词的 idf 计权：这样「鸡胸肉」这类具体名词没被覆盖时，
    // 一个泛词（蛋白质）命中不能把覆盖率撑起来。
    const idfRare = Math.log(1 + (N - 0.5) / 1.0)
    let totalW = 0
    let matchedW = 0
    let matched = 0
    for (const t of toks) {
      const list = post[t]
      if (!list) {
        // 分母只算「能承载信息的词」：词表词、英文/数字量词。
        // 「多少合适」这类未命中片段会被 bigram 兜底切成 少合/合适，
        // 若按全权重计入未覆盖，会把一条本可放行的查询打到拒答。
        if (LEXSET.has(t) || /[a-z0-9]/i.test(t)) totalW += idfRare
        continue
      }
      matched++
      const df = list.length
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      totalW += idf
      matchedW += idf
      // 未进词表的 bigram 兜底词（「每天」「吃多」「合适」）在 8 卡语料里 df 常常是 1，
      // idf 反而最高，会把真正的主题词（df 较大的「蛋白质」）压下去——实测
      // 「蛋白质每天吃多少比较合适」把「碳水卡」排到 top1。给这类碎片降权。
      const w = (LEXSET.has(t) || /[a-z0-9]/i.test(t)) ? 1 : W_OOV
      for (const pair of list) {
        const i = pair[0]
        const tf = pair[1]
        const len = index.chunks[i].len || 1
        const s = w * idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * len / avgLen))
        acc.set(i, (acc.get(i) || 0) + s)
      }
    }
    const rows = []
    for (const [i, score] of acc) if (score > 0) rows.push({ i, score })
    return { rows, total: toks.length, matched, coverage: totalW ? matchedW / totalW : 0 }
  }
}

module.exports = {
  retrieve,
  tokenize,
  biTokens,
  lexTokens,
  useLexicon,
  applySynonyms,
  hasLexicon: function () { return !!(LEXSET && LEXSET.size) },
  STOP
}
