import { PDFDict, PDFDocument, PDFName, type PDFRef } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { probePageImages } from '../engine/imageProbe'
import { applyImageEdits } from '../engine/imageTransform'
import { readPageContent } from '../engine/pageContent'
import { promoteNestedImages } from '../engine/promoteImages'
import { extractCleanImagePreview } from '../imagePlacement'

const decode = (doc: PDFDocument, page = 0) => new TextDecoder('latin1').decode(readPageContent(doc, page))
const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0))

interface Setup {
  content: string
  form?: { content: string; dict?: Record<string, unknown>; states?: Record<string, unknown> }
  resources?: Record<string, Record<string, unknown>>
}

async function build({ content, form, resources = {} }: Setup) {
  const doc = await PDFDocument.create()
  const page = doc.addPage([600, 800])
  const { context } = doc
  const image: PDFRef = context.register(
    context.stream(new Uint8Array([255, 0, 0]), {
      Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    })
  )
  const xobjects: Record<string, PDFRef> = { Im0: image }
  if (form) {
    xobjects.Fm0 = context.register(
      context.stream(bytesOf(form.content), {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 100, 100],
        Resources: { XObject: { Im0: image }, ExtGState: (form.states ?? {}) as never },
        ...(form.dict as object),
      })
    )
  }
  page.node.set(PDFName.of('Resources'), context.obj({ XObject: xobjects, ...resources } as never))
  page.node.set(PDFName.of('Contents'), context.register(context.stream(bytesOf(content))))
  return doc
}

const GROUP = { Group: { S: 'Transparency' } }

describe('W-10e: ảnh trong Form XObject', () => {
  it('nhận ảnh đúng vị trí thật theo Matrix của khối, không trùng tên với ảnh của trang', async () => {
    const doc = await build({
      content: 'q 10 0 0 10 0 0 cm /Im0 Do Q q 1 0 0 1 100 200 cm /Fm0 Do Q',
      form: { content: 'q 50 0 0 40 5 5 cm /Im0 Do Q', dict: { Matrix: [2, 0, 0, 2, 0, 0] } },
    })
    expect(probePageImages(doc, 0).skipped.formXObject).toBe(1)
    expect(promoteNestedImages(doc, 0)).toBe(true)
    const { images, skipped } = probePageImages(doc, 0)
    expect(skipped.formXObject).toBe(0)
    expect(images.map((i) => i.bbox)).toEqual([
      { x: 0, y: 0, width: 10, height: 10 },
      { x: 110, y: 210, width: 100, height: 80 },
    ])
    expect(images[0].resourceName).toBe('Im0')
    expect(images[1].resourceName).not.toBe('Im0')
  })

  it('đặt tên giống nhau mỗi lần chạy trên cùng file', async () => {
    const make = () => build({ content: '/Fm0 Do /Fm0 Do', form: { content: 'q 50 0 0 50 0 0 cm /Im0 Do Q' } })
    const names = []
    for (const doc of [await make(), await make()]) {
      promoteNestedImages(doc, 0)
      names.push(probePageImages(doc, 0).images.map((i) => `${i.resourceName}#${i.occurrence}`))
    }
    expect(names[0]).toHaveLength(2)
    expect(names[0]).toEqual(names[1])
  })

  it('không đụng tới trang khác dùng chung bảng tài nguyên và khối', async () => {
    const doc = await build({ content: '/Fm0 Do', form: { content: 'q 50 0 0 50 0 0 cm /Im0 Do Q' } })
    const second = doc.addPage([600, 800])
    const first = doc.getPage(0).node
    second.node.set(PDFName.of('Resources'), first.get(PDFName.of('Resources'))!)
    second.node.set(PDFName.of('Contents'), first.get(PDFName.of('Contents'))!)
    promoteNestedImages(doc, 0)
    expect(decode(doc, 1).trim()).toBe('/Fm0 Do')
    const shared = second.node.Resources()!.lookup(PDFName.of('XObject')) as PDFDict
    expect(shared.keys().map(String).sort()).toEqual(['/Fm0', '/Im0'])
  })

  it.each([
    ['khối thuộc lớp ẩn/hiện', { content: '/Fm0 Do', form: { content: '/Im0 Do', dict: { OC: { Type: 'OCG' } } } }],
    ['khối có q/Q lệch', { content: '/Fm0 Do', form: { content: 'q q /Im0 Do Q' } }],
    ['khối dùng hoạ tiết lặp', { content: '/Fm0 Do', form: { content: '/Pattern cs /P0 scn /Im0 Do' } }],
    ['khối không có ảnh', { content: '/Fm0 Do', form: { content: '0 0 10 10 re f' } }],
    [
      'nhóm trong suốt đang vẽ mờ',
      {
        content: '/GS0 gs /Fm0 Do',
        form: { content: '/Im0 Do', dict: GROUP },
        resources: { ExtGState: { GS0: { ca: 0.5 } } },
      },
    ],
    [
      'nhóm trong suốt có hoà màu bên trong',
      { content: '/Fm0 Do', form: { content: '/G1 gs /Im0 Do', dict: GROUP, states: { G1: { BM: 'Multiply' } } } },
    ],
  ] as [string, Setup][])('giữ nguyên trang khi %s', async (_, setup) => {
    const doc = await build(setup)
    expect(promoteNestedImages(doc, 0)).toBe(false)
    expect(decode(doc).trim()).toBe(setup.content)
  })

  it('nhóm trong suốt bình thường vẫn được trải, MCID của khối không lẫn vào trang', async () => {
    const doc = await build({
      content: '/Fm0 Do',
      form: { content: '/Figure <</MCID 0>> BDC /Im0 Do EMC', dict: GROUP },
    })
    expect(promoteNestedImages(doc, 0)).toBe(true)
    expect(decode(doc)).toContain('/Figure BMC')
    expect(decode(doc)).not.toContain('MCID')
  })
})

