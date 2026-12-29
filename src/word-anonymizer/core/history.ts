import { OOXML_NAMESPACES } from './constants'
import type { HistoryCategory, HistoryEntry, HistoryMethod, SensitiveKind } from './types'

/** Một lần thay/che/xoá; `location` do nơi gọi điền vì chỉ nơi đó biết đang ở phần nào của tài liệu. */
export type HistoryRecorder = (entry: Omit<HistoryEntry, 'seq' | 'location'>) => void

export const HISTORY_CATEGORY_LABELS: Record<HistoryCategory, string> = {
  identity: 'Người góp ý / được nhắc tên',
  organization: 'Pháp nhân',
  representative: 'Người đại diện',
  keyword: 'Từ khoá',
  email: 'Email',
  phone: 'Số điện thoại',
  nationalId: 'CCCD/CMND',
  taxCode: 'Mã số thuế',
  bankAccount: 'Số tài khoản',
  address: 'Địa chỉ',
  'deleted-text': 'Chữ đã xoá (Track Changes)',
  metadata: 'Thuộc tính tài liệu',
  date: 'Ngày giờ góp ý / sửa đổi',
}

export const HISTORY_METHOD_LABELS: Record<HistoryMethod, string> = {
  replaced: 'Thay bằng nhãn',
  masked: 'Che một phần',
  removed: 'Xoá khỏi file',
}

export function sensitiveMethod(kind: SensitiveKind | undefined): HistoryMethod {
  return kind ? 'masked' : 'replaced'
}

const PART_RULES: { test: RegExp; label: (n: string) => string; rank: number }[] = [
  { test: /^word\/document\.xml$/, label: () => 'Thân văn bản', rank: 0 },
  { test: /^word\/header(\d*)\.xml$/, label: (n) => `Đầu trang${n ? ` ${n}` : ''}`, rank: 1 },
  { test: /^word\/footer(\d*)\.xml$/, label: (n) => `Chân trang${n ? ` ${n}` : ''}`, rank: 2 },
  { test: /^word\/footnotes\.xml$/, label: () => 'Chú thích cuối trang', rank: 3 },
  { test: /^word\/endnotes\.xml$/, label: () => 'Chú thích cuối tài liệu', rank: 4 },
  { test: /^word\/comments\.xml$/, label: () => 'Bình luận', rank: 5 },
  { test: /^word\/charts\/\D*(\d*)\.xml$/, label: (n) => `Biểu đồ${n ? ` ${n}` : ''}`, rank: 6 },
  { test: /^word\/diagrams\/\D*(\d*)\.xml$/, label: (n) => `SmartArt${n ? ` ${n}` : ''}`, rank: 7 },
  { test: /\.rels$/, label: () => 'Liên kết', rank: 8 },
  { test: /^customXml\//, label: () => 'Dữ liệu ẩn (customXml)', rank: 9 },
  { test: /^docProps\//, label: () => 'Thuộc tính tài liệu', rank: 10 },
]

export function describePart(path: string): { label: string; rank: number } {
  for (const rule of PART_RULES) {
    const m = rule.test.exec(path)
    if (m) return { label: rule.label(m[1] || ''), rank: rule.rank }
  }
  return { label: 'Phần khác của file', rank: 11 }
}

function closest(el: Element, localName: string): Element | null {
  let curr: Element | null = el
  while (curr) {
    if (curr.localName === localName) return curr
    curr = curr.parentElement
  }
  return null
}

/** Word lưu khung chữ hai lần (mc:Choice và mc:Fallback); bản Fallback không ghi vào lịch sử để khỏi trùng. */
export function isFallbackCopy(el: Element): boolean {
  return closest(el, 'Fallback') !== null
}

/** Tạo hàm mô tả vị trí của một đoạn trong một phần tài liệu, ví dụ "Thân văn bản, đoạn 12 (trong bảng)". */
export function createParagraphLocator(path: string, doc: Document): (p: Element) => string {
  const { label } = describePart(path)
  const comments = Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'comment'))
  const commentNo = new Map(comments.map((c, i) => [c, i + 1]))
  const paragraphNo = new Map(
    Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'p')).map((p, i) => [p, i + 1])
  )

  return (p) => {
    const comment = closest(p, 'comment')
    if (comment && commentNo.has(comment)) return `${label} số ${commentNo.get(comment)}`
    const no = paragraphNo.get(p)
    if (!no) return label
    return `${label}, đoạn ${no}${closest(p, 'tbl') ? ' (trong bảng)' : ''}`
  }
}
