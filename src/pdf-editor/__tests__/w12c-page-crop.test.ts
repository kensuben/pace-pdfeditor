import { PDFDocument, degrees } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import type { Annotation } from '../../types'
import { cropPages, MIN_KEPT, NO_CROP, remapAnnotationsOnCrop, setInset } from '../pageCrop'
import { getPageView, viewSizePt, viewToPdf } from '../pageGeometry'

const INSETS = { left: 0.1, top: 0.2, right: 0.3, bottom: 0.05 }

async function makePdf(rotation = 0) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([700, 900])
    page.setCropBox(50, 40, 600, 800)
    page.setRotation(degrees(rotation))
  }
  return new Uint8Array(await doc.save())
}
const viewOf = async (bytes: Uint8Array, page = 1) =>
  getPageView((await PDFDocument.load(bytes)).getPage(page - 1))

describe('W-12c: khung cắt', () => {
  it('luôn giữ lại phần tối thiểu và không nhận số âm', () => {
    const half = setInset(NO_CROP, 'left', 0.5)
    expect(setInset(half, 'right', 0.9).right).toBeCloseTo(0.5 - MIN_KEPT)
    expect(setInset(half, 'top', -1).top).toBe(0)
  })

  it.each([0, 90, 180, 270])('trang xoay %i°: cắt đúng cạnh đang nhìn thấy, chỉ ở trang được chọn', async (rotation) => {
    const bytes = await makePdf(rotation)
    const before = await viewOf(bytes)
    const cropped = (await cropPages(bytes, [1], INSETS)).bytes
    const after = await viewOf(cropped)

    const old = viewSizePt(before)
    const size = viewSizePt(after)
    expect(size.width).toBeCloseTo(old.width * 0.6)
    expect(size.height).toBeCloseTo(old.height * 0.75)
    const corner = viewToPdf(after, 0, 0)
    const expected = viewToPdf(before, INSETS.left, INSETS.top)
    expect(corner.x).toBeCloseTo(expected.x)
    expect(corner.y).toBeCloseTo(expected.y)
    expect(await viewOf(cropped, 2)).toEqual(before)
  })

  it('hiện lại toàn trang trả về khổ giấy gốc', async () => {
    const cropped = (await cropPages(await makePdf(), [1, 2], INSETS)).bytes
    const restored = (await cropPages(cropped, [1, 2], null)).bytes
    expect((await viewOf(restored, 2)).box).toEqual([0, 0, 700, 900])
  })
})

describe('W-12c: đối tượng trên trang', () => {
  const box = { x: 0.4, y: 0.5, width: 0.2, height: 0.1 }
  const base = { type: 'text', color: '#000', opacity: 1, ...box } as const
  const list: Annotation[] = [
    { ...base, id: 'edit', page: 1, replaceOriginal: true, originalRect: box, originalLineRects: [box],
      maxWidth: 0.3, maskPadX: 0.01, maskPadTop: 0.02, maskPadBottom: 0.03, fontSize: 12 },
    { ...base, id: 'draw', page: 1, type: 'draw', points: [{ x: 0.4, y: 0.5 }] },
    { ...base, id: 'img', page: 1, type: 'image',
      sourceImage: { resourceName: 'X0', occurrence: 0, originalRect: box } },
    { ...base, id: 'other', page: 2 },
  ]

  it.each([0, 90, 180, 270])('trang xoay %i°: giữ nguyên vị trí và kích thước thật; trang khác không đổi', async (rotation) => {
    const bytes = await makePdf(rotation)
    const before = await viewOf(bytes)
    const { bytes: cropped, transforms } = await cropPages(bytes, [1], INSETS)
    const after = await viewOf(cropped)
    const next = remapAnnotationsOnCrop(list, transforms)

    const expectSameSpot = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const p = viewToPdf(before, a.x, a.y)
      const q = viewToPdf(after, b.x, b.y)
      expect(q.x).toBeCloseTo(p.x)
      expect(q.y).toBeCloseTo(p.y)
    }
    for (const b of [next[0], next[0].originalRect!, next[0].originalLineRects![0], next[2].sourceImage!.originalRect]) {
      expectSameSpot(box, b)
      expect(b.width * viewSizePt(after).width).toBeCloseTo(box.width * viewSizePt(before).width)
      expect(b.height * viewSizePt(after).height).toBeCloseTo(box.height * viewSizePt(before).height)
    }
    expectSameSpot(list[1].points![0], next[1].points![0])
    expect(next[0].maxWidth! * viewSizePt(after).width).toBeCloseTo(0.3 * viewSizePt(before).width)
    expect(next[0].fontSize).toBe(12)
    expect(next[3]).toBe(list[3])
  })

  it('cắt rồi hiện lại thì đối tượng về đúng chỗ cũ', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([700, 900])
    const first = await cropPages(new Uint8Array(await doc.save()), [1], INSETS)
    const second = await cropPages(first.bytes, [1], null)
    const [edit] = remapAnnotationsOnCrop(remapAnnotationsOnCrop([list[0]], first.transforms), second.transforms)
    expect(edit.x).toBeCloseTo(box.x)
    expect(edit.originalRect!.height).toBeCloseTo(box.height)
    expect(edit.maskPadBottom).toBeCloseTo(0.03)
  })
})
