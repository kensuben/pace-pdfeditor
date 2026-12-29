import type { PDFDocument } from 'pdf-lib'
import { PDFDict, PDFName, PDFRawStream, PDFStream } from 'pdf-lib'
import type { ContentOp, Rect } from './types'
import { ClipTracker, containsRect, intersectRects, mapRect } from './clipTracker'
import { tokenizeContent, serializeContent } from './contentTokenizer'
import { readPageContent, writePageContent } from './pageContent'
import { multMatrix, applyMatrix } from './textGeometry'

type Matrix = [number, number, number, number, number, number]

export interface ImageEdit {
  resourceName: string
  occurrence: number
  newBbox?: Rect
  targetMatrix?: Matrix
  clip?: Rect
  replaceWith?: { name: string }
  remove?: boolean
  layer?: 'top' | 'bottom'
  pageMatrix?: Matrix
}


/**
 * Computes the inverse of a 2D affine transformation matrix [a, b, c, d, e, f].
 * Returns null if the matrix is singular (determinant ~ 0).
 */
export function invertMatrix(
  m: Matrix,
): Matrix | null {
  const [a, b, c, d, e, f] = m
  const det = a * d - b * c
  if (Math.abs(det) < 1e-12) return null
  return [
    d / det,
    -b / det,
    -c / det,
    a / det,
    (c * f - d * e) / det,
    (b * e - a * f) / det,
  ]
}

/**
 * Applies edits to existing PDF images on a specific page via content stream modification.
 * - remove: true removes the `Do` operator.
 * - newBbox: wraps the `Do` operator in `q M cm Do Q` where M = CTM × U × CTM⁻¹.
 * If difference from old bbox is < 0.5pt on all edges, no modification is made.
 */
function makeLayerOps(edit: ImageEdit, clip: Rect | undefined): ContentOp[] {
  const resName = edit.replaceWith ? edit.replaceWith.name : edit.resourceName
  const cleanName = resName.startsWith('/') ? resName : `/${resName}`
  const ops: ContentOp[] = [{ operator: 'q', operands: [] }]

  if (clip) {
    ops.push(...rectClipOps(clip))
  }

  const m = edit.pageMatrix || [1, 0, 0, 1, 0, 0]
  ops.push({
    operator: 'cm',
    operands: [
      { type: 'number', value: m[0] },
      { type: 'number', value: m[1] },
      { type: 'number', value: m[2] },
      { type: 'number', value: m[3] },
      { type: 'number', value: m[4] },
      { type: 'number', value: m[5] },
    ],
  })

  ops.push({
    operator: 'Do',
    operands: [{ type: 'name', value: cleanName }],
  })

  ops.push({ operator: 'Q', operands: [] })
  return ops
}

function rectClipOps(r: Rect): ContentOp[] {
  return [
    {
      operator: 're',
      operands: [r.x, r.y, r.width, r.height].map((value) => ({ type: 'number' as const, value })),
    },
    { operator: 'W', operands: [] },
    { operator: 'n', operands: [] },
  ]
}

const UNIT_SQUARE: Rect = { x: 0, y: 0, width: 1, height: 1 }

