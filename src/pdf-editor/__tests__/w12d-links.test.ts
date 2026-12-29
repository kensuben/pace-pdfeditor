import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import type { Annotation, LinkTarget } from '../../types'

vi.mock('pdfjs-dist', () => ({}))
import { buildEditedPdf } from '../exportPdf'
import { parseLinkUrl, readPageLinks } from '../links'
import { remapAnnotationsOnDelete, remapAnnotationsOnInsert, remapAnnotationsOnMove } from '../pageOps'

const BOX = { x: 0.1, y: 0.2, width: 0.3, height: 0.05 }
const url = (value: string): LinkTarget => ({ kind: 'url', url: value })
const link = (target: LinkTarget, extra: Partial<Annotation> = {}): Annotation => ({
  id: 'l1', page: 1, type: 'link', color: '#000000', opacity: 1, ...BOX, link: target, ...extra,
})

describe('W-12d: kiểm tra địa chỉ', () => {
  it.each([
    ['example.com/khoa-hoc', 'https://example.com/khoa-hoc'],
    ['  http://example.com  ', 'http://example.com/'],
    ['example.com:8080/a', 'https://example.com:8080/a'],
    ['hoc.vien@example.com', 'mailto:hoc.vien@example.com'],
    ['mailto:hoc.vien@example.com?subject=Test', 'mailto:hoc.vien@example.com?subject=Test'],
    ['tel:+84 000 000 000', 'tel:+84000000000'],
  ])('nhận %s', (input, expected) => expect(parseLinkUrl(input)).toBe(expected))

  it.each(['', 'abc', 'xin chào', 'javascript:alert(1)', 'JavaScript:alert(1)', 'file:///etc/hosts', 'data:text/html,x', 'mailto:', 'https://'])(
    'từ chối "%s"',
    (input) => expect(parseLinkUrl(input)).toBeNull(),
  )
})

/** Trang 1 có: liên kết web, ghi chú (không phải liên kết), liên kết tới trang 2, liên kết JavaScript. */
async function makePdf(rotation = 0) {
  const doc = await PDFDocument.create()
  const [p1, p2] = [doc.addPage([600, 800]), doc.addPage([600, 800]), doc.addPage([600, 800])]
  p1.setCropBox(50, 40, 500, 700)
  p1.setRotation(degrees(rotation))
  const add = (dict: Record<string, unknown>) =>
    p1.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Rect: [100, 100, 200, 120], ...dict } as never)))
  add({ Subtype: 'Link', A: { S: 'URI', URI: PDFString.of('https://example.com/cu') } })
  add({ Subtype: 'Text' })
  add({ Subtype: 'Link', Dest: [p2.ref, 'Fit'], QuadPoints: [1, 2, 3, 4, 5, 6, 7, 8] })
  add({ Subtype: 'Link', A: { S: 'JavaScript', JS: PDFString.of('x') } })
  return new Uint8Array(await doc.save())
}
const read = async (bytes: Uint8Array) => readPageLinks(await PDFDocument.load(bytes))
const annotCount = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPage(0).node.Annots()!.size()

describe('W-12d: liên kết trong file', () => {
  it('đọc đúng đích của liên kết có sẵn, bỏ qua ghi chú', async () => {
    expect((await read(await makePdf())).map((l) => [l.index, l.target])).toEqual([
      [0, url('https://example.com/cu')],
      [2, { kind: 'page', page: 2 }],
      [3, { kind: 'other' }],
    ])
  })

  it.each([0, 90, 180, 270])('trang xoay %i°: liên kết mới nằm đúng chỗ đã vẽ', async (rotation) => {
    const out = await buildEditedPdf(await makePdf(rotation), [
      link(url('https://example.com/a(1)')),
      link({ kind: 'page', page: 3 }, { id: 'l2' }),
    ])
    const added = (await read(out)).slice(-2)
    expect(added.map((l) => l.target)).toEqual([url('https://example.com/a%281%29'), { kind: 'page', page: 3 }])
    for (const l of added) {
      for (const key of ['x', 'y', 'width', 'height'] as const) expect(l[key]).toBeCloseTo(BOX[key], 5)
    }
  })

  it('sửa và xoá đúng liên kết có sẵn, giữ nguyên các mục khác', async () => {
    const out = await buildEditedPdf(await makePdf(), [
      link(url('https://example.com/cu'), { sourceLink: { index: 0 }, deleted: true }),
      link(url('https://example.com/moi'), { id: 'l2', sourceLink: { index: 2 } }),
    ])
    expect(await annotCount(out)).toBe(3)
    expect((await read(out)).map((l) => l.target)).toEqual([url('https://example.com/moi'), { kind: 'other' }])
    const annots = (await PDFDocument.load(out)).getPage(0).node.Annots() as PDFArray
    const edited = annots.lookup(1, PDFDict)
    expect(edited.has(PDFName.of('Dest'))).toBe(false)
    expect(edited.has(PDFName.of('QuadPoints'))).toBe(false)
  })

  it('chỉ di chuyển liên kết loại khác thì giữ nguyên hành động gốc', async () => {
    const out = await buildEditedPdf(await makePdf(), [link({ kind: 'other' }, { sourceLink: { index: 3 } })])
    const annot = (await PDFDocument.load(out)).getPage(0).node.Annots()!.lookup(3, PDFDict)
    expect(annot.lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('S'))).toBe(PDFName.of('JavaScript'))
    expect((await read(out))[2].x).toBeCloseTo(BOX.x, 5)
  })

  it('không ghi địa chỉ nguy hiểm vào file', async () => {
    const out = await buildEditedPdf(await makePdf(), [link(url('javascript:alert(1)'))])
    expect(await annotCount(out)).toBe(4)
  })
})

describe('W-12d: đổi thứ tự trang', () => {
  const toPage = (page: number, extra = {}) => link({ kind: 'page', page }, extra)

  it('chèn và đổi chỗ trang: đích chạy theo trang', () => {
    expect(remapAnnotationsOnInsert([toPage(3)], 1, 2)[0]).toMatchObject({ page: 1, link: { page: 5 } })
    expect(remapAnnotationsOnMove([toPage(2)], 1, 2)[0]).toMatchObject({ page: 2, link: { page: 1 } })
  })

  it('xoá trang đích: bỏ liên kết mới, đánh dấu xoá liên kết có sẵn', () => {
    const next = remapAnnotationsOnDelete(
      [toPage(2), toPage(2, { id: 'src', sourceLink: { index: 0 } }), toPage(3, { id: 'c' })], 2,
    )
    expect(next).toHaveLength(2)
    expect(next[0]).toMatchObject({ id: 'src', deleted: true })
    expect(next[1]).toMatchObject({ id: 'c', link: { page: 2 } })
  })
})
