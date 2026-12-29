import JSZip from 'jszip'
import { HISTORY_CATEGORY_LABELS, HISTORY_METHOD_LABELS } from './history'
import { HistoryEntry } from './types'
import { XML_DECLARATION } from './constants'

export interface HistoryExportOptions {
  /** true: bản nội bộ, có cột nội dung gốc. false: bản chia sẻ được, không chứa dữ liệu thật. */
  includeOriginal: boolean
  createdAt?: Date
  /** Chỉ ghi vào bản nội bộ vì tên file thường chứa tên người hoặc khách hàng. */
  sourceName?: string
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const HEADER_ROW = 4
const MAX_CELL_LENGTH = 32767

const STYLE = { normal: 0, title: 1, note: 2, header: 3, cell: 4 } as const

function escapeXml(value: string): string {
  return value
    .slice(0, MAX_CELL_LENGTH)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function columnName(index: number): string {
  return String.fromCharCode(65 + index)
}

// Ô chữ dạng inlineStr: Excel không bao giờ hiểu nội dung là công thức, kể cả khi bắt đầu bằng "=".
function textCell(col: number, row: number, value: string, style: number): string {
  return `<c r="${columnName(col)}${row}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
}

export async function buildHistoryXlsx(
  entries: HistoryEntry[],
  { includeOriginal, createdAt = new Date(), sourceName }: HistoryExportOptions
): Promise<Blob> {
  const columns: { title: string; width: number; value: (e: HistoryEntry) => string }[] = [
    { title: 'STT', width: 7, value: (e) => String(e.seq) },
    { title: 'Loại thông tin', width: 27, value: (e) => HISTORY_CATEGORY_LABELS[e.category] },
    ...(includeOriginal
      ? [{ title: 'Nội dung gốc', width: 45, value: (e: HistoryEntry) => e.original }]
      : []),
    { title: 'Nội dung sau ẩn danh', width: 40, value: (e) => e.replacement || '(đã xoá)' },
    { title: 'Cách xử lý', width: 19, value: (e) => HISTORY_METHOD_LABELS[e.method] },
    { title: 'Vị trí', width: 48, value: (e) => e.location },
  ]
  const lastColumn = columnName(columns.length - 1)
  const lastRow = HEADER_ROW + entries.length

  const subtitle = [
    `Tạo lúc ${createdAt.toLocaleString('vi-VN')}`,
    `${entries.length} mục`,
    includeOriginal && sourceName ? `File gốc: ${sourceName}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const warning = includeOriginal
    ? 'BẢN NỘI BỘ: có dữ liệu thật. Không tải lên công cụ AI, không gửi ra ngoài.'
    : 'Bản không có nội dung gốc.'

  const rows = [
    `<row r="1">${textCell(0, 1, 'Lịch sử ẩn danh tài liệu Word', STYLE.title)}</row>`,
    `<row r="2">${textCell(0, 2, subtitle, STYLE.normal)}</row>`,
    `<row r="3">${textCell(0, 3, warning, includeOriginal ? STYLE.note : STYLE.normal)}</row>`,
    `<row r="${HEADER_ROW}">${columns
      .map((c, i) => textCell(i, HEADER_ROW, c.title, STYLE.header))
      .join('')}</row>`,
    ...entries.map((entry, i) => {
      const r = HEADER_ROW + 1 + i
      const cells = columns.map((c, col) =>
        col === 0
          ? `<c r="A${r}" s="${STYLE.cell}"><v>${entry.seq}</v></c>`
          : textCell(col, r, c.value(entry), STYLE.cell)
      )
      return `<row r="${r}">${cells.join('')}</row>`
    }),
  ]

  const sheet =
    `<worksheet xmlns="${MAIN_NS}">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${HEADER_ROW}" topLeftCell="A${HEADER_ROW + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    `<autoFilter ref="A${HEADER_ROW}:${lastColumn}${lastRow}"/>` +
    '</worksheet>'

  const styles =
    `<styleSheet xmlns="${MAIN_NS}">` +
    '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="14"/><color rgb="FF0C2340"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFB91C1C"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF0047AF"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="3" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

  const zip = new JSZip()
  const add = (path: string, xml: string) => zip.file(path, XML_DECLARATION + xml)
  add(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${XLSX_MIME}.main+xml"/>` +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>'
  )
  add(
    '_rels/.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  )
  add(
    'xl/workbook.xml',
    `<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="Lịch sử ẩn danh" sheetId="1" r:id="rId1"/></sheets></workbook>`
  )
  add(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`
  )
  add('xl/worksheets/sheet1.xml', sheet)
  add('xl/styles.xml', styles)

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: XLSX_MIME })
}
