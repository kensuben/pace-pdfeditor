import type { PDFDocumentProxy } from 'pdfjs-dist'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, TextRegion } from '../../types'
import {
  applyReplacements,
  buildFindRegex,
  findMatches,
  replaceInText,
  withoutReplacedRegions,
} from '../findReplace'
import { FindReplacePanel } from '../FindReplacePanel'
import { buildReplacementAnnotation } from '../textEdit'
import { useFindReplace } from '../useFindReplace'

vi.mock('pdfjs-dist', () => ({
  Util: {
    transform: (m1: number[], m2: number[]) => [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ],
  },
}))

// @ts-expect-error global act flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ANY = { matchCase: false, wholeWord: false }
const region = (id: string, text: string, y = 0.1, extra: Partial<TextRegion> = {}): TextRegion => ({
  id, page: 1, text, x: 0.1, y, width: 0.4, height: 0.02, fontSize: 12, source: 'native', ...extra,
})
const textBox = (id: string, text: string, extra: Partial<Annotation> = {}): Annotation => ({
  id, page: 1, type: 'text', x: 0.1, y: 0.5, width: 0.3, height: 0.05, color: '#000', opacity: 1, text, ...extra,
})

describe('W-12a: tìm chữ', () => {
  const count = (text: string, query: string, options = ANY) =>
    findMatches(buildFindRegex(query, options), { 1: [region('r', text)] }, []).length

  it.each([
    ['không phân biệt hoa thường, có dấu tiếng Việt', 'CÔNG TY công ty Công Ty', 'công ty', ANY, 3],
    ['phân biệt hoa thường', 'CÔNG TY công ty', 'công ty', { ...ANY, matchCase: true }, 1],
    ['đúng cả từ với chữ có dấu', 'An, Anh, Bảo An, Ấn', 'an', { ...ANY, wholeWord: true }, 2],
    ['dấu viết tổ hợp (NFD) trong file', 'Hợp đồng'.normalize('NFD'), 'hợp đồng', ANY, 1],
    ['cụm từ nằm vắt qua hai dòng', 'Công ty\nMẫu Thử', 'công ty mẫu thử', ANY, 1],
    ['ký tự đặc biệt được hiểu nguyên văn', 'Giá (VNĐ) 1.000', '(vnđ) 1.000', ANY, 1],
    ['dấu chấm không khớp ký tự bất kỳ', '1x000', '1.000', ANY, 0],
    ['chỉ gõ khoảng trắng', 'a b', '  ', ANY, 0],
  ])('%s', (_, text, query, options, expected) => {
    expect(count(text, query, options)).toBe(expected)
  })

  it('sắp kết quả theo trang rồi từ trên xuống, gồm cả chữ người dùng thêm', () => {
    const matches = findMatches(
      buildFindRegex('test', ANY),
      { 2: [region('b', 'test', 0.1, { page: 2 })], 1: [region('a', 'test test', 0.6)] },
      [textBox('t', 'Test')],
    )
    expect(matches.map((m) => `${m.targetKey}#${m.occurrence}`)).toEqual([
      'annotation:t#0', 'region:1:a#0', 'region:1:a#1', 'region:2:b#0',
    ])
  })

  it('vùng đã sửa không bị tìm lại chữ cũ; hoàn tác thì tìm lại được', () => {
    const r = region('r', 'cũ')
    const edit = buildReplacementAnnotation(r, 'mới', [r])
    const regex = buildFindRegex('cũ', ANY)
    expect(withoutReplacedRegions({ 1: [r] }, [edit])[1]).toEqual([])
    expect(findMatches(regex, { 1: [r] }, [edit])).toEqual([])
    expect(findMatches(regex, { 1: [r] }, [])).toHaveLength(1)
  })
})

