import { PDFDocument, degrees, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { defaultLoadFontBytes } from './exportPdf'
import { hexToRgb01 } from './geometry'
import { getPageView, viewSizePt, viewToPdf } from './pageGeometry'

/** Chữ ở mép trang: trái, giữa, phải. */
export type MarkRow = [string, string, string]

/** Watermark và đầu trang/chân trang, áp dụng cho cả tài liệu và chỉ ghi vào file khi xuất. */
export interface PageMarks {
  watermark: { text: string; color: string; opacity: number; diagonal: boolean; scale: number }
  header: MarkRow
  footer: MarkRow
  fontSize: number
  color: string
  /** Không in đầu trang/chân trang ở trang 1 (trang bìa). Watermark vẫn in. */
  skipFirstPage: boolean
}

export const EMPTY_PAGE_MARKS: PageMarks = {
  watermark: { text: '', color: '#808080', opacity: 0.2, diagonal: true, scale: 1 },
  header: ['', '', ''],
  footer: ['', '', ''],
  fontSize: 10,
  color: '#333333',
  skipFirstPage: false,
}

export interface PlacedMark {
  text: string
  /** Điểm đầu đường chân chữ, đơn vị pt trong khung nhìn (gốc ở góc trên bên trái). */
  x: number
  y: number
  fontSize: number
  /** Góc xoay ngược chiều kim đồng hồ, tính bằng độ. */
  angle: number
  color: string
  opacity: number
}

const EDGE_X = 36
const EDGE_Y = 28
const SLOT_GAP = 12
const WATERMARK_FILL = 0.8

export const hasWatermark = (m: PageMarks) => m.watermark.text.trim() !== ''
export const hasRow = (row: MarkRow) => row.some((s) => s.trim() !== '')
export const hasPageMarks = (m: PageMarks) => hasWatermark(m) || hasRow(m.header) || hasRow(m.footer)

export function fillTokens(template: string, page: number, total: number, date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const values: Record<string, string> = {
    '{trang}': String(page),
    '{tong}': String(total),
    '{ngay}': `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`,
  }
  return template
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\{trang\}|\{tong\}|\{ngay\}/g, (token) => values[token])
}

/** Tính vị trí chữ của một trang; màn hình xem trước và file xuất dùng chung để luôn khớp nhau. */
export function layoutPageMarks(
  marks: PageMarks,
  page: number,
  total: number,
  size: { width: number; height: number },
  measure: (text: string, fontSize: number) => number,
  date: Date,
): PlacedMark[] {
  const placed: PlacedMark[] = []
  const { watermark } = marks

  if (hasWatermark(marks)) {
    const text = fillTokens(watermark.text, page, total, date)
    const short = Math.min(size.width, size.height)
    const unit = Math.max(measure(text, 1), 0.01)
    // Chữ chéo 45° chiếm (rộng + cao) / √2 theo mỗi chiều
    const fit = watermark.diagonal
      ? (WATERMARK_FILL * short * Math.SQRT2) / (unit + 1)
      : (WATERMARK_FILL * size.width) / unit
    const fontSize = Math.min(fit, short / 4) * watermark.scale
    const angle = watermark.diagonal ? 45 : 0
    const rad = (angle * Math.PI) / 180
    const half = (unit * fontSize) / 2
    const drop = fontSize * 0.35
    placed.push({
      text,
      fontSize,
      angle,
      color: watermark.color,
      opacity: watermark.opacity,
      x: size.width / 2 - Math.cos(rad) * half + Math.sin(rad) * drop,
      y: size.height / 2 + Math.sin(rad) * half + Math.cos(rad) * drop,
    })
  }

  if (marks.skipFirstPage && page === 1) return placed

  const placeRow = (row: MarkRow, baseline: (fontSize: number) => number) => {
    const texts = row.map((s) => fillTokens(s, page, total, date))
    const [left, center, right] = texts.map((s) => (s ? measure(s, marks.fontSize) : 0))
    const available = size.width - EDGE_X * 2
    const side = Math.max(left, right)
    // Ô giữa luôn nằm giữa trang nên mỗi bên phải đủ chỗ cho ô rộng hơn
    const needed = center
      ? center + (side ? 2 * (side + SLOT_GAP) : 0)
      : left + right + (left && right ? SLOT_GAP : 0)
    const shrink = needed > available ? available / needed : 1
    const fontSize = marks.fontSize * shrink
    const xs = [
      EDGE_X,
      (size.width - center * shrink) / 2,
      size.width - EDGE_X - right * shrink,
    ]
    texts.forEach((text, i) => {
      if (!text) return
      placed.push({
        text, fontSize, angle: 0, color: marks.color, opacity: 1, x: xs[i], y: baseline(fontSize),
      })
    })
  }
  placeRow(marks.header, (fontSize) => EDGE_Y + fontSize * 0.35)
  placeRow(marks.footer, (fontSize) => size.height - EDGE_Y + fontSize * 0.35)
  return placed
}

/** Vẽ watermark và đầu trang/chân trang lên bản PDF đã xuất. */
export async function applyPageMarks(
  bytes: Uint8Array,
  marks: PageMarks,
  { loadFontBytes = defaultLoadFontBytes, date = new Date() } = {},
): Promise<Uint8Array> {
  if (!hasPageMarks(marks)) return bytes
  const doc = await PDFDocument.load(bytes)
  doc.registerFontkit(fontkit)
  // Arimo có đủ dấu tiếng Việt và cùng độ rộng chữ với Arial dùng khi xem trước
  const font = await doc.embedFont(await loadFontBytes('Arimo', 'regular'), { subset: true })
  const pages = doc.getPages()

  pages.forEach((page, i) => {
    const view = getPageView(page)
    const size = viewSizePt(view)
    const items = layoutPageMarks(
      marks, i + 1, pages.length, size,
      (text, fontSize) => font.widthOfTextAtSize(text, fontSize), date,
    )
    for (const item of items) {
      const { r, g, b } = hexToRgb01(item.color)
      page.drawText(item.text, {
        ...viewToPdf(view, item.x / size.width, item.y / size.height),
        size: item.fontSize,
        font,
        color: rgb(r, g, b),
        opacity: item.opacity,
        rotate: degrees(view.rotation + item.angle),
      })
    }
  })
  return new Uint8Array(await doc.save())
}
