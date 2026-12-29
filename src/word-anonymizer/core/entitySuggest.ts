import { parseFieldLabel } from './fieldLabels'
import { foldSearchString } from './normalize'
import { LabelSuggestion, SuggestParagraph } from './types'

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const ORG_KEYWORDS = [
  'TỔNG CÔNG TY',
  'TONG CONG TY',
  'CÔNG TY',
  'CONG TY',
  'TẬP ĐOÀN',
  'TAP DOAN',
  'TRUNG TÂM',
  'TRUNG TAM',
  'NGÂN HÀNG',
  'NGAN HANG',
  'HỢP TÁC XÃ',
  'HOP TAC XA',
  'CHI NHÁNH',
  'CHI NHANH',
  'VĂN PHÒNG',
  'VAN PHONG',
  'HỘ KINH DOANH',
  'HO KINH DOANH',
  'VIỆN',
  'VIEN',
  'TRƯỜNG',
  'TRUONG',
]

// Authorization pattern: "Giấy (ủy|uỷ) quyền số" (diacritic-insensitive, anywhere in paragraph)
const AUTH_REGEX =
  /(?:giấy|giay)\s+(?:ủy|uỷ|uy)\s+(?:quyền|quyen)\s+(?:số|so)(?:\s*[:.-]\s*|\s+)([^\t\n,)\r]+?)(?=(?:\s+(?:ngày|ngay)\b)|[,)\t\n\r]|$)/gi

// Contract number pattern: "Hợp đồng số" or "Số hợp đồng:"
const CONTRACT_REGEX =
  /(?:(?:hợp|hop)\s+(?:đồng|dong)\s+(?:số|so)|(?:số|so)\s+(?:hợp|hop)\s+(?:đồng|dong)\s*:|(?:contract|agreement)\s+(?:no|number)(?=\s*[.:]))(?:\s*[:.-]\s*|\s+)([^\t\n,)\r]+?)(?=(?:\s+(?:ngày|ngay)\b)|[,)\t\n\r]|$)/gi

// Các nhãn dưới đây phải ở đầu dòng hoặc sau tab, theo sau là ":" hoặc tab; nhãn có thể viết kèm
// bản dịch: "Bên A / Party A:", "Đại diện (Represented by):". Lưu ý khi dòng chỉ có nhãn và xuống
// dòng là nhãn tiếng Anh ("Bên A:" ⏎ "Party A: …") thì không lấy nhãn tiếng Anh làm giá trị.
const LABEL_START = String.raw`(?:^|[\t\r\n])\s*(?:(?:\d+|[a-zA-Z]|[ivxIVX]+)[.)–—:-]\s*)*`
const LABEL_END =
  String.raw`(?:\s*\([^)]*\))?(?:[ ]*\/[ ]*[^:\t\r\n]{1,40}?)?(?:\s*:\s*|\t\s*)` +
  String.raw`(?!\s*(?:party\s+[a-d]|the\s+customer|represented\s+by|title|position|account\s+name|bank)\s*[:\t\r\n])([^\t\r\n]+)`

function labelRegex(labels: string, start = LABEL_START): RegExp {
  return new RegExp(`${start}(?:${labels})${LABEL_END}`, 'gi')
}

// Bên gọi bằng danh từ chung; chỉ nhận khi giá trị trông như tên tổ chức
const ROLE_NOUN = String.raw`(?:the\s+)?(?:customer|client|supplier|(?:service\s+)?provider|seller|buyer|vendor|contractor)|(?:khách|khach)\s+(?:hàng|hang)|(?:nhà|nha)\s+(?:cung\s+(?:cấp|cap)(?:\s+(?:dịch|dich)\s+(?:vụ|vu))?|(?:thầu|thau))`
const ROLE_NOUN_LABEL_REGEX = new RegExp(String.raw`^\s*(?:(?:\d+|[a-zA-Z]|[ivxIVX]+)[.)–—:-]\s*)*(?:${ROLE_NOUN})`, 'i')

const PARTY_REGEX = labelRegex(
  String.raw`(?:bên|ben)\s+(?:[a-d]|mua|bán|ban|thuê|thue|cho\s+thuê|cho\s+thue|giao|nhận|nhan|cung\s+cấp|cung\s+cap|sử\s+dụng|su\s+dung)(?:\s+(?:dịch\s+vụ|dich\s+vu|hàng(?:\s+hóa|\s+hoá)?|hang(?:\s+hoa)?|sản\s+phẩm|san\s+pham|thầu|thau|khoán|khoan))?|party\s+[a-d]|${ROLE_NOUN}`
)

