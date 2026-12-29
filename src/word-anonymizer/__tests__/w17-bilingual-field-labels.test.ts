// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import {
  anonymizeDocx,
  inspectDocx,
  parseFieldLabel,
  scanResidual,
  type AnonymizeOptions,
} from '../core'
import { createMockDocx } from './fixtures'

const NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const text = (t: string) => `<w:t xml:space="preserve">${t}</w:t>`
const para = (t: string) => `<w:p><w:r>${text(t)}</w:r></w:p>`
/** Đoạn thường, các phần cách nhau bằng tab. */
const tabs = (...parts: string[]) =>
  `<w:p>${parts.map((t, i) => `<w:r>${i ? '<w:tab/>' : ''}${text(t)}</w:r>`).join('')}</w:p>`
/** Một đoạn, xuống dòng bằng Shift+Enter. */
const breaks = (...parts: string[]) => `<w:p><w:r>${parts.map(text).join('<w:br/>')}</w:r></w:p>`
const cell = (content: string) => `<w:tc>${content}</w:tc>`
const row = (...cells: string[][]) =>
  `<w:tr>${cells.map((c) => cell(c.map(para).join(''))).join('')}</w:tr>`
const table = (...rows: string[]) => `<w:tbl>${rows.join('')}</w:tbl>`

const docx = (body: string) =>
  createMockDocx({
    documentXmlOverride: `<?xml version="1.0"?><w:document xmlns:w="${NS}"><w:body>${body}</w:body></w:document>`,
  })

const maskKinds = {
  email: true,
  phone: true,
  nationalId: true,
  taxCode: true,
  bankAccount: true,
  address: true,
}

async function run(body: string, options: Partial<AnonymizeOptions> = {}) {
  const input = await docx(body)
  const result = await anonymizeDocx(input, {}, { maskKinds, ...options })
  const xml = await (await JSZip.loadAsync(result.blob)).file('word/document.xml')!.async('string')
  return (xml.match(/<w:(?:t|delText)[ >][^<]*/g) ?? []).map((s) => s.replace(/^[^>]*>/, ''))
}

const suggest = async (body: string) =>
  ((await inspectDocx(await docx(body))).suggestions ?? []).map(({ hint, value, aliasOf }) => ({
    hint,
    value,
    ...(aliasOf ? { aliasOf } : {}),
  }))