describe('W-10e: ảnh inline', () => {
  const INLINE = 'q 60 0 0 60 100 100 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF0000> EI Q'

  it('chuyển thành ảnh XObject với khoá viết đầy đủ và dữ liệu nguyên vẹn', async () => {
    const doc = await build({ content: INLINE })
    expect(promoteNestedImages(doc, 0)).toBe(true)
    const [image] = probePageImages(doc, 0).images
    expect(image.bbox).toEqual({ x: 100, y: 100, width: 60, height: 60 })
    const xobjects = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject')) as PDFDict
    const stream = xobjects.lookup(PDFName.of(image.resourceName))!.toString()
    expect(stream).toContain('/ColorSpace /DeviceRGB')
    expect(stream).toContain('/BitsPerComponent 8')
    expect(stream).toContain('/Filter /ASCIIHexDecode')
    expect(stream).toContain('FF0000>')
  })

  it('xoá được khỏi file', async () => {
    const doc = await build({ content: INLINE })
    promoteNestedImages(doc, 0)
    const [{ resourceName, occurrence }] = probePageImages(doc, 0).images
    expect(applyImageEdits(doc, 0, [{ resourceName, occurrence, remove: true }]).applied).toBe(1)
    expect(decode(doc)).not.toMatch(/BI|EI| Do/)
  })

  it('bỏ qua trang có hàng trăm mảnh ảnh inline', async () => {
    const doc = await build({ content: Array(201).fill(INLINE).join('\n') })
    expect(promoteNestedImages(doc, 0)).toBe(false)
  })
})

describe('Ảnh nằm trong vùng cắt có sẵn', () => {
  const move = (x: number) => ({ resourceName: 'Im0', occurrence: 0, newBbox: { x, y: 100, width: 50, height: 50 } })
  const CONTENT = '0 0 1 rg q 100 100 50 50 re W n q 50 0 0 50 100 100 cm /Im0 Do Q 1 0 0 1 0 0 cm Q 5 5 5 5 re f'

  it('kéo ra ngoài vùng cắt thì thoát vùng cắt rồi dựng lại, q/Q vẫn cân', async () => {
    const doc = await build({ content: CONTENT })
    applyImageEdits(doc, 0, [move(300)])
    const ops = decode(doc).trim().split('\n')
    const at = ops.indexOf('/Im0 Do')
    const before = ops.slice(0, at)
    const depth = (list: string[]) => list.filter((o) => o === 'q').length - list.filter((o) => o === 'Q').length
    // Mọi mức q có vùng cắt đã được đóng trước khi vẽ ảnh
    expect(before.lastIndexOf('W')).toBeLessThan(before.lastIndexOf('Q'))
    expect(ops.slice(at).join(' ')).toContain('100 100 50 50 re W n')
    expect(depth(ops)).toBe(0)
    expect(probePageImages(doc, 0).images[0].bbox.x).toBeCloseTo(300)
  })

  it('vẫn nằm trong vùng cắt thì không dựng lại gì', async () => {
    const doc = await build({ content: '0 0 600 800 re W n q 50 0 0 50 100 100 cm /Im0 Do Q' })
    applyImageEdits(doc, 0, [move(300)])
    expect(decode(doc).match(/ re/g)).toHaveLength(1)
  })

  it('phần ảnh đang bị cắt không lộ ra khi di chuyển hoặc đổi lớp', async () => {
    // Ảnh rộng 100, PDF chỉ cho thấy nửa trái
    const content = 'q 100 100 50 50 re W n q 100 0 0 50 100 100 cm /Im0 Do Q Q'
    const moved = await build({ content })
    applyImageEdits(moved, 0, [{ ...move(300), newBbox: { x: 300, y: 100, width: 100, height: 50 } }])
    // Vùng cắt mới trong hệ toạ độ của ảnh: nửa trái
    expect(decode(moved)).toContain('2 0 0.5 1 re')

    const layered = await build({ content })
    applyImageEdits(layered, 0, [
      { resourceName: 'Im0', occurrence: 0, layer: 'top', pageMatrix: [100, 0, 0, 50, 300, 100] },
    ])
    expect(decode(layered)).toContain('300 100 50 50 re')
  })
})

describe('W-10e: ảnh xem trước khi kéo', () => {
  it('tìm được ảnh nằm trong khối (pdf.js báo bằng paintFormXObjectBegin)', async () => {
    const requested: string[] = []
    await extractCleanImagePreview(
      {
        getOperatorList: async () => ({
          fnArray: [10, 12, 74, 12, 85, 75, 11],
          argsArray: [[], [1, 0, 0, 1, 100, 200], [new Float32Array([2, 0, 0, 2, 0, 0]), null], [50, 0, 0, 40, 5, 5], ['img_1'], [], []],
        }),
        objs: { get: (id) => (requested.push(id), {}) },
      },
      { resourceName: 'PaceN0', occurrence: 0, x: 0, y: 0, width: 1, height: 1, pdfBbox: { x: 110, y: 210, width: 100, height: 80 } }
    )
    expect(requested).toEqual(['img_1'])
  })
})
