import JSZip from 'jszip'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  anonymizeDocx,
  buildDefaultMapping,
  buildHistoryXlsx,
  inspectDocx,
  scanResidual,
  type AnonymizeOptions,
  type AnonymizeResult,
  type CustomEntity,
  type HistoryEntry,
} from '../core'

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
const COMPANY = 'CÔNG TY MẪU THỬ'
const ENTITIES: CustomEntity[] = [
  { id: 'e1', kind: 'organization', label: 'Pháp nhân A', values: [COMPANY] },
]

const run = (text: string, tag = 't') => `<w:r><w:${tag}>${text}</w:${tag}></w:r>`
const para = (...inner: string[]) => `<w:p>${inner.join('')}</w:p>`

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  out.set([0xff, 0xfe])
  for (let i = 0; i < text.length; i++) {
    out[2 + i * 2] = text.charCodeAt(i) & 0xff
    out[3 + i * 2] = text.charCodeAt(i) >> 8
  }
  return out
}

async function buildDocx(extra: Record<string, string | Uint8Array> = {}, body?: string) {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file(
    'word/document.xml',
    `<w:document ${NS}><w:body>${
      body ??
      para(run(`Bên A: ${COMPANY}, email a.test@example.com`)) +
        `<w:tbl><w:tr><w:tc>${para(run('Điện thoại: 0912 345 678'))}</w:tc></w:tr></w:tbl>`
    }</w:body></w:document>`
  )
  for (const [path, content] of Object.entries(extra)) zip.file(path, content)
  return zip.generateAsync({ type: 'arraybuffer' })
}

async function process(input: ArrayBuffer, options: Partial<AnonymizeOptions> = {}) {
  const inspection = await inspectDocx(input)
  const result: AnonymizeResult = await anonymizeDocx(input, buildDefaultMapping(inspection), {
    customEntities: ENTITIES,
    ...options,
  })
  const output = await result.blob.arrayBuffer()
  const zip = await JSZip.loadAsync(output)
  const read = async (path: string) => (await zip.file(path)?.async('string')) ?? ''
  const residual = await scanResidual(output, inspection.identities, ENTITIES)
  return { history: result.report.history, warnings: result.report.warnings, zip, read, residual }
}

const pick = (h: HistoryEntry[], category: string) => h.filter((e) => e.category === category)