const REP_REGEX = labelRegex(
  String.raw`(?:(?:người|nguoi)\s+)?(?:đại|dai)\s+(?:diện|dien)(?:\s+theo\s+(?:pháp|phap)\s+(?:luật|luat)|\s+(?:bởi|boi))?|(?:legally\s+)?represented\s+by|(?:legal\s+|authori[sz]ed\s+)?representative`
)

// Chức vụ thường nằm cùng dòng với người đại diện, cách nhau bằng tab hoặc nhiều khoảng trắng
const POS_REGEX = labelRegex(
  String.raw`(?:chức|chuc)\s+(?:vụ|vu|danh)|title|position`,
  String.raw`(?:${LABEL_START}|[ \u00a0]{2,})`
)

const ACCOUNT_NAME_REGEX = labelRegex(
  String.raw`(?:tên|ten)\s+(?:(?:chủ|chu)\s+)?(?:tài|tai)\s+(?:khoản|khoan)|(?:chủ|chu)\s+(?:tài|tai)\s+(?:khoản|khoan)|account\s+(?:name|holder)|beneficiary(?:\s+name)?`
)

const BANK_REGEX = labelRegex(
  String.raw`(?:(?:tại|tai|tên|ten)\s+)?(?:ngân|ngan)\s+(?:hàng|hang)(?:\s+(?:thụ|thu)\s+(?:hưởng|huong))?|(?:beneficiary\s+)?bank(?:\s+name)?`
)

const ENGLISH_LABEL_REGEX =
  /^\s*(?:(?:\d+|[a-z]|[ivx]+)[.)–—:-]\s*)*(?:party|(?:the\s+)?(?:customer|client|supplier|service|provider|seller|buyer|vendor|contractor)|legal|represent|authori|account|beneficiary)/i

const ENGLISH_ORG_REGEX =
  /(?<![\p{L}\p{N}])(?:co\.?,?\s*ltd|ltd|limited|company|corporation|corp|inc|jsc|llc|group|school|institute|academy|university|cent(?:er|re)|bank|foundation|gmbh|plc|pte|office|vpđd)(?![\p{L}\p{N}])/iu

const TITLE_WORD = String.raw`(?:ông|ong|bà|ba|mrs|mr|ms)\.?`
const TITLE_PREFIX_REGEX = new RegExp(
  String.raw`^${TITLE_WORD}(?:\s*\/\s*${TITLE_WORD})?(?=\s|$|[:.-])(?:\s*[:.-]\s*|\s+)`,
  'iu'
)
/** Ô chỉ ghi "Ông", "Ông/Bà" (chưa điền tên): không phải giá trị cần che. */
const TITLE_ONLY_REGEX = new RegExp(String.raw`^${TITLE_WORD}(?:\s*\/\s*${TITLE_WORD})?$`, 'iu')

const CONTRACT_LABEL_NAMES = [
  'chức vụ',
  'chuc vu',
  'đại diện',
  'dai dien',
  'người đại diện',
  'nguoi dai dien',
  'đại diện theo pháp luật',
  'dai dien theo phap luat',
  'đại diện bởi',
  'dai dien boi',
  'bên a',
  'ben a',
  'bên b',
  'ben b',
  'bên c',
  'ben c',
  'bên d',
  'ben d',
  'bên mua',
  'ben mua',
  'bên bán',
  'ben ban',
  'bên thuê',
  'ben thue',
  'bên cho thuê',
  'ben cho thue',
  'bên giao',
  'ben giao',
  'bên nhận',
  'ben nhan',
  'bên cung cấp',
  'ben cung cap',
  'bên sử dụng',
  'ben su dung',
  'địa chỉ',
  'dia chi',
  'điện thoại',
  'dien thoai',
  'mã số thuế',
  'ma so thue',
  'fax',
  'email',
  'tài khoản',
  'tai khoan',
  'ngân hàng',
  'ngan hang',
  'hợp đồng',
  'hop dong',
  'hợp đồng số',
  'hop dong so',
  'số hợp đồng',
  'so hop dong',
  'giấy ủy quyền',
  'giay uy quyen',
  'giấy uỷ quyền',
  'giay u y quyen',
  'giấy ủy quyền số',
  'giấy uỷ quyền số',
  'giay uy quyen so',
]

