import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PDFDocument, degrees } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({}))
import {
  applyPageMarks,
  EMPTY_PAGE_MARKS,
  fillTokens,
  hasPageMarks,
  layoutPageMarks,
  type PageMarks,
} from '../pageMarks'

const DATE = new Date(2026, 11, 9)
const SIZE = { width: 600, height: 800 }
const measure = (text: string, fontSize: number) => text.length * fontSize * 0.5
const marks = (patch: Partial<PageMarks>): PageMarks => ({ ...EMPTY_PAGE_MARKS, ...patch })
const watermark = (text: string, patch = {}) => ({ ...EMPTY_PAGE_MARKS.watermark, text, ...patch })
const layout = (m: PageMarks, page = 1) => layoutPageMarks(m, page, 5, SIZE, measure, DATE)

describe('W-12b: bố trí watermark, đầu trang, chân trang', () => {
  it('điền số trang, tổng số trang và ngày; giữ nguyên từ khoá lạ', () => {
    expect(fillTokens('Trang {trang}/{tong} - {ngay} {khac}', 2, 5, DATE)).toBe('Trang 2/5 - 09/12/2026 {khac}')
  })

  it('ô chỉ có khoảng trắng coi như trống', () => {
    expect(hasPageMarks(marks({ header: [' ', '', ''], watermark: watermark('  ') }))).toBe(false)
    expect(layout(EMPTY_PAGE_MARKS)).toEqual([])
  })

  it.each([
    ['chéo', true, 'LƯU HÀNH NỘI BỘ'],
    ['ngang', false, 'LƯU HÀNH NỘI BỘ'],
    ['chéo, chữ rất dài', true, 'x'.repeat(200)],
    ['chéo, chữ rất ngắn', true, 'M'],
  ])('watermark %s nằm trọn và ở giữa trang', (_, diagonal, text) => {
    const [w] = layout(marks({ watermark: watermark(text, { diagonal }) }))
    const rad = (w.angle * Math.PI) / 180
    const length = measure(w.text, w.fontSize)
    const end = { x: w.x + Math.cos(rad) * length, y: w.y - Math.sin(rad) * length }
    for (const v of [w.x, end.x]) expect(v).toBeGreaterThan(0)
    for (const v of [w.x, end.x]) expect(v).toBeLessThan(SIZE.width)
    for (const v of [w.y, end.y]) expect(v).toBeGreaterThan(0)
    for (const v of [w.y, end.y]) expect(v).toBeLessThan(SIZE.height)
    expect(Math.abs((w.x + end.x) / 2 - SIZE.width / 2)).toBeLessThan(w.fontSize)
  })

  it('chữ dài tự thu nhỏ để ba ô không đè lên nhau', () => {
    const long = 'x'.repeat(80)
    const [l, c, r] = layout(marks({ header: [long, long, long] }))
    const width = measure(long, l.fontSize)
    expect(l.fontSize).toBeLessThan(10)
    expect(l.x + width).toBeLessThan(c.x)
    expect(c.x + width).toBeLessThan(r.x)
    expect(r.x + width).toBeLessThanOrEqual(SIZE.width)
  })

  it('bỏ qua trang đầu chỉ áp dụng cho đầu trang, chân trang', () => {
    const m = marks({ watermark: watermark('MẬT'), footer: ['', '{trang}', ''], skipFirstPage: true })
    expect(layout(m, 1).map((i) => i.text)).toEqual(['MẬT'])
    expect(layout(m, 2).map((i) => i.text)).toEqual(['MẬT', '2'])
  })
})

describe('W-12b: ghi vào file PDF', () => {
  const options = {
    date: DATE,
    loadFontBytes: async (family: string, variant: string) => {
      const name = `${family}-${variant === 'regular' ? 'Regular' : variant}.ttf`
      return new Uint8Array(readFileSync(resolve('src/pdf-editor/fonts', name))).buffer
    },
  }

  it('không có gì để in thì trả lại nguyên bản', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(await applyPageMarks(bytes, EMPTY_PAGE_MARKS, options)).toBe(bytes)
  })

  it.each([0, 90, 180, 270])('trang xoay %i° có CropBox lệch: chân trang vẫn đứng thẳng ở đáy', async (rotation) => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([700, 900])
    page.setCropBox(50, 40, 600, 800)
    page.setRotation(degrees(rotation))
    const out = await applyPageMarks(
      new Uint8Array(await doc.save()),
      marks({ footer: ['Phòng Đào tạo', '', 'Trang {trang}/{tong}'] }),
      options,
    )

    const pdf = await pdfjs.getDocument({ data: out }).promise
    const rendered = await pdf.getPage(1)
    const viewport = rendered.getViewport({ scale: 1 })
    const items = (await rendered.getTextContent()).items.filter((i) => 'str' in i && i.str.trim())
    expect(items.map((i) => ('str' in i ? i.str : ''))).toEqual(['Phòng Đào tạo', 'Trang 1/1'])
    for (const [i, item] of items.entries()) {
      if (!('str' in item)) continue
      const t = pdfjs.Util.transform(viewport.transform, item.transform)
      expect(Math.atan2(t[1], t[0])).toBeCloseTo(0, 3)
      expect(t[5]).toBeCloseTo(viewport.height - 28 + 3.5, 1)
      if (i === 0) expect(t[4]).toBeCloseTo(36, 1)
      else expect(t[4] + item.width).toBeCloseTo(viewport.width - 36, 0)
    }
  })
})
