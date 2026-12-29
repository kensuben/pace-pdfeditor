import {
  decodePDFRawStream,
  PDFArray,
  PDFBool,
  PDFDict,
  type PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib'
import type { ContentOp, Operand } from './types'
import { tokenizeContent, serializeContent } from './contentTokenizer'
import { readPageContent, writePageContent } from './pageContent'

const MAX_FORM_DEPTH = 5
/** Trang có quá nhiều ảnh inline thường là ảnh bị cắt vụn: chọn từng mảnh không có ích và làm chậm trang. */
const MAX_INLINE_IMAGES = 200
const NAME_PREFIX = 'PaceN'

const INLINE_KEYS: Record<string, string> = {
  BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms',
  F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width',
}
const INLINE_COLOR_SPACES: Record<string, string> = {
  G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed',
}
const INLINE_FILTERS: Record<string, string> = {
  AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode',
  RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode',
}
const DEVICE_COLOR_SPACES = new Set(['DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'Pattern', 'Indexed'])

/** Lệnh dùng tên tài nguyên → nhóm tài nguyên tương ứng. */
const RESOURCE_CATEGORY: Record<string, string> = {
  Do: 'XObject', gs: 'ExtGState', Tf: 'Font', CS: 'ColorSpace', cs: 'ColorSpace', sh: 'Shading',
}

const bare = (name: string) => (name.startsWith('/') ? name.slice(1) : name)

function getDict(owner: PDFDict | null | undefined, key: string): PDFDict | null {
  const value = owner?.lookup(PDFName.of(key))
  return value instanceof PDFDict ? value : null
}

function getXObject(resources: PDFDict | null, name: string): PDFRawStream | null {
  const value = getDict(resources, 'XObject')?.lookup(PDFName.of(name))
  return value instanceof PDFRawStream ? value : null
}

const subtypeOf = (stream: PDFRawStream) => stream.dict.lookup(PDFName.of('Subtype'))?.toString()

function readForm(form: PDFRawStream): ContentOp[] | null {
  try {
    return tokenizeContent(decodePDFRawStream(form).decode())
  } catch {
    return null
  }
}

/** Trạng thái đồ hoạ không làm đổi kết quả khi vẽ thẳng thay vì vẽ qua nhóm trong suốt. */
function isNeutralState(gs: PDFDict | null, allowAlpha: boolean): boolean {
  if (!gs) return false
  const alphaOk = ['ca', 'CA'].every((key) => {
    const v = gs.lookup(PDFName.of(key))
    return !v || allowAlpha || (v instanceof PDFNumber && v.asNumber() === 1)
  })
  const blend = gs.lookup(PDFName.of('BM'))?.toString()
  const mask = gs.lookup(PDFName.of('SMask'))?.toString()
  return (
    alphaOk &&
    (!blend || blend === '/Normal' || blend === '/Compatible') &&
    (!mask || mask === '/None')
  )
}

class Promoter {
  changed = false
  private pageResources: PDFDict | null
  private readonly ownedCategories = new Set<string>()
  private ownsResources = false
  private counter = 0
  private readonly named = new Map<string, string>()

  private readonly doc: PDFDocument
  private readonly pageIndex: number

  constructor(doc: PDFDocument, pageIndex: number) {
    this.doc = doc
    this.pageIndex = pageIndex
    const res = doc.getPage(pageIndex).node.Resources()
    this.pageResources = res instanceof PDFDict ? res : null
  }

  run() {
    const ops = tokenizeContent(readPageContent(this.doc, this.pageIndex))
    const result = this.expand(ops, this.pageResources, 0)
    if (!this.changed) return
    writePageContent(this.doc, this.pageIndex, serializeContent(result))
  }

  /** Thêm tài nguyên vào trang. Bảng tài nguyên có thể dùng chung giữa các trang nên phải tách bản riêng trước. */
  private addResource(category: string, value: PDFObject): string {
    const key = value instanceof PDFRef ? `${category}|${value.tag}` : ''
    const known = key ? this.named.get(key) : undefined
    if (known) return known

    const context = this.doc.context
    if (!this.ownsResources) {
      this.pageResources = this.pageResources ? this.pageResources.clone(context) : context.obj({})
      this.doc.getPage(this.pageIndex).node.set(PDFName.of('Resources'), this.pageResources)
      this.ownsResources = true
    }
    const resources = this.pageResources!
    let dict = getDict(resources, category)
    if (!dict || !this.ownedCategories.has(category)) {
      dict = dict ? dict.clone(context) : context.obj({})
      resources.set(PDFName.of(category), dict)
      this.ownedCategories.add(category)
    }
    let name: string
    do {
      name = `${NAME_PREFIX}${this.counter++}`
    } while (dict.has(PDFName.of(name)))
    dict.set(PDFName.of(name), value)
    if (key) this.named.set(key, name)
    return name
  }

  private expand(ops: ContentOp[], resources: PDFDict | null, depth: number): ContentOp[] {
    const promoteInline = ops.filter((o) => o.operator === 'BI').length <= MAX_INLINE_IMAGES
    const neutralStack: boolean[] = []
    let neutral = true
    const out: ContentOp[] = []

    for (const op of ops) {
      const name = op.operator
      if (name === 'q') neutralStack.push(neutral)
      else if (name === 'Q') neutral = neutralStack.pop() ?? neutral

      if (name === 'BI') {
        const image = promoteInline ? this.inlineToXObject(op, resources) : null
        if (image) {
          this.changed = true
          out.push({ operator: 'Do', operands: [{ type: 'name', value: this.addResource('XObject', image) }] })
        } else {
          out.push(op)
        }
        continue
      }

      const first = op.operands[0]
      if (name === 'gs' && first?.type === 'name') {
        neutral = neutral && isNeutralState(getDict(getDict(resources, 'ExtGState'), bare(first.value)), false)
      }

      if (name === 'Do' && first?.type === 'name') {
        const form = getXObject(resources, bare(first.value))
        if (form && this.canFlatten(form, resources, neutral, depth)) {
          for (const o of this.flatten(form, resources, depth)) out.push(o)
          this.changed = true
          continue
        }
      }
      out.push(depth > 0 ? this.rename(op, resources) : op)
    }
    return out
  }

  private containsImage(ops: ContentOp[], resources: PDFDict | null, depth: number): boolean {
    return ops.some((op) => {
      if (op.operator === 'BI') return true
      const operand = op.operands[0]
      if (op.operator !== 'Do' || operand?.type !== 'name') return false
      const xobject = getXObject(resources, bare(operand.value))
      if (!xobject) return false
      if (subtypeOf(xobject) === '/Image') return true
      if (subtypeOf(xobject) !== '/Form' || depth >= MAX_FORM_DEPTH) return false
      const inner = readForm(xobject)
      return inner !== null && this.containsImage(inner, getDict(xobject.dict, 'Resources') ?? resources, depth + 1)
    })
  }

  /** Chỉ trải khối ra trang khi chắc chắn hình hiển thị không đổi; còn lại để nguyên như trước. */
  private canFlatten(
    form: PDFRawStream,
    parentResources: PDFDict | null,
    neutral: boolean,
    depth: number,
  ): boolean {
    if (subtypeOf(form) !== '/Form' || depth >= MAX_FORM_DEPTH) return false
    if (form.dict.has(PDFName.of('OC'))) return false
    if (!this.numbers(form, 'BBox', 4)) return false
    if (form.dict.has(PDFName.of('Matrix')) && !this.numbers(form, 'Matrix', 6)) return false

    const ops = readForm(form)
    if (!ops) return false
    const resources = getDict(form.dict, 'Resources') ?? parentResources
    if (!this.containsImage(ops, resources, depth + 1)) return false

    let balance = 0
    for (const op of ops) {
      if (op.operator === 'q') balance++
      if (op.operator === 'Q' && --balance < 0) return false
      // Hoạ tiết lặp tính toạ độ theo khối chứa nó, trải ra trang sẽ bị lệch
      if (/^scn$/i.test(op.operator) && op.operands.some((o) => o.type === 'name')) return false
    }
    if (balance !== 0) return false

    const group = getDict(form.dict, 'Group')
    if (!group) return true
    const knockout = group.lookup(PDFName.of('K'))
    const states = getDict(resources, 'ExtGState')
    return (
      neutral &&
      !(knockout instanceof PDFBool && knockout.asBoolean()) &&
      ops.every((op) => {
        const operand = op.operands[0]
        return (
          op.operator !== 'gs' ||
          (operand?.type === 'name' && isNeutralState(getDict(states, bare(operand.value)), true))
        )
      })
    )
  }

  private numbers(form: PDFRawStream, key: string, count: number): number[] | null {
    const array = form.dict.lookup(PDFName.of(key))
    if (!(array instanceof PDFArray) || array.size() < count) return null
    const values = Array.from({ length: count }, (_, i) => array.lookup(i))
    return values.every((v) => v instanceof PDFNumber) ? values.map((v) => (v as PDFNumber).asNumber()) : null
  }

  private flatten(form: PDFRawStream, parentResources: PDFDict | null, depth: number): ContentOp[] {
    const num = (values: number[]): Operand[] => values.map((value) => ({ type: 'number', value }))
    const [x0, y0, x1, y1] = this.numbers(form, 'BBox', 4)!
    const matrix = this.numbers(form, 'Matrix', 6) ?? [1, 0, 0, 1, 0, 0]
    const resources = getDict(form.dict, 'Resources') ?? parentResources
    return [
      { operator: 'q', operands: [] },
      { operator: 'cm', operands: num(matrix) },
      { operator: 're', operands: num([x0, y0, x1 - x0, y1 - y0]) },
      { operator: 'W', operands: [] },
      { operator: 'n', operands: [] },
      ...this.expand(readForm(form)!, resources, depth + 1),
      { operator: 'Q', operands: [] },
    ]
  }

  /** Lệnh lấy từ trong khối: đổi tên tài nguyên sang tên mới ở cấp trang để không trùng với tên sẵn có. */
  private rename(op: ContentOp, resources: PDFDict | null): ContentOp {
    const lookupNew = (category: string, name: string): string | null => {
      const value = getDict(resources, category)?.get(PDFName.of(name))
      return value ? this.addResource(category, value) : null
    }

    if (op.operator === 'BDC' || op.operator === 'DP') {
      const [tag, props] = op.operands
      if (props?.type === 'name') {
        const next = lookupNew('Properties', bare(props.value))
        return next ? { ...op, operands: [tag, { type: 'name', value: next }] } : op
      }
      // MCID đánh số riêng trong từng khối, giữ lại sẽ trùng với số của trang
      if (props?.type === 'dict' && Object.keys(props.value).some((k) => bare(k) === 'MCID')) {
        return { operator: op.operator === 'BDC' ? 'BMC' : 'MP', operands: [tag] }
      }
      return op
    }

    const category = RESOURCE_CATEGORY[op.operator]
    const operand = op.operands[0]
    if (!category || operand?.type !== 'name') return op
    if (category === 'ColorSpace' && DEVICE_COLOR_SPACES.has(bare(operand.value))) return op
    const next = lookupNew(category, bare(operand.value))
    return next ? { ...op, operands: [{ type: 'name', value: next }, ...op.operands.slice(1)] } : op
  }

  private inlineToXObject(op: ContentOp, resources: PDFDict | null): PDFRef | null {
    const operand = op.operands[0]
    if (operand?.type !== 'inline-image') return null
    const { bytes } = operand
    const space = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32

    let idAt = -1
    for (let i = 3; i < bytes.length - 2; i++) {
      if (bytes[i] === 0x49 && bytes[i + 1] === 0x44 && space(bytes[i - 1]) && space(bytes[i + 2])) {
        idAt = i
        break
      }
    }
    if (idAt < 0) return null

    try {
      const header = new Uint8Array([...bytes.subarray(2, idAt), 0x20, 0x6e])
      const pairs = tokenizeContent(header)[0].operands
      const context = this.doc.context
      const dict = context.obj({}) as PDFDict
      dict.set(PDFName.of('Type'), PDFName.of('XObject'))
      dict.set(PDFName.of('Subtype'), PDFName.of('Image'))
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const keyOperand = pairs[i]
        if (keyOperand.type !== 'name') return null
        const short = bare(keyOperand.value)
        const key = INLINE_KEYS[short] ?? short
        if (key === 'Length' || key === 'L') continue
        const value = pairs[i + 1]
        const aliases =
          key === 'ColorSpace' ? INLINE_COLOR_SPACES : key === 'Filter' ? INLINE_FILTERS : {}
        if (key === 'ColorSpace' && value.type === 'name') {
          const csName = aliases[bare(value.value)] ?? bare(value.value)
          const named = getDict(resources, 'ColorSpace')?.get(PDFName.of(csName))
          if (!named && !DEVICE_COLOR_SPACES.has(csName)) return null
          dict.set(PDFName.of(key), named ?? PDFName.of(csName))
        } else {
          dict.set(PDFName.of(key), this.toPdfObject(value, aliases))
        }
      }
      if (!dict.has(PDFName.of('Width')) || !dict.has(PDFName.of('Height'))) return null

      let end = bytes.length - 2
      if (end > idAt + 3 && space(bytes[end - 1])) end--
      return context.register(PDFRawStream.of(dict, bytes.slice(idAt + 3, end)))
    } catch {
      return null
    }
  }

  private toPdfObject(operand: Operand, aliases: Record<string, string>): PDFObject {
    const context = this.doc.context
    switch (operand.type) {
      case 'number':
        return PDFNumber.of(operand.value)
      case 'name':
        return PDFName.of(aliases[bare(operand.value)] ?? bare(operand.value))
      case 'boolean':
        return operand.value ? PDFBool.True : PDFBool.False
      case 'string':
        return PDFHexString.of(
          Array.from(operand.bytes, (b) => b.toString(16).padStart(2, '0')).join(''),
        )
      case 'array': {
        const array = PDFArray.withContext(context)
        operand.value.forEach((item) => array.push(this.toPdfObject(item, aliases)))
        return array
      }
      case 'dict': {
        const dict = context.obj({}) as PDFDict
        for (const [key, item] of Object.entries(operand.value)) {
          dict.set(PDFName.of(bare(key)), this.toPdfObject(item, {}))
        }
        return dict
      }
      default:
        return PDFNull
    }
  }
}

/**
 * Đưa ảnh inline và ảnh nằm trong Form XObject ra thành ảnh đặt trực tiếp trên trang, hình hiển thị giữ nguyên.
 * Kết quả (kể cả tên tài nguyên) chỉ phụ thuộc nội dung trang, nên lúc dò ảnh và lúc xuất cho cùng một tên.
 */
export function promoteNestedImages(doc: PDFDocument, pageIndex: number): boolean {
  try {
    const promoter = new Promoter(doc, pageIndex)
    promoter.run()
    return promoter.changed
  } catch {
    return false
  }
}

/** Trang có ảnh mang tên này ngay từ đầu hay không (nếu không thì tên đó do promoteNestedImages đặt). */
export function pageHasXObject(doc: PDFDocument, pageIndex: number, name: string): boolean {
  const res = doc.getPage(pageIndex).node.Resources()
  return getDict(res instanceof PDFDict ? res : null, 'XObject')?.has(PDFName.of(bare(name))) ?? false
}