describe('W-16: lịch sử ẩn danh', () => {
  it('ghi từng lần thay kèm nội dung gốc, nội dung mới và vị trí', async () => {
    const { history } = await process(await buildDocx())
    expect(history.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(history[0]).toMatchObject({
      category: 'organization',
      method: 'replaced',
      original: COMPANY,
      replacement: 'Pháp nhân A',
      location: 'Thân văn bản, đoạn 1',
    })
    expect(history[1]).toMatchObject({ category: 'email', method: 'masked', original: 'a.test@example.com' })
    expect(history[2]).toMatchObject({
      category: 'phone',
      original: '0912 345 678',
      location: 'Thân văn bản, đoạn 2 (trong bảng)',
    })
  })

  it('tên bị cắt thành nhiều run chỉ thành một dòng, đủ nguyên văn', async () => {
    const { history, read } = await process(
      await buildDocx({}, para(run('CÔNG TY '), run('MẪU '), run('THỬ ký')))
    )
    expect(pick(history, 'organization').map((e) => e.original)).toEqual([COMPANY])
    expect(await read('word/document.xml')).toContain('Pháp nhân A')
  })

  it('giá trị người dùng chọn giữ lại thì không có trong lịch sử', async () => {
    const { history } = await process(await buildDocx(), { keepValues: ['a.test@example.com'] })
    expect(pick(history, 'email')).toEqual([])
  })

  it('chữ đã xoá: che thì ghi giá trị, bỏ hẳn thì ghi nguyên đoạn bị bỏ', async () => {
    const body = para(
      run('Địa chỉ: '),
      `<w:del w:id="1" w:author="Người Test 01">${run(`${COMPANY} cũ`, 'delText')}</w:del>`
    )
    const masked = await process(await buildDocx({}, body))
    expect(pick(masked.history, 'organization')).toHaveLength(1)

    const removed = await process(await buildDocx({}, body), { deletedTextMode: 'remove' })
    expect(pick(removed.history, 'deleted-text')).toMatchObject([
      { method: 'removed', original: `${COMPANY} cũ`, replacement: '' },
    ])
    expect(await removed.read('word/document.xml')).not.toContain(COMPANY)
  })

  it('khung chữ được Word lưu hai bản chỉ ghi một lần nhưng cả hai bản đều được thay', async () => {
    const box = para(run(COMPANY))
    const { history, read } = await process(
      await buildDocx(
        {},
        para(
          `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r>`
        )
      )
    )
    expect(pick(history, 'organization')).toHaveLength(1)
    expect(await read('word/document.xml')).not.toContain(COMPANY)
  })

  it('tác giả lặp lại ở nhiều bình luận được gộp kèm số chỗ', async () => {
    const comment = (id: number) =>
      `<w:comment w:id="${id}" w:author="Người Test 01" w:initials="T" w:date="2026-01-01T00:00:00Z">${para(run('ok'))}</w:comment>`
    const { history } = await process(
      await buildDocx({ 'word/comments.xml': `<w:comments ${NS}>${comment(0)}${comment(1)}</w:comments>` }),
      { removeDates: true }
    )
    expect(pick(history, 'identity')).toMatchObject([
      { original: 'Người Test 01', replacement: 'Người góp ý 1', location: 'Bình luận, tên tác giả (2 chỗ)' },
    ])
    expect(pick(history, 'date')).toMatchObject([{ location: 'Bình luận, 2 mốc thời gian' }])
  })
})

describe('W-16: danh sách Excel', () => {
  const entries: HistoryEntry[] = [
    {
      seq: 1,
      category: 'keyword',
      method: 'replaced',
      original: '=HYPERLINK("x") & <b>\u0007',
      replacement: '****',
      location: 'Thân văn bản, đoạn 1',
    },
  ]
  const sheetOf = async (blob: Blob) => {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    return zip.file('xl/worksheets/sheet1.xml')!.async('string')
  }

  it('bản nội bộ có nội dung gốc, ghi dạng chữ chứ không thành công thức', async () => {
    const xml = await sheetOf(await buildHistoryXlsx(entries, { includeOriginal: true, sourceName: 'mau.docx' }))
    expect(xml).toContain('Nội dung gốc')
    expect(xml).toContain('=HYPERLINK("x") &amp; &lt;b&gt;</t>')
    expect(xml).not.toContain('<f>')
    expect(xml).toContain('mau.docx')
    expect(new DOMParser().parseFromString(xml, 'application/xml').querySelector('parsererror')).toBeNull()
  })

  it('bản không có nội dung gốc thì không lọt dữ liệu thật hay tên file', async () => {
    const xml = await sheetOf(await buildHistoryXlsx(entries, { includeOriginal: false, sourceName: 'mau.docx' }))
    expect(xml).not.toContain('HYPERLINK')
    expect(xml).not.toContain('mau.docx')
    expect(xml).toContain('****')
  })
})

describe('W-16: các chỗ lộ dữ liệu phát hiện khi rà soát', () => {
  let out: Awaited<ReturnType<typeof process>>

  beforeAll(async () => {
    const comments =
      `<w:comments ${NS}>` +
      `<w:comment w:id="0" w:author="Học viên Test 1">${para(run('Chào @Học viên Test 10, an toàn'))}</w:comment>` +
      `<w:comment w:id="1" w:author="Học viên Test 10">${para(run('Nhờ Học viên '), run('Test 1 xem, học viên test 10 nữa'))}</w:comment>` +
      `<w:comment w:id="2" w:author="An">${para(run('An xem an toàn chưa'))}</w:comment></w:comments>`
    out = await process(
      await buildDocx(
        {
          'word/comments.xml': comments,
          'word/charts/chart1.xml':
            '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
            `<a:p><a:r><a:t>Doanh thu ${COMPANY} b.te</a:t></a:r><a:r><a:t>st@example.com</a:t></a:r></a:p>` +
            `<c:strCache><c:pt idx="0"><c:v>${COMPANY}</c:v></c:pt></c:strCache><c:numCache><c:pt idx="0"><c:v>42</c:v></c:pt></c:numCache></c:chart>`,
          'customXml/item1.xml': `<root><ten>${COMPANY}</ten><mail>c.test@example.com</mail></root>`,
          'customXml/item2.xml': utf16le(`<?xml version="1.0" encoding="utf-16"?><r a="${COMPANY}"/>`),
          'docProps/thumbnail.jpeg': new Uint8Array([1, 2, 3]),
          '_rels/.rels':
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/></Relationships>',
        },
        para(
          `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Hình 1" descr="Logo ${COMPANY}, 0912345678"/></wp:inline></w:drawing></w:r>`
        )
      ),
      { replaceNamesInCommentText: true }
    )
  })

  it('tên này là phần đầu của tên kia vẫn gán đúng người', async () => {
    const xml = await out.read('word/comments.xml')
    expect(xml).toContain('Chào @Người góp ý 2, an toàn')
    expect(xml).not.toContain('Người góp ý 10')
  })

  it('tên trong bình luận được thay cả khi bị cắt run hoặc khác hoa thường', async () => {
    const xml = await out.read('word/comments.xml')
    expect(xml).not.toMatch(/học viên/i)
    expect(xml).toContain('Người góp ý 1')
  })

  it('tên một từ không ăn vào từ thường viết giống', async () => {
    expect(await out.read('word/comments.xml')).toContain('Người góp ý 3 xem an toàn chưa')
  })

  it('biểu đồ, mô tả hình và customXml đều được ẩn danh, số liệu biểu đồ giữ nguyên', async () => {
    const chart = await out.read('word/charts/chart1.xml')
    expect(chart).not.toContain(COMPANY)
    expect(chart).not.toContain('example.com')
    expect(chart).toContain('<c:v>42</c:v>')
    const body = await out.read('word/document.xml')
    expect(body).toContain('Logo Pháp nhân A, 09******78')
    expect(await out.read('customXml/item1.xml')).toBe(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<root><ten>Pháp nhân A</ten><mail>c****@e****.com</mail></root>'
    )
    expect(await out.read('customXml/item2.xml')).toContain('a="Pháp nhân A"')
  })

  it('ảnh thu nhỏ trang đầu bị bỏ khỏi file, gồm cả liên kết trỏ tới nó', async () => {
    expect(out.zip.file('docProps/thumbnail.jpeg')).toBeNull()
    expect(await out.read('_rels/.rels')).not.toContain('thumbnail')
  })

  it('kiểm tra sót đạt sau khi xử lý', () => {
    expect(out.residual).toEqual({ status: 'PASS', findings: [] })
  })

  it('kiểm tra sót phát hiện email/SĐT ở biểu đồ, mô tả hình, customXml khi chưa xử lý', async () => {
    const raw = await buildDocx(
      {
        'customXml/item1.xml': '<r>c.test@example.com</r>',
        'word/charts/chart1.xml':
          '<c:c xmlns:c="x" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>b.test@example.com</a:t></a:r></a:p></c:c>',
      },
      para('<w:r><w:drawing><wp:docPr id="1" name="H" descr="0912345678"/></w:drawing></w:r>')
    )
    const { status, findings } = await scanResidual(raw, [])
    expect(status).toBe('FAIL')
    expect(findings.map((f) => f.matchedString).sort()).toEqual([
      '0912345678',
      'b.test@example.com',
      'c.test@example.com',
    ])
  })
})