function isLabelName(str: string): boolean {
  const norm = str
    .trim()
    .toLowerCase()
    .normalize('NFC')
    .replace(/^[:;,.\-_()"'“”‘’…\s]+/, '')
    .replace(/[:;,.\-_()"'“”‘’…\s]+$/, '')
  return CONTRACT_LABEL_NAMES.includes(norm) || parseFieldLabel(str) !== null
}

function isLabelPrefix(str: string): boolean {
  const norm = str
    .trim()
    .toLowerCase()
    .normalize('NFC')
    .replace(/^[:;,.\-_()"'“”‘’…\s]+/, '')
    .replace(/[:;,.\-_()"'“”‘’…\s]+$/, '')
  if (norm.length < 2) return false
  return CONTRACT_LABEL_NAMES.some((label) => label.startsWith(norm))
}

function cleanValue(str: string): string {
  let res = str.trim()
  res = res.replace(/^[:;,.\-_()"'“”‘’…\s]+/, '').replace(/[:;,.\-_()"'“”‘’…\s]+$/, '')
  return res.trim().normalize('NFC')
}

function isValidValue(str: string): boolean {
  if (str.length < 3) return false
  // Check if string is only placeholder characters (dots, underscores, dashes, ellipsis)
  if (/^[\s._…\-–—]+$/.test(str)) return false
  if (TITLE_ONLY_REGEX.test(str)) return false
  return true
}

function looksLikeOrganization(val: string): boolean {
  return ENGLISH_ORG_REGEX.test(val) || findOrgKeyword(val) !== -1
}

function cutOrgPrefix(val: string): string {
  const idx = findOrgKeyword(val)
  return idx === -1 ? val : val.slice(idx)
}

function findOrgKeyword(val: string): number {
  let earliestIdx = -1
  for (const kw of ORG_KEYWORDS) {
    const rx = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(kw)}(?![\\p{L}\\p{N}])`, 'gui')
    const match = rx.exec(val)
    if (match) {
      if (earliestIdx === -1 || match.index < earliestIdx) {
        earliestIdx = match.index
      }
    }
  }
  return earliestIdx
}

function getOccurrenceSources(
  p: SuggestParagraph,
  valStart: number,
  valEnd: number
): ('body' | 'deleted')[] {
  if (p.charSources && valStart >= 0 && valEnd > valStart) {
    const slice = p.charSources.slice(valStart, valEnd)
    const res: ('body' | 'deleted')[] = []
    if (slice.includes('body')) res.push('body')
    if (slice.includes('deleted')) res.push('deleted')
    if (res.length > 0) return res
  }
  return [p.source]
}

// Tên viết tắt của một bên: Sau đây gọi tắt là “ABC” / Hereinafter referred to as “ABC”
const SHORT_NAME_REGEX =
  /(?:(?:gọi|viết|goi|viet)\s+(?:(?:tắt|tat)\s+)?(?:là|la)|referred\s+to\s+as|hereinafter(?:\s+called)?)\s*:?\s*["“”'‘’«]\s*([^"“”'‘’«»\t\n]{2,60}?)\s*["“”'’»]/giu
const GENERIC_SHORT_NAME_REGEX =
  /^(?:the )?(?:ben|party|parties|khach hang|nha cung cap|client|customer|supplier|company|cong ty|hop dong|agreement|contract|doi tac|partner|don vi|chuong trinh|dich vu|services?|program(?:me)?)(?:\s|$)/

interface NamedMatch {
  mapKey: string
  kind: string
  hint: string
  groupIdx: number
  order?: number
  cellId?: string
  english: boolean
  party?: string
}

const PARTY_LETTER_REGEX = /(?:bên|ben|party)\s+([a-d])(?![\p{L}\p{N}])/iu

/**
 * Tên tiếng Anh đi cặp với tên tiếng Việt khi: hai dòng cùng một ô bảng; hoặc "Party A" với "Bên A";
 * hoặc nhãn tiếng Anh nằm ngay dưới nhãn tiếng Việt cùng loại.
 */
function findVietnamesePair(named: NamedMatch[], cur: NamedMatch): NamedMatch | undefined {
  return named
    .filter((n) => {
      if (n.kind !== cur.kind || n.hint !== cur.hint) return false
      if (cur.cellId && n.cellId === cur.cellId) return true
      if (!cur.english || n.english) return false
      return cur.party ? n.party === cur.party : cur.groupIdx - n.groupIdx <= 2
    })
    .pop()
}

export function suggestFromLabels(paragraphs: SuggestParagraph[]): LabelSuggestion[] {
  const map = new Map<string, LabelSuggestion>()
  const seenInParagraph = new Set<string>()

  // Group paragraphs by paraKey to allow cross-stream inspection (original vs body) for the same paragraph
  const paraGroups = new Map<string, SuggestParagraph[]>()
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const p = paragraphs[pIdx]
    const paraKey = p.paraId !== undefined ? String(p.paraId) : `idx_${pIdx}`
    const list = paraGroups.get(paraKey)
    if (list) {
      list.push(p)
    } else {
      paraGroups.set(paraKey, [p])
    }
  }

  // Tên bên/người đã gặp, để ghép tên tiếng Anh với tên tiếng Việt của cùng một bên
  const named: NamedMatch[] = []
  let groupIdx = -1

  for (const [paraKey, groupParas] of paraGroups.entries()) {
    groupIdx++
    const rawMatches: Array<{
      kind: 'organization' | 'representative' | 'keyword'
      hint: 'party' | 'representative' | 'position' | 'authorization' | 'contractNo' | 'bank'
      value: string
      normVal: string
      stream: 'original' | 'body'
      sources: ('body' | 'deleted')[]
      label?: string
    }> = []

    for (const p of groupParas) {
      const text = p.text || ''
      if (!text.trim()) continue

      const stream: 'original' | 'body' =
        p.stream ??
        (p.charSources?.includes('deleted') || p.source === 'deleted' ? 'original' : 'body')

      // 1. Authorization: Giấy (ủy|uỷ) quyền số (anywhere in paragraph, must contain digit)
      AUTH_REGEX.lastIndex = 0
      let authMatch: RegExpExecArray | null
      while ((authMatch = AUTH_REGEX.exec(text)) !== null) {
        const rawVal = authMatch[1] || ''
        const cleaned = cleanValue(rawVal)
        if (isValidValue(cleaned) && /\d/.test(cleaned) && !isLabelName(cleaned)) {
          const groupOffset = authMatch[0].lastIndexOf(authMatch[1])
          const groupStart = authMatch.index + (groupOffset >= 0 ? groupOffset : 0)
          const cleanedOffset = authMatch[1].indexOf(cleaned)
          const valStart = groupStart + (cleanedOffset >= 0 ? cleanedOffset : 0)
          const valEnd = valStart + cleaned.length
          rawMatches.push({
            kind: 'keyword',
            hint: 'authorization',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            sources: getOccurrenceSources(p, valStart, valEnd),
          })
        }
      }

      // 2. Contract No: Hợp đồng số / Số hợp đồng: (must contain digit)
      CONTRACT_REGEX.lastIndex = 0
      let contractMatch: RegExpExecArray | null
      while ((contractMatch = CONTRACT_REGEX.exec(text)) !== null) {
        const rawVal = contractMatch[1] || ''
        const cleaned = cleanValue(rawVal)
        if (isValidValue(cleaned) && /\d/.test(cleaned) && !isLabelName(cleaned)) {
          const groupOffset = contractMatch[0].lastIndexOf(contractMatch[1])
          const groupStart = contractMatch.index + (groupOffset >= 0 ? groupOffset : 0)
          const cleanedOffset = contractMatch[1].indexOf(cleaned)
          const valStart = groupStart + (cleanedOffset >= 0 ? cleanedOffset : 0)
          const valEnd = valStart + cleaned.length
          rawMatches.push({
            kind: 'keyword',
            hint: 'contractNo',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            sources: getOccurrenceSources(p, valStart, valEnd),
          })
        }
      }

      // 3. Party: Bên A, Bên mua, etc.
      PARTY_REGEX.lastIndex = 0
      let partyMatch: RegExpExecArray | null
      while ((partyMatch = PARTY_REGEX.exec(text)) !== null) {
        let rawVal = partyMatch[1] || ''
        // If there's another label like "\tĐại diện:" in the same segment, truncate
        const stopIdx = rawVal.search(/[\t\r\n]/)
        if (stopIdx !== -1) {
          rawVal = rawVal.slice(0, stopIdx)
        }
        const trimmed = cleanValue(rawVal)
        const afterOrgCut = cutOrgPrefix(trimmed)
        const cleaned = cleanValue(afterOrgCut)
        if (ROLE_NOUN_LABEL_REGEX.test(partyMatch[0]) && !looksLikeOrganization(cleaned)) continue
        if (isValidValue(cleaned) && !isLabelName(cleaned) && !isLabelPrefix(cleaned)) {
          const groupOffset = partyMatch[0].lastIndexOf(partyMatch[1])
          const groupStart = partyMatch.index + (groupOffset >= 0 ? groupOffset : 0)
          const cleanedOffset = partyMatch[1].indexOf(cleaned)
          const valStart = groupStart + (cleanedOffset >= 0 ? cleanedOffset : 0)
          const valEnd = valStart + cleaned.length
          rawMatches.push({
            kind: 'organization',
            hint: 'party',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            label: partyMatch[0],
            sources: getOccurrenceSources(p, valStart, valEnd),
          })
        }
      }

      // 4. Representative: Đại diện, Người đại diện, etc.
      REP_REGEX.lastIndex = 0
      let repMatch: RegExpExecArray | null
      while ((repMatch = REP_REGEX.exec(text)) !== null) {
        let rawVal = repMatch[1] || ''
        // Up to next "Chức vụ" label / tab / newline
        const posLabelIdx = rawVal.search(/(?:(?:^|[\s\t])(?:chức|chuc)\s+(?:vụ|vu)\s*[:.-]?|\s(?:title|position)\s*:|\t)/i)
        if (posLabelIdx !== -1) {
          rawVal = rawVal.slice(0, posLabelIdx)
        }
        let cleaned = cleanValue(rawVal)
        // Strip title prefix (Ông, Bà, Mr, Mrs, Ms...)
        cleaned = cleaned.replace(TITLE_PREFIX_REGEX, '')
        cleaned = cleanValue(cleaned)
        if (isValidValue(cleaned) && !isLabelName(cleaned) && !isLabelPrefix(cleaned)) {
          const groupOffset = repMatch[0].lastIndexOf(repMatch[1])
          const groupStart = repMatch.index + (groupOffset >= 0 ? groupOffset : 0)
          const cleanedOffset = repMatch[1].indexOf(cleaned)
          const valStart = groupStart + (cleanedOffset >= 0 ? cleanedOffset : 0)
          const valEnd = valStart + cleaned.length
          rawMatches.push({
            kind: 'representative',
            hint: 'representative',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            label: repMatch[0],
            sources: getOccurrenceSources(p, valStart, valEnd),
          })
        }
      }

      // 5. Position: Chức vụ (only at start of line or immediately after tab)
      POS_REGEX.lastIndex = 0
      let posMatch: RegExpExecArray | null
      while ((posMatch = POS_REGEX.exec(text)) !== null) {
        let rawVal = posMatch[1] || ''
        const stopIdx = rawVal.search(/[\t\r\n]/)
        if (stopIdx !== -1) {
          rawVal = rawVal.slice(0, stopIdx)
        }
        const cleaned = cleanValue(rawVal)
        if (isValidValue(cleaned) && !isLabelName(cleaned) && !isLabelPrefix(cleaned)) {
          const groupOffset = posMatch[0].lastIndexOf(posMatch[1])
          const groupStart = posMatch.index + (groupOffset >= 0 ? groupOffset : 0)
          const cleanedOffset = posMatch[1].indexOf(cleaned)
          const valStart = groupStart + (cleanedOffset >= 0 ? cleanedOffset : 0)
          const valEnd = valStart + cleaned.length
          rawMatches.push({
            kind: 'keyword',
            hint: 'position',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            sources: getOccurrenceSources(p, valStart, valEnd),
          })
        }
      }
    }

    // 6. Chủ tài khoản và ngân hàng
    for (const p of groupParas) {
      const text = p.text || ''
      const stream = p.stream ?? (p.source === 'deleted' ? 'original' : 'body')
      for (const [regex, isBank] of [
        [ACCOUNT_NAME_REGEX, false],
        [BANK_REGEX, true],
      ] as const) {
        for (const m of text.matchAll(regex)) {
          let cleaned = cleanValue(m[1])
          const isOrg = !isBank && looksLikeOrganization(cleaned)
          if (isOrg) cleaned = cleanValue(cutOrgPrefix(cleaned))
          if (!isBank && !isOrg) cleaned = cleanValue(cleaned.replace(TITLE_PREFIX_REGEX, ''))
          if (!isValidValue(cleaned) || isLabelName(cleaned) || isLabelPrefix(cleaned)) continue
          const valStart = m.index + m[0].length - m[1].length + Math.max(0, m[1].indexOf(cleaned))
          rawMatches.push({
            kind: isBank ? 'keyword' : isOrg ? 'organization' : 'representative',
            hint: isBank ? 'bank' : isOrg ? 'party' : 'representative',
            value: cleaned,
            normVal: cleaned.toLowerCase().normalize('NFC'),
            stream,
            sources: getOccurrenceSources(p, valStart, valStart + cleaned.length),
            label: m[0],
          })
        }
      }
    }

    const cellId = groupParas[0].cellId

    // Filter out truncated body stream suggestions when the original stream has the full value
    for (const match of rawMatches) {
      if (match.stream === 'body') {
        const isTruncatedPrefixOfOriginal = rawMatches.some(
          (orig) =>
            orig.stream === 'original' &&
            orig.kind === match.kind &&
            orig.hint === match.hint &&
            orig.normVal !== match.normVal &&
            orig.normVal.startsWith(match.normVal)
        )
        if (isTruncatedPrefixOfOriginal) {
          continue
        }
      }

      // Register into map and handle deduplication
      const dedupKey = `${paraKey}|${match.kind}|${match.hint}|${match.normVal}`
      const isFirstInPara = !seenInParagraph.has(dedupKey)
      if (isFirstInPara) {
        seenInParagraph.add(dedupKey)
      }

      const mapKey = `${match.kind}|${match.hint}|${match.normVal}`
      const existing = map.get(mapKey)
      if (existing) {
        if (isFirstInPara) {
          existing.count++
        }
        for (const src of match.sources) {
          if (!existing.sources.includes(src)) {
            existing.sources.push(src)
          }
        }
      } else {
        const current: NamedMatch = {
          mapKey,
          kind: match.kind,
          hint: match.hint,
          groupIdx,
          order: groupParas[0].order,
          cellId,
          english: ENGLISH_LABEL_REGEX.test(match.label ?? ''),
          party: PARTY_LETTER_REGEX.exec(match.label ?? '')?.[1].toLowerCase(),
        }
        const pair = match.kind === 'keyword' ? undefined : findVietnamesePair(named, current)
        const base = pair && map.get(pair.mapKey)
        map.set(mapKey, {
          kind: match.kind,
          hint: match.hint,
          value: match.value,
          count: 1,
          sources: [...match.sources],
          ...(base ? { aliasOf: base.aliasOf ?? base.value } : {}),
        })
        named.push(current)
      }
    }
  }

  // Tên viết tắt chỉ nhận khi có bên đứng trước, có chữ in hoa liền nhau và không phải từ chung
  // ("KHÁCH HÀNG", "Bên A"…); ghép vào chính bên đó.
  for (const p of paragraphs) {
    for (const m of (p.text || '').matchAll(SHORT_NAME_REGEX)) {
      const value = cleanValue(m[1])
      if (!/\p{Lu}{2,}/u.test(value) || GENERIC_SHORT_NAME_REGEX.test(foldSearchString(value))) continue
      const owner = named
        .filter((n) => n.hint === 'party' && n.order !== undefined && n.order <= (p.order ?? -1))
        .reduce<NamedMatch | undefined>((best, n) => (!best || n.order! >= best.order! ? n : best), undefined)
      const base = owner && map.get(owner.mapKey)
      const mapKey = `organization|party|${value.toLowerCase()}`
      if (!base || map.has(mapKey)) continue
      const start = m.index + m[0].indexOf(m[1])
      map.set(mapKey, {
        kind: 'organization',
        hint: 'party',
        value,
        count: 1,
        sources: getOccurrenceSources(p, start, start + m[1].length),
        aliasOf: base.aliasOf ?? base.value,
      })
    }
  }

  return Array.from(map.values())
}
