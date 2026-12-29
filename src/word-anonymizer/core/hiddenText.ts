import JSZip from 'jszip'
import { OOXML_NAMESPACES } from './constants'
import { isFallbackCopy } from './history'

/** Một chỗ chứa chữ nằm ngoài các đoạn văn thông thường nhưng vẫn đi theo file. */
export interface HiddenTextSlot {
  text: string
  where: string
  duplicate: boolean
  write: (next: string) => void
}

const ALT_TEXT_OWNERS = new Set(['docPr', 'cNvPr'])

function attributeWhere(el: Element, attr: Attr): string | null {
  const name = attr.localName
  if (ALT_TEXT_OWNERS.has(el.localName) && ['descr', 'title', 'name'].includes(name)) {
    return 'mô tả hình'
  }
  if (name === 'alt' || (el.localName === 'imagedata' && name === 'title')) return 'mô tả hình'
  if (el.localName === 'hyperlink' && name === 'tooltip') return 'chú thích liên kết'
  if (['alias', 'tag'].includes(el.localName) && name === 'val') return 'tên ô nhập liệu'
  if (el.localName === 'listItem' && ['displayText', 'value'].includes(name)) {
    return 'danh sách chọn'
  }
  if (el.localName === 'docVar' && name === 'val') return 'biến tài liệu'
  return null
}

function isStringCacheValue(el: Element): boolean {
  if (el.localName !== 'v') return false
  const cache = el.parentElement?.parentElement?.localName
  return cache === 'strCache' || cache === 'strLit'
}

/**
 * Chữ trong biểu đồ/SmartArt (a:t, nhãn dữ liệu), mô tả hình, chú thích liên kết, ô nhập liệu, biến tài liệu.
 * Các node a:t của cùng một đoạn được gộp lại vì Word có thể cắt một email thành nhiều node.
 */
export function collectDrawingTextGroups(doc: Document): Element[][] {
  const groups = new Map<Element, Element[]>()
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const isDrawingText = el.localName === 't' && el.namespaceURI !== OOXML_NAMESPACES.w &&
      el.namespaceURI?.includes('/drawingml/') === true
    if (!isDrawingText && !isStringCacheValue(el)) continue
    let owner: Element = el
    if (isDrawingText) {
      let curr = el.parentElement
      while (curr && curr.localName !== 'p') curr = curr.parentElement
      if (curr) owner = curr
    }
    groups.set(owner, [...(groups.get(owner) || []), el])
  }
  return Array.from(groups.values())
}

export function collectHiddenAttributes(doc: Document): HiddenTextSlot[] {
  const slots: HiddenTextSlot[] = []
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    for (const attr of Array.from(el.attributes)) {
      if (!attr.value) continue
      const where = attributeWhere(el, attr)
      if (!where) continue
      slots.push({
        text: attr.value,
        where,
        duplicate: isFallbackCopy(el),
        write: (next) => {
          attr.value = next
        },
      })
    }
  }
  return slots
}

/** Các node chữ và thuộc tính của một phần dữ liệu tuỳ chỉnh (customXml/itemN.xml). */
export function collectCustomXmlSlots(doc: Document): HiddenTextSlot[] {
  const slots: HiddenTextSlot[] = []
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const owners: (Attr | ChildNode)[] = [
      ...Array.from(el.attributes).filter(
        (a) => a.name !== 'xmlns' && !a.name.startsWith('xmlns:')
      ),
      ...Array.from(el.childNodes).filter((n) => n.nodeType === 3 || n.nodeType === 4),
    ]
    for (const node of owners) {
      const text = node.nodeValue || ''
      if (!text.trim()) continue
      slots.push({
        text,
        where: '',
        duplicate: false,
        write: (next) => {
          node.nodeValue = next
        },
      })
    }
  }
  return slots
}

export function isCustomXmlItem(path: string): boolean {
  return /^customXml\/item\d*\.xml$/i.test(path)
}

/** customXml do phần mềm khác ghi có thể là UTF-16; đọc nhầm bảng mã sẽ bỏ sót toàn bộ nội dung. */
export async function readXmlText(file: JSZip.JSZipObject): Promise<string> {
  const bytes = await file.async('uint8array')
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
      ? 'utf-16be'
      : 'utf-8'
  return new TextDecoder(encoding).decode(bytes)
}
