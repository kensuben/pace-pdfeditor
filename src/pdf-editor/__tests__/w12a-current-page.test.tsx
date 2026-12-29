import type { PDFDocumentProxy } from 'pdfjs-dist'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../PdfCanvas', () => ({ PdfCanvas: () => null }))
import { PageList } from '../PageList'

// @ts-expect-error global act flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('trang hiện tại là trang nhìn thấy nhiều nhất, không tính phần ngoài màn hình', async () => {
  // Màn hình cao 700; trang 1 chỉ còn ló 160pt nhưng vẫn nằm trọn trong vùng quan sát mở rộng
  const tops: Record<string, number> = { '1': -640, '2': 170 }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const page = this.getAttribute('data-page-number')
    const [top, height] = page ? [tops[page], 800] : [0, 700]
    return { left: 0, right: 600, top, bottom: top + height, width: 600, height } as DOMRect
  })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
      }
      observe(target: Element) {
        this.callback(
          [{ target, isIntersecting: true, intersectionRect: { width: 600, height: 800 } } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        )
      }
      disconnect() {}
    },
  )
  const onCurrentPageChange = vi.fn()
  const pdf = {
    getPage: async () => ({ getViewport: () => ({ width: 600, height: 800 }) }),
  } as unknown as PDFDocumentProxy
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  await act(async () => {
    root.render(
      <PageList
        pdf={pdf} pageCount={2} zoom={1} annotations={[]} tool="select" color="#000" selectedId={null}
        onSelect={vi.fn()} onAdd={vi.fn()} onUpdate={vi.fn()} textRegions={{}} onTextRegions={vi.fn()}
        onEditRegion={vi.fn()} onEditAnnotation={vi.fn()} currentPage={1} onCurrentPageChange={onCurrentPageChange}
      />,
    )
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 200))
  })
  expect(onCurrentPageChange).toHaveBeenLastCalledWith(2)
  act(() => root.unmount())
  container.remove()
})
