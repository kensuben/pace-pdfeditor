import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type * as pdfjs from 'pdfjs-dist'
import type { Annotation, TextRegion } from '../types'
import {
  applyReplacements,
  buildFindRegex,
  findMatches,
  type FindMatch,
  type PreparedPage,
} from './findReplace'
import { sampleBackground } from './imagePlacement'
import { extractPageRegions } from './textExtraction'

const INDEX_BATCH = 10

export interface FindReplaceParams {
  pdf: pdfjs.PDFDocumentProxy | null
  open: boolean
  annotations: Annotation[]
  /** Vùng chữ App đang giữ; chỉ dùng phần OCR, vì phần chữ gốc chỉ có ở các trang đã cuộn tới. */
  textRegions: Record<number, TextRegion[]>
  addStyles: (page: number, regions: TextRegion[]) => Promise<TextRegion[]>
  onShow: (match: FindMatch) => void
  onReplaced: (next: Annotation[], stats: { count: number; pages: number }) => void
  onBusy: (busy: boolean) => void
  onError: (message: string) => void
}

interface TextIndex {
  pdf: pdfjs.PDFDocumentProxy | null
  pages: Record<number, TextRegion[]>
  loaded: number
}

async function preparePage(
  pdf: pdfjs.PDFDocumentProxy,
  pageNumber: number,
  regions: TextRegion[],
  targetIds: Set<string>,
  addStyles: FindReplaceParams['addStyles'],
): Promise<PreparedPage> {
  const page = await pdf.getPage(pageNumber)
  const viewport = page.getViewport({ scale: 1 })
  const size = { width: viewport.width, height: viewport.height }
  const backgrounds = new Map<string, string>()

  // Màu nền phải lấy từ hình trang, vì trang chứa kết quả có thể chưa từng được vẽ lên màn hình
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(size.width)
  canvas.height = Math.ceil(size.height)
  if (canvas.getContext('2d')) {
    await page.render({ canvas, viewport }).promise
    for (const r of regions) {
      if (targetIds.has(r.id)) backgrounds.set(r.id, sampleBackground(r, canvas, size))
    }
  }
  canvas.width = 0
  canvas.height = 0

  return { regions: await addStyles(pageNumber, regions), widthPt: size.width, backgrounds }
}

