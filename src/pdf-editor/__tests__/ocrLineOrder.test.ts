import { describe, expect, it, vi } from 'vitest'
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn(), OPS: {} }))
import { groupOcrWordsIntoLines, parseOcrTsv } from '../index'

/** Trang 1000×1400 px; mỗi từ: [chữ, trái, trên, rộng, cao]. */
type Word = [string, number, number, number, number]
const lines = (words: Word[]) => {
  const tsv = ['header', ...words.map(([t, x, y, w, h]) => `5\t1\t1\t1\t1\t1\t${x}\t${y}\t${w}\t${h}\t90\t${t}`)]
  return groupOcrWordsIntoLines(parseOcrTsv(tsv.join('\n'), 1, 1000, 1400), 1)
}
const texts = (words: Word[]) => lines(words).map((l) => l.text)

describe('OCR: thứ tự chữ trong dòng', () => {
  it('chữ có dấu cao hơn chữ không dấu vẫn giữ thứ tự trái sang phải', () => {
    expect(
      texts([
        ['MẪU', 100, 98, 70, 26],
        ['HỢP', 180, 97, 60, 31],
        ['ĐỒNG', 250, 96, 80, 28],
        ['DỊCH', 340, 103, 70, 26],
        ['VỤ', 420, 103, 40, 27],
      ])
    ).toEqual(['MẪU HỢP ĐỒNG DỊCH VỤ'])
  })

  it('không phụ thuộc thứ tự đầu vào và không sửa mảng đầu vào', () => {
    const words = parseOcrTsv(
      ['h', '5\t1\t1\t1\t1\t2\t180\t97\t60\t31\t80\tHợp', '5\t1\t1\t1\t1\t1\t100\t103\t70\t20\t90\tMẫu'].join('\n'),
      1, 1000, 1400
    )
    const before = words.map((w) => w.text)
    const [line] = groupOcrWordsIntoLines(words, 1)
    expect(line.text).toBe('Mẫu Hợp')
    expect(line.confidence).toBe(80)
    expect(line.x).toBeCloseTo(0.1)
    expect(line.x + line.width).toBeCloseTo(0.24)
    expect(line.y).toBeCloseTo(97 / 1400)
    expect(line.y + line.height).toBeCloseTo(128 / 1400)
    expect(words.map((w) => w.text)).toEqual(before)
  })

  it('trang scan nghiêng: hai dòng sát nhau không trộn chữ', () => {
    const row = (name: string, top: number): Word[] =>
      Array.from({ length: 10 }, (_, i) => [`${name}${i}`, 50 + i * 90, top + i * 4, 80, 20])
    expect(texts([...row('a', 100), ...row('b', 128)])).toEqual([
      'a0 a1 a2 a3 a4 a5 a6 a7 a8 a9',
      'b0 b1 b2 b3 b4 b5 b6 b7 b8 b9',
    ])
  })

  it('hai cột cách xa vẫn là hai vùng; dấu câu đứng riêng thuộc đúng dòng', () => {
    expect(
      texts([
        ['Bên', 100, 100, 40, 20], ['A', 150, 100, 15, 20],
        ['Bên', 600, 101, 40, 20], ['B', 650, 101, 15, 20],
        ['Số', 100, 140, 30, 20], ['-', 138, 150, 8, 3], ['01', 154, 141, 20, 18], ['.', 178, 156, 3, 3], ['Xong', 190, 141, 50, 18],
      ])
    ).toEqual(['Bên A', 'Bên B', 'Số - 01 . Xong'])
  })
  it('không có chữ thì trả danh sách rỗng', () => expect(groupOcrWordsIntoLines([], 1)).toEqual([]))
})
