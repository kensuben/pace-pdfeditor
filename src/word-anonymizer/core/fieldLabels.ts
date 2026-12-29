import { OOXML_NAMESPACES } from './constants'
import { foldSearchString } from './normalize'
import { findSensitive, type SensitiveMatch } from './sensitive'
import type { SensitiveKind } from './types'

/**
 * Nhận nhãn trường thông tin nằm ở ô BÊN TRÁI của bảng, kể cả nhãn song ngữ
 * ("Bên A:" / "Party A:" hai dòng, hoặc "Số tài khoản/ Account Number" một dòng).
 */
export type FieldKind =
  | SensitiveKind
  | 'party'
  | 'representative'
  | 'position'
  | 'authorization'
  | 'contractNo'
  | 'accountName'
  | 'bank'

const ROLE =
  '(?:[a-d]|(?:mua|ban|thue|cho thue|giao|nhan|cung cap|su dung)(?: (?:dich vu|hang(?: hoa)?|san pham|thau|khoan))?)'

// So trên chuỗi đã bỏ dấu, chữ thường, một khoảng trắng.
const FIELD_PATTERNS: [FieldKind, RegExp][] = [
  ['email', /^e ?mail(?: address)?$/],
  ['party', new RegExp(`^(?:ben ${ROLE}|party [a-d]|(?:the )?(?:customer|client|supplier|(?:service )?provider|seller|buyer|vendor|contractor)|khach hang|nha cung cap(?: dich vu)?|nha thau)$`)],
  [
    'representative',
    /^(?:(?:nguoi )?dai dien(?: theo phap luat| boi)?|(?:legally )?represented by|(?:legal |authori[sz]ed )?representative)$/,
  ],
  ['position', /^(?:chuc vu|chuc danh|title|position)$/],
  ['authorization', /^(?:theo )?giay uy quyen(?: so)?$/],
  ['contractNo', /^(?:hop dong(?: so)?|so hop dong|(?:contract|agreement) (?:no|number))$/],
  ['accountName', /^(?:ten (?:chu )?tai khoan|chu tai khoan|account (?:name|holder)|beneficiary(?: name)?)$/],
  ['bank', /^(?:(?:tai |ten )?ngan hang(?: thu huong)?|(?:beneficiary )?bank(?: name)?)$/],
  ['bankAccount', /^(?:stk|so tai khoan|tai khoan(?: so| ngan hang)?|(?:bank )?account(?: no| number)?)$/],
  [
    'taxCode',
    /^(?:mst|ma so (?:thue|doanh nghiep)|(?:vat|tax)(?: registration)? (?:code|no|number|id)|tax identification number|enterprise code)$/,
  ],
  [
    'nationalId',
    /^(?:(?:so )?(?:cccd|cmnd)(?: cmnd| cccd)?|(?:so )?(?:can cuoc(?: cong dan)?|chung minh(?: nhan dan| thu)?)|so dinh danh(?: ca nhan)?|id(?: card)?(?: no| number)?|identity card(?: no| number)?)$/,
  ],
  [
    'address',
/^(?:dia chi(?: [a-z]+){0,4}|tru so(?: chinh)?|vp|vpgd|vpdd|van phong(?: giao dich| dai dien| chinh)?|noi cu tru|noi o(?: hien tai)?|cho o(?: hien tai)?|ho khau(?: thuong tru)?|(?:[a-z]+ ){0,2}address|(?:head|registered|main|transaction|representative|branch) office)$/,
  ],
  ['phone', /^(?:(?:so )?dien thoai|dt|sdt|tel|telephone|phone(?: no| number)?|hotline|mobile|fax)$/],
]

/** Nhãn đại diện đặt trước giá trị để dùng lại bộ nhận diện theo ngữ cảnh sẵn có. */
const CONTEXT_PREFIX: Partial<Record<FieldKind, string>> = {
  taxCode: 'Mã số thuế: ',
  nationalId: 'CCCD: ',
  bankAccount: 'Số tài khoản: ',
  address: 'Địa chỉ: ',
  phone: 'Điện thoại: ',
}

export interface FieldLabel {
  kind: FieldKind
  /** Phần nhãn đầu tiên, nguyên văn ("Bên A", "Party A"…). */
  text: string
}

function classifyPiece(piece: string): FieldKind | null {
  const folded = foldSearchString(piece)
    .replace(/^\s*(?:(?:\d+|[a-z]|[ivx]+)[.)]\s*)+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  if (!folded) return null
  return FIELD_PATTERNS.find(([, rx]) => rx.test(folded))?.[0] ?? null
}