export function useFindReplace({
  pdf,
  open,
  annotations,
  textRegions,
  addStyles,
  onShow,
  onReplaced,
  onBusy,
  onError,
}: FindReplaceParams) {
  const [query, setQueryState] = useState('')
  const [replacement, setReplacement] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [active, setActive] = useState(0)
  const [visited, setVisited] = useState(false)
  const [index, setIndex] = useState<TextIndex>({ pdf: null, pages: {}, loaded: 0 })

  const annotationsRef = useRef(annotations)
  useEffect(() => {
    annotationsRef.current = annotations
  })

  const pageCount = pdf?.numPages ?? 0
  const current = index.pdf === pdf ? index : null
  const complete = current !== null && current.loaded >= pageCount

  useEffect(() => {
    if (!open || !pdf || complete) return
    let cancelled = false
    ;(async () => {
      const pages: Record<number, TextRegion[]> = {}
      for (let n = 1; n <= pdf.numPages; n++) {
        try {
          pages[n] = await extractPageRegions(await pdf.getPage(n), n)
        } catch (error) {
          console.warn('extractPageRegions failed:', error)
          pages[n] = []
        }
        if (cancelled) return
        if (n % INDEX_BATCH === 0 || n === pdf.numPages) {
          setIndex({ pdf, pages: { ...pages }, loaded: n })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, pdf, complete])

  const searchable = useMemo(() => {
    const merged: Record<number, TextRegion[]> = {}
    for (const [page, regions] of Object.entries(current?.pages ?? {})) merged[Number(page)] = regions
    for (const [page, regions] of Object.entries(textRegions)) {
      const ocr = regions.filter((r) => r.source === 'ocr')
      if (ocr.length > 0) merged[Number(page)] = [...(merged[Number(page)] ?? []), ...ocr]
    }
    return merged
  }, [current, textRegions])

  const regex = useMemo(
    () => buildFindRegex(query, { matchCase, wholeWord }),
    [query, matchCase, wholeWord],
  )
  const matches = useMemo(
    () => (open ? findMatches(regex, searchable, annotations) : []),
    [open, regex, searchable, annotations],
  )
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1))
  const activeMatch = matches[activeIndex] ?? null

  /** Trang không có chữ nào để tìm (thường là ảnh scan chưa OCR). */
  const emptyPages = useMemo(
    () =>
      complete
        ? Object.keys(searchable)
            .map(Number)
            .filter((n) => searchable[n].length === 0)
        : [],
    [complete, searchable],
  )

  const resetPosition = () => {
    setActive(0)
    setVisited(false)
  }

  const show = useCallback(
    (i: number) => {
      const match = matches[i]
      if (!match) return
      setActive(i)
      setVisited(true)
      onShow(match)
    },
    [matches, onShow],
  )

  const step = (direction: 1 | -1) => {
    if (matches.length === 0) return
    show(visited ? (activeIndex + direction + matches.length) % matches.length : activeIndex)
  }

  const replace = async (selected: FindMatch[]): Promise<boolean> => {
    const targets = selected.filter((m) => m.replaceable)
    if (!pdf || !regex || targets.length === 0) return false
    const startedWith = annotations
    onBusy(true)
    try {
      const idsByPage = new Map<number, Set<string>>()
      for (const { page, source } of targets) {
        if (source.kind !== 'region') continue
        idsByPage.set(page, (idsByPage.get(page) ?? new Set<string>()).add(source.region.id))
      }
      const prepared: Record<number, PreparedPage> = {}
      for (const [page, ids] of idsByPage) {
        prepared[page] = await preparePage(pdf, page, searchable[page] ?? [], ids, addStyles)
      }
      if (annotationsRef.current !== startedWith) {
        onError('Tài liệu vừa thay đổi, hãy bấm thay lại.')
        return false
      }
      onReplaced(applyReplacements(startedWith, targets, regex, replacement, prepared), {
        count: targets.length,
        pages: new Set(targets.map((m) => m.page)).size,
      })
      return true
    } catch (error) {
      console.error('replace failed:', error)
      onError('Không thay được chữ. Tài liệu chưa bị thay đổi.')
      return false
    } finally {
      onBusy(false)
    }
  }

  const replaceActive = async () => {
    if (!activeMatch) return
    // Lần bấm đầu chỉ đưa tới kết quả, để người dùng thấy chỗ sắp bị thay
    if (!visited) {
      show(activeIndex)
      return
    }
    // Nếu chữ thay vào lại chứa từ khoá thì bỏ qua chính nó để không thay lặp
    const produced = regex ? Array.from(replacement.normalize('NFC').matchAll(regex)).length : 0
    if (await replace([activeMatch])) {
      const rest = matches.length - 1 + produced
      setActive(rest > 0 ? (activeIndex + produced) % rest : 0)
    }
  }

  return {
    query,
    setQuery: (value: string) => {
      setQueryState(value)
      resetPosition()
    },
    replacement,
    setReplacement,
    matchCase,
    setMatchCase: (value: boolean) => {
      setMatchCase(value)
      resetPosition()
    },
    wholeWord,
    setWholeWord: (value: boolean) => {
      setWholeWord(value)
      resetPosition()
    },
    matches,
    activeIndex,
    activeMatch,
    emptyPages,
    loadedPages: current?.loaded ?? 0,
    pageCount,
    complete,
    show,
    step,
    replaceActive,
    replaceAll: () => replace(matches),
  }
}

export type FindReplaceState = ReturnType<typeof useFindReplace>
