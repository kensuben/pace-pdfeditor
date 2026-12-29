import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString,
  type PDFObject, type PDFPage,
} from 'pdf-lib'
import type { Annotation, LinkTarget } from '../types'
import { getPageView, pdfToView, viewToPdf, type PageView } from './pageGeometry'

/** Liên kết có sẵn trong PDF; `index` là vị trí trong mảng Annots của trang. */
export interface PageLink {
  index: number
  page: number
  x: number
  y: number
  width: number
  height: number
  target: LinkTarget
}

type Box = { x: number; y: number; width: number; height: number }

const SAFE_PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:']

/** Chuẩn hoá địa chỉ người dùng gõ; trả về null nếu không hợp lệ hoặc là loại không an toàn (javascript:, file:…). */
export function parseLinkUrl(input: string): string | null {
  const text = input.trim()
  if (!text || (/\s/.test(text) && !/^tel:/i.test(text))) return null
  const hasScheme = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(text)
  const candidate = hasScheme
    ? text.replace(/^tel:.*/i, (s) => s.replace(/\s/g, ''))
    : /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text)
      ? `mailto:${text}`
      : `https://${text}`
  try {
    const url = new URL(candidate)
    if (!SAFE_PROTOCOLS.includes(url.protocol)) return null
    if (url.protocol.startsWith('http')) {
      if (!hasScheme && !url.hostname.includes('.')) return null
    } else if (!url.pathname) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}

function boxFromRect(view: PageView, rect: PDFArray): Box | null {
  const n = rect.asArray().map((_, i) => rect.lookup(i))
  if (n.length !== 4 || !n.every((v) => v instanceof PDFNumber)) return null
  const [x0, y0, x1, y1] = n.map((v) => v.asNumber())
  const a = pdfToView(view, x0, y0)
  const b = pdfToView(view, x1, y1)
  return {
    x: Math.min(a.u, b.u),
    y: Math.min(a.v, b.v),
    width: Math.abs(a.u - b.u),
    height: Math.abs(a.v - b.v),
  }
}

function rectFromBox(view: PageView, box: Box): number[] {
  const a = viewToPdf(view, box.x, box.y)
  const b = viewToPdf(view, box.x + box.width, box.y + box.height)
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)]
}

function readTarget(pages: PDFPage[], dict: PDFDict): LinkTarget {
  const action = dict.lookup(PDFName.of('A'))
  let dest: PDFObject | undefined = dict.lookup(PDFName.of('Dest'))
  if (action instanceof PDFDict) {
    const type = action.lookup(PDFName.of('S'))
    if (type === PDFName.of('URI')) {
      const uri = action.lookup(PDFName.of('URI'))
      const url =
        uri instanceof PDFString || uri instanceof PDFHexString ? parseLinkUrl(uri.decodeText()) : null
      return url ? { kind: 'url', url } : { kind: 'other' }
    }
    dest = type === PDFName.of('GoTo') ? action.lookup(PDFName.of('D')) : undefined
  }
  if (dest instanceof PDFArray && dest.size() > 0) {
    const ref = dest.get(0)
    const index = ref instanceof PDFRef ? pages.findIndex((p) => p.ref === ref) : -1
    if (index >= 0) return { kind: 'page', page: index + 1 }
  }
  return { kind: 'other' }
}

const isLink = (annot: PDFObject | undefined): annot is PDFDict =>
  annot instanceof PDFDict && annot.lookup(PDFName.of('Subtype')) === PDFName.of('Link')

export function readPageLinks(doc: PDFDocument): PageLink[] {
  const pages = doc.getPages()
  return pages.flatMap((page, pageIndex) => {
    const annots = page.node.Annots()
    if (!annots) return []
    const view = getPageView(page)
    return annots.asArray().flatMap((_, index) => {
      const annot = annots.lookup(index)
      if (!isLink(annot)) return []
      const rect = annot.lookup(PDFName.of('Rect'))
      const box = rect instanceof PDFArray ? boxFromRect(view, rect) : null
      return box ? [{ index, page: pageIndex + 1, ...box, target: readTarget(pages, annot) }] : []
    })
  })
}

function actionFor(doc: PDFDocument, target: LinkTarget): PDFDict | null {
  if (target.kind === 'url') {
    const url = parseLinkUrl(target.url)
    if (!url) return null
    // Ngoặc và dấu \ có nghĩa đặc biệt trong chuỗi PDF nên phải mã hoá
    const safe = url.replace(/[()\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    return doc.context.obj({ S: 'URI', URI: PDFString.of(safe) }) as PDFDict
  }
  if (target.kind === 'page') {
    const page = doc.getPages()[target.page - 1]
    if (!page) return null
    const view = getPageView(page)
    const D = view.rotation === 0 ? [page.ref, 'XYZ', null, view.box[3], null] : [page.ref, 'Fit']
    return doc.context.obj({ S: 'GoTo', D }) as PDFDict
  }
  return null
}

/** Ghi các liên kết đã thêm, sửa, xoá vào tài liệu. */
export function applyLinkEdits(doc: PDFDocument, annotations: Annotation[]): void {
  const removals = new Map<PDFArray, number[]>()
  for (const a of annotations) {
    if (a.type !== 'link' || !a.link) continue
    const page = doc.getPages()[a.page - 1]
    if (!page) continue
    const action = actionFor(doc, a.link)
    const Rect = rectFromBox(getPageView(page), a)

    if (!a.sourceLink) {
      if (action && !a.deleted) {
        const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect, Border: [0, 0, 0], F: 4, A: action })
        page.node.addAnnot(doc.context.register(link))
      }
      continue
    }

    const annots = page.node.Annots()
    const existing = annots?.lookup(a.sourceLink.index)
    if (!annots || !isLink(existing)) continue
    if (a.deleted) {
      removals.set(annots, [...(removals.get(annots) ?? []), a.sourceLink.index])
      continue
    }
    existing.set(PDFName.of('Rect'), doc.context.obj(Rect))
    existing.delete(PDFName.of('QuadPoints'))
    if (action) {
      existing.set(PDFName.of('A'), action)
      existing.delete(PDFName.of('Dest'))
    }
  }
  // Xoá sau cùng, từ cuối lên, để các chỉ số còn lại không bị lệch
  for (const [annots, indexes] of removals) {
    for (const index of indexes.sort((a, b) => b - a)) annots.remove(index)
  }
}

/** Cập nhật trang đích khi thứ tự trang đổi; `map` trả về null nếu trang đích đã bị xoá. */
export function remapLinkTargets(
  annotations: Annotation[],
  map: (page: number) => number | null,
): Annotation[] {
  return annotations.flatMap((a) => {
    if (a.link?.kind !== 'page') return [a]
    const page = map(a.link.page)
    if (page === a.link.page) return [a]
    if (page !== null) return [{ ...a, link: { kind: 'page' as const, page } }]
    return a.sourceLink ? [{ ...a, deleted: true }] : []
  })
}