describe('W-17: nhãn song ngữ và nhãn ở ô bên trái', () => {
  it('nhận nhãn Việt, Anh, song ngữ; không nhận chữ thường', () => {
    expect(parseFieldLabel('Bên A:\nParty A:')).toEqual({ kind: 'party', text: 'Bên A' })
    expect(parseFieldLabel('Số tài khoản/ Account Number')?.kind).toBe('bankAccount')
    expect(parseFieldLabel('VAT Code :')?.kind).toBe('taxCode')
    expect(parseFieldLabel('1. Đại diện (Represented by):')?.kind).toBe('representative')
    expect(parseFieldLabel('Địa chỉ trụ sở chính')?.kind).toBe('address')
    for (const s of ['Bên A thanh toán', 'Nội dung/ Content', 'Đại diện: Người Thử', '', '…']) {
      expect(parseFieldLabel(s)).toBeNull()
    }
  })

  it('che MST, địa chỉ, điện thoại, số tài khoản khi nhãn ở ô bên trái', async () => {
    const out = await run(
      table(
        row(['Địa chỉ:', 'Address:'], ['Số 1 Đường Giả, Hà Nội', 'No. 1 Fake Street, Hanoi']),
        row(['Điện thoại:', 'Telephone:'], ['84 00000000000']),
        row(['Mã số thuế:', 'VAT Code:'], ['0000000000', '0000000000']),
        row(['MST'], [':'], ['0000000000']),
        row(['Số tài khoản/ Account Number'], ['00000000'])
      )
    )
    expect(out).toEqual([
      'Địa chỉ:', 'Address:', '****, Hà Nội', '****, Hanoi',
      'Điện thoại:', 'Telephone:', '84*********00',
      'Mã số thuế:', 'VAT Code:', '*******000', '*******000',
      'MST', ':', '*******000',
      'Số tài khoản/ Account Number', '****0000',
    ])
  })

  it('che từng dòng khi ô dùng ngắt dòng, và khi đoạn thường có nhãn tiếng Anh', async () => {
    const cells = `<w:tr>${cell(breaks('Mã số thuế:', 'VAT Code:'))}${cell(breaks('0000000000', '0000000000'))}</w:tr>`
    const out = await run(
      table(cells) +
        tabs('VAT Code :', '0000000000') +
        tabs('Telephone:', '84 00000000000') +
        breaks('Ghi chú', 'MST: 0000000000')
    )
    expect(out.join('|')).not.toMatch(/0000/)
  })

  it('che cả chữ đã xoá trong ô có nhãn bên trái', async () => {
    const del = `<w:p><w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>0000000000</w:delText></w:r></w:del></w:p>`
    const out = await run(table(`<w:tr>${cell(para('MST'))}${cell(del)}</w:tr>`))
    expect(out).toEqual(['MST', '*******000'])
  })

  it('không che nhầm hàng tiêu đề, ô có nhãn riêng, ô trống và nhãn không nhạy cảm', async () => {
    const body = table(
      row(['STT'], ['Địa chỉ'], ['Điện thoại'], ['Ghi chú']),
      row(['Địa chỉ'], ['………………']),
      row(['Địa chỉ'], ['Chức vụ: Giám đốc']),
      row(['Số lượng'], ['0000000000']),
      row(['Điện thoại'], ['Ngày 01.01.2026'])
    )
    const before = [...body.matchAll(/<w:t [^>]*>([^<]*)/g)].map((m) => m[1])
    const out = await run(body)
    // "Ghi chú" nằm bên phải nhãn "Điện thoại" nhưng không có số nên giữ nguyên
    expect(out).toEqual(before)
  })

  it('bản xuất còn sót MST trong bảng thì quét rà soát phải báo', async () => {
    const input = await docx(table(row(['Mã số thuế:', 'VAT Code:'], ['0000000000'])))
    const report = await scanResidual(input, [], [], { maskKinds })
    expect(JSON.stringify(report)).toContain('0000000000')
  })

  it('gợi ý tên hai ngôn ngữ trong bảng và ghép tên Anh với tên Việt', async () => {
    expect(
      await suggest(
        table(
          row(['Bên A:', 'Party A:'], ['TRƯỜNG THỬ NGHIỆM ABC', 'ABC TRAINING SCHOOL']),
          row(['Đại diện:', 'Represented by'], ['Ông'], ['Chức vụ: Giám đốc', 'Title: Director']),
          row(['Tên tài khoản/ Account Name'], ['CÔNG TY TNHH GIẢ LẬP', 'GIA LAP COMPANY LIMITED']),
          row(['Ngân hàng/ Bank'], ['Giả Lập – Chi nhánh Test', 'Fake Bank – Test Branch']),
          row(['Nội dung/ Content'], ['HỌ TÊN - CÔNG TY'])
        )
      )
    ).toEqual([
      { hint: 'position', value: 'Giám đốc' },
      { hint: 'position', value: 'Director' },
      { hint: 'party', value: 'TRƯỜNG THỬ NGHIỆM ABC' },
      { hint: 'party', value: 'ABC TRAINING SCHOOL', aliasOf: 'TRƯỜNG THỬ NGHIỆM ABC' },
      { hint: 'party', value: 'CÔNG TY TNHH GIẢ LẬP' },
      { hint: 'party', value: 'GIA LAP COMPANY LIMITED', aliasOf: 'CÔNG TY TNHH GIẢ LẬP' },
      { hint: 'bank', value: 'Giả Lập – Chi nhánh Test' },
      { hint: 'bank', value: 'Fake Bank – Test Branch' },
    ])
  })

  it('gợi ý ở đoạn thường: Party A đi với Bên A, không lẫn sang Bên B', async () => {
    const out = await suggest(
      tabs('Bên A:', 'CÔNG TY TNHH MẪU MỘT') +
        tabs('Party A:', 'MAU MOT CO., LTD.') +
        tabs('Đại diện:', 'Ông Người Thử Một', 'Chức vụ: Tổng Giám Đốc') +
        para('Represented by: Mr. Nguoi Thu Mot   Title: General Director') +
        breaks('Bên B:', 'Party B: MAU HAI CO., LTD.')
    )
    expect(out).toEqual([
      { hint: 'party', value: 'CÔNG TY TNHH MẪU MỘT' },
      { hint: 'party', value: 'MAU MOT CO., LTD', aliasOf: 'CÔNG TY TNHH MẪU MỘT' },
      { hint: 'representative', value: 'Người Thử Một' },
      { hint: 'position', value: 'Tổng Giám Đốc' },
      { hint: 'representative', value: 'Nguoi Thu Mot', aliasOf: 'Người Thử Một' },
      { hint: 'position', value: 'General Director' },
      { hint: 'party', value: 'MAU HAI CO., LTD' },
    ])
  })

  it('khối chữ ký trong bảng: gợi ý tên người ký và chức vụ dù không có nhãn', async () => {
    const out = await suggest(
      table(
        row(
          ['Đại diện KHÁCH HÀNG', 'Representative of KHÁCH HÀNG', '', '', 'TRƯƠNG THỬ MỘT', 'Giám đốc', 'Director'],
          ['Đại diện ABC', 'Representative of ABC', '(Ký, ghi rõ họ tên)', '', 'NGƯỜI THỬ HAI', 'Giám đốc Điều hành', 'Managing Director']
        )
      )
    )
    expect(out).toEqual([
      { hint: 'representative', value: 'TRƯƠNG THỬ MỘT' },
      { hint: 'position', value: 'Giám đốc' },
      { hint: 'position', value: 'Director' },
      { hint: 'representative', value: 'NGƯỜI THỬ HAI' },
      { hint: 'position', value: 'Giám đốc Điều hành' },
      { hint: 'position', value: 'Managing Director' },
    ])
  })

  it('khối chữ ký chia hàng bảng hoặc hai cột bằng tab', async () => {
    const names = (r: { hint: string; value: string }[]) =>
      r.filter((s) => s.hint === 'representative').map((s) => s.value)
    expect(
      names(await suggest(table(row(['BÊN A'], ['BÊN B']), row([''], ['']), row(['Thử Văn Một'], ['Thử Thị Hai']))))
    ).toEqual(['Thử Văn Một', 'Thử Thị Hai'])
    expect(
      names(await suggest(tabs('ĐẠI DIỆN BÊN A', 'ĐẠI DIỆN BÊN B') + para('') + tabs('Thử Văn Một', 'Thử Thị Hai')))
    ).toEqual(['Thử Văn Một', 'Thử Thị Hai'])
  })

  it('không coi tiêu đề, nhãn, câu văn là tên người ký', async () => {
    const out = await suggest(
      para('Đại diện hai bên cùng thống nhất ký kết hợp đồng với các điều khoản như sau:') +
        para('PHẠM VI CÔNG VIỆC') +
        table(row(['BÊN A'], ['x']), row(['ĐỊA CHỈ'], ['x']), row(['MÃ SỐ THUẾ'], ['x'])) +
        para('Đại diện Bên A') +
        para('KÝ TÊN') +
        para('Bên A có trách nhiệm thanh toán: đúng hạn')
    )
    expect(out).toEqual([])
  })

  it('tên viết tắt sau "gọi tắt là" được ghép với bên đứng ngay trước, bỏ qua từ chung', async () => {
    const out = await suggest(
      table(row(['Bên A:', 'Party A:'], ['CÔNG TY TNHH MẪU MỘT'])) +
        para('Sau đây gọi tắt là “KHÁCH HÀNG” / Hereinafter referred to as “KHÁCH HÀNG”') +
        table(row(['Bên B:', 'Party B:'], ['CÔNG TY TNHH MẪU HAI'])) +
        para('Sau đây gọi tắt là “MH2” / Hereinafter referred to as “MH2”')
    )
    expect(out).toEqual([
      { hint: 'party', value: 'CÔNG TY TNHH MẪU MỘT' },
      { hint: 'party', value: 'CÔNG TY TNHH MẪU HAI' },
      { hint: 'party', value: 'MH2', aliasOf: 'CÔNG TY TNHH MẪU HAI' },
    ])
  })

  it('nhãn VPGD, số điện thoại (084), địa chỉ trong bảng không có dấu hai chấm', async () => {
    const out = await run(
      tabs('Địa chỉ:', 'Số 1 Đường Giả, Hà Nội') +
        tabs('VPGD:', 'Tầng 1, 00-00 Đường Giả, Phường Mẫu, Hà Nội') +
        tabs('Địa chỉ xuất hóa đơn', 'Số 2 Đường Giả, Hà Nội') +
        tabs('Điện thoại:', '(084) 00 0000 0000') +
        table(
          row(['Địa chỉ'], ['Lầu 7, VP số 00, tòa nhà Mẫu Plaza, 00A, Đường Giả, TP.HCM']),
          row(['Address'], ['F. 7, R. 7.00, Mau Bldg. No. 5, St. Fake Street, HCMC']),
          row(['Văn phòng đại diện'], ['Toà nhà Mẫu. Tầng 3, Hà Nội']),
          row(['Mã số thuế/Tax code'], ['0300000042'])
        )
    )
    expect(out).toEqual([
      'Địa chỉ:', '****, Hà Nội',
      'VPGD:', '****, ****, ****, Hà Nội',
      'Địa chỉ xuất hóa đơn', '****, Hà Nội',
      'Điện thoại:', '08*********00',
      'Địa chỉ', '****, ****, ****, ****, ****, TP.HCM',
      'Address', '****, ****, ****, ****, HCMC',
      'Văn phòng đại diện', '****, Hà Nội',
      'Mã số thuế/Tax code', '*******042',
    ])
  })

  it('bên gọi theo vai trò: "Bên sử dụng dịch vụ" / "The Customer", nhãn hai hàng', async () => {
    const out = await suggest(
      table(
        row(['Bên sử dụng dịch vụ'], ['VPĐD MẪU THỬ INTERNATIONAL GMBH TẠI TP.HCM']),
        row(['The Customer'], ['THE REPRESENTATIVE OFFICE OF MAU THU INTERNATIONAL GMBH']),
        row(['Người đại diện'], ['Bà Người Thử Một']),
        row(['Representative'], ['Ms.']),
        row(['Chức vụ'], ['Trưởng Đại diện']),
        row(['Position'], ['Chief Representative'])
      ) + tabs('Bên cung cấp dịch vụ:', 'CÔNG TY TNHH MẪU HAI')
    )
    expect(out).toEqual([
      { hint: 'party', value: 'CÔNG TY TNHH MẪU HAI' },
      { hint: 'party', value: 'VPĐD MẪU THỬ INTERNATIONAL GMBH TẠI TP.HCM' },
      {
        hint: 'party',
        value: 'THE REPRESENTATIVE OFFICE OF MAU THU INTERNATIONAL GMBH',
        aliasOf: 'VPĐD MẪU THỬ INTERNATIONAL GMBH TẠI TP.HCM',
      },
      { hint: 'representative', value: 'Người Thử Một' },
      { hint: 'position', value: 'Trưởng Đại diện' },
      { hint: 'position', value: 'Chief Representative' },
    ])
  })

  it('câu văn mở đầu bằng vai trò hoặc "văn phòng" không bị che, không thành gợi ý', async () => {
    const body =
      para('Khách hàng thanh toán theo tiến độ, đúng hạn') +
      para('Văn phòng đại diện hỗ trợ học viên, giảng viên') +
      table(row(['Khách hàng'], ['Số lượng'], ['Địa chỉ']))
    const before = [...body.matchAll(/<w:t [^>]*>([^<]*)/g)].map((m) => m[1])
    expect(await run(body)).toEqual(before)
    expect(await suggest(para('Khách hàng thanh toán theo tiến độ, đúng hạn'))).toEqual([])
  })
})
