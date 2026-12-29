import type { AccountInfo } from '@azure/msal-browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WordAnonymizerPage from '../WordAnonymizerPage'
import { createMockDocx } from './fixtures'

// @ts-expect-error global act flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const account = { username: 'hocvien.test01@example.com', name: 'Học viên Test 01' } as AccountInfo
const wait = (ms = 300) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

describe('W-16: lịch sử ẩn danh trên giao diện', () => {
  let container: HTMLDivElement
  let root: Root
  const log = vi.fn()
  const downloads: string[] = []

  const button = (text: string) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
  const click = async (el: HTMLElement) => {
    act(() => el.click())
    await wait()
  }

  beforeEach(async () => {
    downloads.length = 0
    log.mockClear()
    URL.createObjectURL = vi.fn(() => 'blob:test')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
      this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
    act(() =>
      root.render(
        <WordAnonymizerPage account={account} apiUser={null} authReady onSignInMicrosoft={vi.fn()} log={log} />
      )
    )
    const text = Array.from({ length: 60 }, (_, i) => `u${i}@example.com`).join(' ')
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File([await createMockDocx({ documentText: text })], 'mau.docx')
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    act(() => input.dispatchEvent(new Event('change', { bubbles: true })) as unknown as void)
    await wait()
    await click(button('Ẩn danh tài liệu'))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('hiện từng mục, mỗi lần 50 dòng', async () => {
    const rows = () => container.querySelectorAll('.history-table tbody tr').length
    expect(container.textContent).toContain('Lịch sử ẩn danh (60 mục)')
    expect(container.querySelector('.history-table')!.textContent).toContain('u0@example.com')
    expect(rows()).toBe(50)
    await click(button('Xem thêm 10 mục'))
    expect(rows()).toBe(60)
  })

  it('tải bản đã chọn và nhật ký hoạt động không chứa nội dung', async () => {
    await click(button('Tải danh sách'))
    const select = container.querySelector<HTMLSelectElement>('#history-version-select')!
    act(() => {
      select.value = 'shareable'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(button('Tải danh sách'))
    expect(downloads).toEqual(['lich-su-an-danh_NOI-BO.xlsx', 'lich-su-an-danh_khong-noi-dung-goc.xlsx'])
    const calls = log.mock.calls.filter(([action]) => action === 'word_anonymizer.history_downloaded')
    expect(calls.map((c) => c[2])).toEqual([
      { entryCount: 60, includesOriginal: true },
      { entryCount: 60, includesOriginal: false },
    ])
  })

  it('chỉ tải kèm danh sách khi người dùng đã chọn', async () => {
    const link = container.querySelector<HTMLAnchorElement>('a[download="document_anonymized.docx"]')!
    await click(link)
    expect(downloads).toEqual(['document_anonymized.docx'])
    const attach = Array.from(container.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Tải kèm danh sách này')
    )!
    await click(attach.querySelector('input')!)
    await click(link)
    expect(downloads).toEqual([
      'document_anonymized.docx',
      'document_anonymized.docx',
      'lich-su-an-danh_NOI-BO.xlsx',
    ])
  })
})