export function applyImageEdits(
  doc: PDFDocument,
  pageIndex: number,
  edits: ImageEdit[],
): { applied: number; notFound: number } {
  if (edits.length === 0) return { applied: 0, notFound: 0 }

  const pageCount = doc.getPageCount()
  if (pageIndex < 0 || pageIndex >= pageCount) {
    return { applied: 0, notFound: edits.length }
  }

  const bytes = readPageContent(doc, pageIndex)
  if (bytes.length === 0) {
    return { applied: 0, notFound: edits.length }
  }

  let ops: ContentOp[]
  try {
    ops = tokenizeContent(bytes)
  } catch {
    return { applied: 0, notFound: edits.length }
  }

  const page = doc.getPage(pageIndex)
  const res = page.node.Resources()
  const resolvedRes = res instanceof PDFDict ? res : res ? doc.context.lookup(res) : null
  const xobjDictRaw = resolvedRes instanceof PDFDict ? resolvedRes.lookup(PDFName.of('XObject')) : null
  const xobjDict = xobjDictRaw instanceof PDFDict ? xobjDictRaw : xobjDictRaw ? doc.context.lookup(xobjDictRaw) : null

  let ctm: Matrix = [1, 0, 0, 1, 0, 0]
  const ctmStack: Array<Matrix> = []
  const occMap = new Map<string, number>()

  const appliedIndices = new Set<number>()
  const bottomEdits: ImageEdit[] = []
  const topEdits: ImageEdit[] = []
  let hasStructuralChanges = false
  let outOps: ContentOp[] = []
  const clips = new ClipTracker()
  const layerClips = new Map<ImageEdit, Rect | undefined>()

  /**
   * Phần ảnh gốc đang nhìn thấy (vùng cắt có sẵn trong PDF), chuyển sang vị trí mới.
   * undefined khi ảnh gốc hiện trọn vẹn.
   */
  const carryOverCrop = (target: Matrix): Rect | undefined => {
    const original = mapRect(UNIT_SQUARE, ctm)
    if (!clips.current || containsRect(clips.current, original)) return undefined
    const visible = intersectRects(clips.current, original)
    const inverse = invertMatrix(ctm)
    if (!visible || !inverse) return undefined
    return mapRect(mapRect(visible, inverse), target)
  }

  /**
   * Vẽ ảnh tại chỗ. Nếu vị trí mới nằm ngoài vùng cắt đang áp dụng thì tạm thoát vùng cắt rồi dựng lại
   * nguyên trạng thái, nếu không ảnh sẽ biến mất khỏi file xuất.
   */
  const emitPlaced = (
    M: Matrix,
    invCtm: Matrix,
    target: Matrix,
    doOp: ContentOp,
    userClip: Rect | undefined,
  ) => {
    const crop = carryOverCrop(target)
    const clip = crop && userClip ? intersectRects(crop, userClip) || crop : crop || userClip
    const visible = clip || mapRect(UNIT_SQUARE, target)
    const escape =
      clips.current !== null &&
      clips.canEscape() &&
      (crop !== undefined || !containsRect(clips.current, visible))
    const placed: ContentOp[] = [
      { operator: 'q', operands: [] },
      // Vùng cắt tính theo trang, đổi về hệ toạ độ hiện tại vì đặt trước lệnh cm
      ...(clip ? rectClipOps(mapRect(clip, invCtm)) : []),
      { operator: 'cm', operands: M.map((value) => ({ type: 'number' as const, value })) },
      doOp,
      { operator: 'Q', operands: [] },
    ]
    // Không dùng push(...): danh sách lệnh dựng lại có thể rất dài
    outOps = outOps.concat(escape ? clips.escape(placed) : placed)
    hasStructuralChanges = true
  }

  for (const op of ops) {
    const name = op.operator
    if (!clips.observe(op, ctm)) continue

    if (name === 'q') {
      ctmStack.push([...ctm])
      outOps.push(op)
      continue
    }

    if (name === 'Q') {
      if (ctmStack.length > 0) {
        ctm = ctmStack.pop()!
      }
      outOps.push(op)
      continue
    }

    if (name === 'cm') {
      if (op.operands.length >= 6) {
        const a = (op.operands[0] as { value: number }).value
        const b = (op.operands[1] as { value: number }).value
        const c = (op.operands[2] as { value: number }).value
        const d = (op.operands[3] as { value: number }).value
        const e = (op.operands[4] as { value: number }).value
        const f = (op.operands[5] as { value: number }).value
        ctm = multMatrix([a, b, c, d, e, f], ctm)
      }
      outOps.push(op)
      continue
    }

    if (name === 'Do') {
      if (op.operands.length < 1 || op.operands[0].type !== 'name') {
        outOps.push(op)
        continue
      }

      const rawName = op.operands[0].value
      const cleanName = rawName.startsWith('/') ? rawName.slice(1) : rawName

      // Check if this XObject is Subtype /Image
      let isImage = false
      if (xobjDict instanceof PDFDict) {
        const ref = xobjDict.lookup(PDFName.of(cleanName))
        if (ref) {
          const obj = doc.context.lookup(ref)
          const dict = (obj instanceof PDFRawStream || obj instanceof PDFStream)
            ? (obj as PDFStream).dict
            : obj instanceof PDFDict
              ? obj
              : null
          if (dict && dict.lookup(PDFName.of('Subtype'))?.toString() === '/Image') {
            isImage = true
          }
        }
      }

      if (!isImage) {
        outOps.push(op)
        continue
      }

      const occurrence = occMap.get(cleanName) || 0
      occMap.set(cleanName, occurrence + 1)

      const editIdx = edits.findIndex((e, idx) => {
        if (appliedIndices.has(idx)) return false
        const editCleanName = e.resourceName.startsWith('/') ? e.resourceName.slice(1) : e.resourceName
        return editCleanName === cleanName && e.occurrence === occurrence
      })

      if (editIdx === -1) {
        outOps.push(op)
        continue
      }

      const edit = edits[editIdx]
      appliedIndices.add(editIdx)

      if (edit.layer) {
        hasStructuralChanges = true
        const crop = carryOverCrop(edit.pageMatrix || [1, 0, 0, 1, 0, 0])
        layerClips.set(
          edit,
          crop && edit.clip ? intersectRects(crop, edit.clip) || crop : crop || edit.clip,
        )
        if (edit.layer === 'bottom') {
          bottomEdits.push(edit)
        } else if (edit.layer === 'top') {
          topEdits.push(edit)
        }
        continue
      }

      if (edit.remove) {
        // Drop the Do operator
        hasStructuralChanges = true
        continue
      }

      // Check if replaceWith changes the XObject name
      let doOp = op
      if (edit.replaceWith) {
        hasStructuralChanges = true
        const repName = edit.replaceWith.name.startsWith('/') ? edit.replaceWith.name : `/${edit.replaceWith.name}`
        doOp = { operator: 'Do', operands: [{ type: 'name', value: repName }] }
      }

      if (edit.targetMatrix) {
        // Compute M = targetMatrix × CTM⁻¹
        const invCtm = invertMatrix(ctm)
        if (!invCtm) {
          outOps.push(doOp)
          continue
        }

        const M = multMatrix(edit.targetMatrix, invCtm)

        // Check if M is practically identity, no replacement, and no clip
        const isIdentity =
          Math.abs(M[0] - 1) < 1e-4 &&
          Math.abs(M[1]) < 1e-4 &&
          Math.abs(M[2]) < 1e-4 &&
          Math.abs(M[3] - 1) < 1e-4 &&
          Math.abs(M[4]) < 1e-4 &&
          Math.abs(M[5]) < 1e-4

        if (isIdentity && !edit.replaceWith && !edit.clip) {
          outOps.push(op)
          continue
        }

        emitPlaced(M, invCtm, edit.targetMatrix, doOp, edit.clip)
        continue
      }

      if (edit.newBbox) {
        // Compute old bbox from current ctm
        const p1 = applyMatrix({ x: 0, y: 0 }, ctm)
        const p2 = applyMatrix({ x: 1, y: 0 }, ctm)
        const p3 = applyMatrix({ x: 1, y: 1 }, ctm)
        const p4 = applyMatrix({ x: 0, y: 1 }, ctm)

        const minX = Math.min(p1.x, p2.x, p3.x, p4.x)
        const maxX = Math.max(p1.x, p2.x, p3.x, p4.x)
        const minY = Math.min(p1.y, p2.y, p3.y, p4.y)
        const maxY = Math.max(p1.y, p2.y, p3.y, p4.y)

        const oldBbox: Rect = {
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
        }

        const dx = Math.abs(edit.newBbox.x - oldBbox.x)
        const dy = Math.abs(edit.newBbox.y - oldBbox.y)
        const dw = Math.abs(edit.newBbox.width - oldBbox.width)
        const dh = Math.abs(edit.newBbox.height - oldBbox.height)

        if (dx < 0.5 && dy < 0.5 && dw < 0.5 && dh < 0.5 && !edit.replaceWith) {
          // Unchanged (< 0.5pt on all edges) -> leave unchanged
          outOps.push(op)
          continue
        }

        const sx = oldBbox.width === 0 ? 1 : edit.newBbox.width / oldBbox.width
        const sy = oldBbox.height === 0 ? 1 : edit.newBbox.height / oldBbox.height
        const tx = edit.newBbox.x - oldBbox.x * sx
        const ty = edit.newBbox.y - oldBbox.y * sy
        const U: Matrix = [sx, 0, 0, sy, tx, ty]

        const invCtm = invertMatrix(ctm)
        if (!invCtm) {
          outOps.push(doOp)
          continue
        }

        // M = CTM × U × CTM⁻¹
        const target = multMatrix(ctm, U)
        emitPlaced(multMatrix(target, invCtm), invCtm, target, doOp, undefined)
        continue
      }

      if (edit.replaceWith) {
        hasStructuralChanges = true
        outOps.push(doOp)
        continue
      }

      outOps.push(op)
      continue
    }

    outOps.push(op)
  }

  const applied = appliedIndices.size
  const notFound = edits.length - applied

  if (hasStructuralChanges) outOps = clips.close(outOps)

  let finalOps = outOps
  if (bottomEdits.length > 0 || topEdits.length > 0) {
    bottomEdits.sort((a, b) => edits.indexOf(a) - edits.indexOf(b))
    topEdits.sort((a, b) => edits.indexOf(a) - edits.indexOf(b))
    finalOps = []
    for (const edit of bottomEdits) {
      finalOps.push(...makeLayerOps(edit, layerClips.get(edit)))
    }
    if (topEdits.length > 0) {
      finalOps.push({ operator: 'q', operands: [] })
      finalOps = finalOps.concat(outOps)
      finalOps.push({ operator: 'Q', operands: [] })
    } else {
      finalOps = finalOps.concat(outOps)
    }
    for (const edit of topEdits) {
      finalOps.push(...makeLayerOps(edit, layerClips.get(edit)))
    }
  }

  if (hasStructuralChanges) {
    const serialized = serializeContent(finalOps)
    writePageContent(doc, pageIndex, serialized)
  }

  return { applied, notFound }
}
