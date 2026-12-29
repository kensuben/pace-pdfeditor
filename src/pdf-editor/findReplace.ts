import type { Annotation, TextRegion } from '../types'
import { buildReplacementAnnotation } from './textEdit'

export interface FindOptions {
  matchCase: boolean
  wholeWord: boolean
}

type Box = { x: number; y: number; width: number; height: number }

export interface FindMatch {
  /** Khoá của khối chữ chứa kết quả; nhiều kết quả có thể nằm trong cùng một khối. */
  targetKey: string
  page: number
  box: Box
  /** Thứ tự của kết quả trong khối. */
  occurrence: number
  before: string
  found: string
  after: string
  /** Chữ xoay chỉ tìm được, chưa thay được. */
  replaceable: boolean
  source: { kind: 'region'; region: TextRegion } | { kind: 'annotation'; id: string }
}

export interface PreparedPage {
  regions: TextRegion[]
  widthPt: number
  backgrounds: Map<string, string>
}

const SNIPPET_LENGTH = 32

const annotationKey = (id: string) => `annotation:${id}`
const regionKey = (r: TextRegion) => `region:${r.page}:${r.id}`

export function buildFindRegex(query: string, { matchCase, wholeWord }: FindOptions): RegExp | null {
  const text = query.normalize('NFC').trim()
  if (!text) return null
  // Khoảng trắng khớp cả chỗ xuống dòng, vì một đoạn nhiều dòng được nhận thành một khối
  const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const bounded = wholeWord ? `(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])` : pattern
  return new RegExp(bounded, matchCase ? 'gu' : 'giu')
}

/** Thay các kết quả được chọn; `only` bỏ trống là thay hết. Chuỗi thay thế luôn được chèn nguyên văn. */
export function replaceInText(
  text: string,
  regex: RegExp,
  replacement: string,
  only?: ReadonlySet<number>,
): string {
  let i = -1
  return text.normalize('NFC').replace(regex, (found) => {
    i++
    return !only || only.has(i) ? replacement : found
  })
}

/** Vùng chữ gốc đã có bản sửa đè lên. Tính từ danh sách bản sửa nên luôn đúng khi Undo/Redo. */
export function isRegionReplaced(region: TextRegion, annotations: Annotation[]): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
  return annotations.some((a) => {
    const o = a.originalRect
    return (
      a.replaceOriginal === true &&
      a.page === region.page &&
      o !== undefined &&
      near(o.x, region.x) &&
      near(o.y, region.y) &&
      near(o.width, region.width) &&
      near(o.height, region.height)
    )
  })
}

export function withoutReplacedRegions(
  regions: Record<number, TextRegion[]>,
  annotations: Annotation[],
): Record<number, TextRegion[]> {
  const edits = annotations.filter((a) => a.replaceOriginal)
  if (edits.length === 0) return regions
  return Object.fromEntries(
    Object.entries(regions).map(([page, list]) => [
      page,
      list.filter((r) => !isRegionReplaced(r, edits)),
    ]),
  )
}

export function findMatches(
  regex: RegExp | null,
  regions: Record<number, TextRegion[]>,
  annotations: Annotation[],
): FindMatch[] {
  if (!regex) return []
  const matches: FindMatch[] = []

  const search = (text: string, base: Omit<FindMatch, 'occurrence' | 'before' | 'found' | 'after'>) => {
    const source = text.normalize('NFC')
    let occurrence = 0
    for (const m of source.matchAll(regex)) {
      const end = m.index + m[0].length
      const clean = (s: string) => s.replace(/\s+/g, ' ')
      const start = Math.max(0, m.index - SNIPPET_LENGTH)
      matches.push({
        ...base,
        occurrence: occurrence++,
        before: `${start > 0 ? '…' : ''}${clean(source.slice(start, m.index))}`,
        found: clean(m[0]),
        after: `${clean(source.slice(end, end + SNIPPET_LENGTH))}${end + SNIPPET_LENGTH < source.length ? '…' : ''}`,
      })
    }
  }

  for (const list of Object.values(withoutReplacedRegions(regions, annotations))) {
    for (const region of list) {
      search(region.text, {
        targetKey: regionKey(region),
        page: region.page,
        box: region,
        replaceable: region.rotation === undefined,
        source: { kind: 'region', region },
      })
    }
  }
  for (const a of annotations) {
    if (a.type !== 'text' || a.deleted || !a.text) continue
    search(a.text, {
      targetKey: annotationKey(a.id),
      page: a.page,
      box: a,
      replaceable: true,
      source: { kind: 'annotation', id: a.id },
    })
  }

  return matches.sort(
    (a, b) =>
      a.page - b.page || a.box.y - b.box.y || a.box.x - b.box.x || a.occurrence - b.occurrence,
  )
}

/** Trả về danh sách annotation mới sau khi thay các kết quả đã chọn. */
export function applyReplacements(
  annotations: Annotation[],
  selected: FindMatch[],
  regex: RegExp,
  replacement: string,
  prepared: Record<number, PreparedPage>,
): Annotation[] {
  const value = replacement.normalize('NFC')
  const byTarget = new Map<string, { match: FindMatch; occurrences: Set<number> }>()
  for (const match of selected) {
    if (!match.replaceable) continue
    const entry = byTarget.get(match.targetKey) ?? { match, occurrences: new Set<number>() }
    entry.occurrences.add(match.occurrence)
    byTarget.set(match.targetKey, entry)
  }

  let next = annotations
  for (const { match, occurrences } of byTarget.values()) {
    const { source } = match
    if (source.kind === 'annotation') {
      next = next.map((a) =>
        a.id === source.id ? { ...a, text: replaceInText(a.text || '', regex, value, occurrences) } : a,
      )
      continue
    }
    const page = prepared[match.page]
    const region = page?.regions.find((r) => r.id === source.region.id) ?? source.region
    const text = replaceInText(source.region.text, regex, value, occurrences)
    next = [
      ...next,
      buildReplacementAnnotation(
        { ...region, backgroundColor: page?.backgrounds.get(region.id) ?? region.backgroundColor },
        text,
        page?.regions ?? [],
        undefined,
        page?.widthPt,
      ),
    ]
  }
  return next
}
