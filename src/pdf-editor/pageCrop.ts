import { PDFDocument } from 'pdf-lib'
import type { Annotation } from '../types'
import { clamp } from './geometry'
import { getPageView, pdfToView, viewToPdf, type PageView } from './pageGeometry'

/** Phần cắt ở mỗi cạnh, tính theo tỉ lệ khung trang đang nhìn thấy (0–1). */
export interface CropInsets {
  left: number
  top: number
  right: number
  bottom: number
}

export type CropSide = keyof CropInsets

export const NO_CROP: CropInsets = { left: 0, top: 0, right: 0, bottom: 0 }

/** Phần trang tối thiểu phải giữ lại ở mỗi chiều. */
export const MIN_KEPT = 0.1

const OPPOSITE: Record<CropSide, CropSide> = {
  left: 'right', right: 'left', top: 'bottom', bottom: 'top',
}

export const hasCrop = (c: CropInsets) => Object.values(c).some((v) => v > 0)

export function setInset(insets: CropInsets, side: CropSide, value: number): CropInsets {
  return { ...insets, [side]: clamp(value, 0, 1 - MIN_KEPT - insets[OPPOSITE[side]]) }
}

/** Đổi toạ độ chuẩn hoá từ khung trang cũ sang khung trang mới. */
export interface ViewTransform {
  offsetX: number
  offsetY: number
  scaleX: number
  scaleY: number
}

function transformBetween(from: PageView, to: PageView): ViewTransform {
  const at = (u: number, v: number) => {
    const p = viewToPdf(from, u, v)
    return pdfToView(to, p.x, p.y)
  }
  const origin = at(0, 0)
  const corner = at(1, 1)
  return {
    offsetX: origin.u,
    offsetY: origin.v,
    scaleX: corner.u - origin.u,
    scaleY: corner.v - origin.v,
  }
}

/**
 * Đặt khung hiển thị (CropBox) cho các trang; `insets` là null thì hiện lại toàn trang (MediaBox).
 * Nội dung ngoài khung chỉ bị ẩn, không bị xoá khỏi file.
 */
export async function cropPages(
  bytes: Uint8Array,
  pageNumbers: number[],
  insets: CropInsets | null,
): Promise<{ bytes: Uint8Array; transforms: Map<number, ViewTransform> }> {
  const doc = await PDFDocument.load(bytes)
  const transforms = new Map<number, ViewTransform>()
  for (const pageNumber of pageNumbers) {
    const page = doc.getPage(pageNumber - 1)
    const before = getPageView(page)
    if (insets) {
      const a = viewToPdf(before, insets.left, insets.top)
      const b = viewToPdf(before, 1 - insets.right, 1 - insets.bottom)
      page.setCropBox(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y))
    } else {
      const { x, y, width, height } = page.getMediaBox()
      page.setCropBox(x, y, width, height)
    }
    transforms.set(pageNumber, transformBetween(before, getPageView(page)))
  }
  return { bytes: new Uint8Array(await doc.save()), transforms }
}

type Box = { x: number; y: number; width: number; height: number }

/** Giữ các đối tượng đúng chỗ trên nội dung sau khi khung trang đổi. */
export function remapAnnotationsOnCrop(
  annotations: Annotation[],
  transforms: Map<number, ViewTransform>,
): Annotation[] {
  return annotations.map((a) => {
    const t = transforms.get(a.page)
    if (!t) return a
    const point = <P extends { x: number; y: number }>(p: P): P => ({
      ...p,
      x: t.offsetX + p.x * t.scaleX,
      y: t.offsetY + p.y * t.scaleY,
    })
    const box = <B extends Box>(b: B): B => ({
      ...point(b),
      width: b.width * t.scaleX,
      height: b.height * t.scaleY,
    })
    const next = box(a)
    if (a.points) next.points = a.points.map(point)
    if (a.originalRect) next.originalRect = box(a.originalRect)
    if (a.originalLineRects) next.originalLineRects = a.originalLineRects.map(box)
    if (a.sourceImage) {
      next.sourceImage = { ...a.sourceImage, originalRect: box(a.sourceImage.originalRect) }
    }
    if (a.maxWidth !== undefined) next.maxWidth = a.maxWidth * t.scaleX
    if (a.maskPadX !== undefined) next.maskPadX = a.maskPadX * t.scaleX
    if (a.maskPadTop !== undefined) next.maskPadTop = a.maskPadTop * t.scaleY
    if (a.maskPadBottom !== undefined) next.maskPadBottom = a.maskPadBottom * t.scaleY
    return next
  })
}