describe('W-12a: thay chữ', () => {
  it('chèn nguyên văn chuỗi thay thế, kể cả $& và $1', () => {
    expect(replaceInText('giá A', buildFindRegex('a', ANY)!, '$& $1')).toBe('giá $& $1')
  })

  it('chỉ thay kết quả được chọn, giữ nguyên các kết quả khác trong cùng khối', () => {
    const regex = buildFindRegex('x', ANY)!
    const matches = findMatches(regex, { 1: [region('r', 'x x x')] }, [])
    const next = applyReplacements([], [matches[1]], regex, 'Y', {})
    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({ text: 'x Y x', originalText: 'x x x', replaceOriginal: true })
  })

  it('thay tất cả: mỗi khối một bản sửa, lấy màu nền và kiểu chữ đã dò, bỏ qua chữ xoay', () => {
    const regex = buildFindRegex('A', { matchCase: true, wholeWord: true })!
    const regions = [region('r1', 'A và A'), region('r2', 'A xoay', 0.3, { rotation: 90 })]
    const box = textBox('t', 'A')
    const next = applyReplacements([box], findMatches(regex, { 1: regions }, [box]), regex, 'B', {
      1: { regions: [{ ...regions[0], color: '#112233' }, regions[1]], widthPt: 600, backgrounds: new Map([['r1', '#ddeeff']]) },
    })
    expect(next).toHaveLength(2)
    expect(next[0]).toMatchObject({ id: 't', text: 'B' })
    expect(next[1]).toMatchObject({ text: 'B và B', color: '#112233', backgroundColor: '#ddeeff' })
  })
})

describe('W-12a: hộp tìm kiếm', () => {
  let container: HTMLDivElement
  let root: Root
  let current: Annotation[]
  const onReplaced = vi.fn()
  const onShow = vi.fn()
  const PAGES = ['Bên A ký, Bên A nhận', '', 'Bên A giao']
  const pdf = {
    numPages: PAGES.length,
    getPage: async (n: number) => ({
      getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
      getTextContent: async () => ({
        items: PAGES[n - 1] ? [{ str: PAGES[n - 1], transform: [12, 0, 0, 12, 60, 700], width: 120, height: 12, fontName: 'f' }] : [],
        styles: {},
      }),
      render: () => ({ promise: Promise.resolve() }),
    }),
  } as unknown as PDFDocumentProxy

  function Harness({ annotations }: { annotations: Annotation[] }) {
    const state = useFindReplace({
      pdf, open: true, annotations, textRegions: {},
      addStyles: async (_, regions) => regions,
      onShow,
      onReplaced: (next, stats) => {
        current = next
        onReplaced(stats)
        root.render(<Harness annotations={next} />)
      },
      onBusy: () => {},
      onError: (m) => { throw new Error(m) },
    })
    return <FindReplacePanel state={state} onClose={() => {}} />
  }

  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  const type = (label: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    act(() => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  }
  const press = async (text: string) => {
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent!.trim().startsWith(text))!
    act(() => button.click())
    await settle()
  }
  const status = () => container.querySelector('.find-status')!.textContent

  beforeEach(async () => {
    onReplaced.mockClear()
    onShow.mockClear()
    current = []
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() => root.render(<Harness annotations={[]} />))
    await settle()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('tìm trên cả trang chưa cuộn tới và báo trang không có chữ', () => {
    type('Chữ cần tìm', 'bên a')
    expect(status()).toBe('1/3')
    expect(container.textContent).toContain('Trang 2 không có chữ để tìm')
  })

  it('thay tất cả trong một lần ghi', async () => {
    type('Chữ cần tìm', 'bên a')
    type('Thay bằng', 'Bên B')
    await press('Thay tất cả (3)')
    expect(onReplaced.mock.calls).toEqual([[{ count: 3, pages: 2 }]])
    expect(current.map((a) => a.text)).toEqual(['Bên B ký, Bên B nhận', 'Bên B giao'])
    expect(status()).toBe('Không tìm thấy')
  })

  it('thay từng chỗ: lần đầu chỉ đưa tới kết quả, và không thay lặp khi chữ mới chứa chữ cũ', async () => {
    type('Chữ cần tìm', 'bên a')
    type('Thay bằng', 'Bên A1')
    await press('Thay')
    expect(onShow).toHaveBeenCalledTimes(1)
    expect(onReplaced).not.toHaveBeenCalled()
    await press('Thay')
    await press('Thay')
    expect(current.map((a) => a.text)).toEqual(['Bên A1 ký, Bên A1 nhận'])
    expect(status()).toBe('3/3')
  })
})