/** Trả nhãn khi TOÀN BỘ chuỗi chỉ gồm nhãn (một hoặc nhiều ngôn ngữ), ngược lại null. */
export function parseFieldLabel(raw: string): FieldLabel | null {
  if (!raw.trim() || raw.length > 160) return null
  const pieces = raw
    .replace(/\([^)]*\)/g, ' ')
    .split(/[\n\r\t:/|]+/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s))
  if (pieces.length === 0) return null
  const kinds = pieces.map(classifyPiece)
  if (kinds.some((k) => k === null)) return null
  return { kind: kinds[0]!, text: pieces[0].replace(/[\s.–—-]+$/, '') }
}

/** Dòng tự mang nhãn ("Điện thoại: …") hoặc bản thân là nhãn thì không nhận nhãn từ ô bên trái. */
export function hasOwnLabel(line: string): boolean {
  if (parseFieldLabel(line)) return true
  const colon = line.indexOf(':')
  return colon > 0 && parseFieldLabel(line.slice(0, colon)) !== null
}

function isW(node: Node | null, name: string): node is Element {
  return (
    node?.nodeType === 1 &&
    (node as Element).localName === name &&
    (node as Element).namespaceURI === OOXML_NAMESPACES.w
  )
}

/** Chữ của ô (không gồm bảng lồng, không gồm chữ đã xoá), mỗi đoạn một dòng. */
function cellText(cell: Element): string {
  let out = ''
  const walk = (node: Node) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1 || isW(c, 'tbl')) continue
      if (isW(c, 't')) out += c.textContent || ''
      else if (isW(c, 'tab')) out += '\t'
      else if (isW(c, 'br') || isW(c, 'cr')) out += '\n'
      else walk(c)
      if (isW(c, 'p')) out += '\n'
    }
  }
  walk(cell)
  return out.trim()
}

/** Nhãn của ô bên trái; bỏ qua cột chỉ có dấu hai chấm (MST | : | 0101…). */
export function labelLeftOfCell(cell: Element): FieldLabel | null {
  for (let s = cell.previousSibling; s; s = s.previousSibling) {
    if (!isW(s, 'tc')) continue
    const text = cellText(s)
    if (text === ':') continue
    return parseFieldLabel(text)
  }
  return null
}

export function cellLabelOfParagraph(p: Element): FieldLabel | null {
  for (let n = p.parentNode; n; n = n.parentNode) {
    if (isW(n, 'tc')) return labelLeftOfCell(n)
    if (isW(n, 'txbxContent')) return null
  }
  return null
}

const overlaps = (a: SensitiveMatch, b: SensitiveMatch) => a.start < b.end && b.start < a.end

/**
 * Nhận diện một giá trị khi đã biết nhãn của nó; vị trí trả về tính theo `value`.
 * wholeLine chỉ đúng với ô bảng; ở đoạn thường, sau địa chỉ có thể còn câu khác.
 */
function findLabelled(
  kind: FieldKind,
  value: string,
  wholeLine: boolean
): SensitiveMatch[] | null {
  const prefix = CONTEXT_PREFIX[kind]
  if (!prefix || !/[\p{L}\p{N}]/u.test(value) || hasOwnLabel(value)) return null
  return findSensitive(prefix + value, wholeLine)
    .map((m) => ({ ...m, start: m.start - prefix.length, end: m.end - prefix.length }))
    .filter((m) => m.start >= 0)
}

/** Dòng dạng "Nhãn: giá trị" hoặc "Nhãn ⇥ giá trị" với nhãn mà findSensitive không tự biết (VPGD…). */
function findByOwnLabel(line: string): SensitiveMatch[] {
  const m = /^([^:\t]{1,100})[:\t][\s:]*/.exec(line)
  const label = m && parseFieldLabel(m[1])
  if (!label) return []
  const start = m[0].length
  const value = line.slice(start).split('\t')[0]
  return (findLabelled(label.kind, value, false) ?? []).map((x) => ({
    ...x,
    start: x.start + start,
    end: x.end + start,
  }))
}

/** Như findSensitive, có thêm ngữ cảnh nhãn từ ô bên trái hoặc nhãn đầu dòng. */
export function findSensitiveInParagraph(text: string, p: Element): SensitiveMatch[] {
  if (!text.trim()) return []
  const base = findSensitive(text)
  const label = cellLabelOfParagraph(p)

  const result: SensitiveMatch[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    const end = offset + line.length
    const labelled = (label && findLabelled(label.kind, line, true)) ?? findByOwnLabel(line)
    const shifted = labelled.map((m) => ({ ...m, start: m.start + offset, end: m.end + offset }))
    // Kết quả theo nhãn chính xác hơn nên được ưu tiên khi trùng vị trí
    result.push(
      ...shifted,
      ...base.filter(
        (m) => m.start >= offset && m.end <= end && !shifted.some((x) => overlaps(m, x))
      )
    )
    offset = end + 1
  }
  return result.sort((a, b) => a.start - b.start)
}
