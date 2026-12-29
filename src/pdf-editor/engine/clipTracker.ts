import type { ContentOp, Rect } from './types'
import { applyMatrix } from './textGeometry'

type Matrix = [number, number, number, number, number, number]

/** Sai lệch làm tròn giữa vùng cắt và khung ảnh mà các phần mềm xuất PDF hay để lại (pt). */
const TOLERANCE = 1

export function mapRect(r: Rect, m: Matrix): Rect {
  const corners = [
    applyMatrix({ x: r.x, y: r.y }, m),
    applyMatrix({ x: r.x + r.width, y: r.y }, m),
    applyMatrix({ x: r.x + r.width, y: r.y + r.height }, m),
    applyMatrix({ x: r.x, y: r.y + r.height }, m),
  ]
  const xs = corners.map((c) => c.x)
  const ys = corners.map((c) => c.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export function intersectRects(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

export function containsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x - TOLERANCE &&
    inner.y >= outer.y - TOLERANCE &&
    inner.x + inner.width <= outer.x + outer.width + TOLERANCE &&
    inner.y + inner.height <= outer.y + outer.height + TOLERANCE
  )
}

const STATE_OPS = new Set([
  'cm', 'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'gs',
  'CS', 'cs', 'SC', 'SCN', 'sc', 'scn', 'G', 'g', 'RG', 'rg', 'K', 'k',
  'Tc', 'Tw', 'Tz', 'TL', 'Tf', 'Tr', 'Ts',
])
const PATH_OPS = new Set(['m', 'l', 'c', 'v', 'y', 're', 'h'])
const PAINT_OPS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n'])

interface Level {
  ops: { op: ContentOp; clip: boolean }[]
  clip: Rect | null
}

const save: ContentOp = { operator: 'q', operands: [] }
const restore: ContentOp = { operator: 'Q', operands: [] }

/** Theo dõi vùng cắt và các lệnh trạng thái ở từng mức q/Q để có thể thoát ra rồi dựng lại y nguyên. */
export class ClipTracker {
  private levels: Level[] = [{ ops: [], clip: null }]
  private path: ContentOp[] = []
  private pathPoints: { x: number; y: number }[] = []
  private pendingClip: ContentOp | null = null
  private textClip = false
  private inText = false
  private wrapped = false

  /** Vùng cắt hiện tại theo toạ độ trang; null là không bị cắt. */
  get current(): Rect | null {
    return this.top.clip
  }

  private get top(): Level {
    return this.levels[this.levels.length - 1]
  }

  /** Trả về false nếu lệnh phải bỏ đi (Q thừa: vô nghĩa, và sẽ phá lớp q/Q bọc ngoài). */
  observe(op: ContentOp, ctm: Matrix): boolean {
    const name = op.operator
    if (name === 'q') {
      this.levels.push({ ops: [], clip: this.top.clip })
    } else if (name === 'Q') {
      if (this.levels.length === 1) return false
      this.levels.pop()
    } else if (name === 'BT') {
      this.inText = true
    } else if (name === 'ET') {
      this.inText = false
    } else if (STATE_OPS.has(name)) {
      this.top.ops.push({ op, clip: false })
      const mode = op.operands[0]
      if (name === 'Tr' && mode?.type === 'number' && mode.value >= 4) this.textClip = true
    } else if (PATH_OPS.has(name)) {
      this.path.push(op)
      this.addPoints(op, ctm)
    } else if (name === 'W' || name === 'W*') {
      this.pendingClip = op
    } else if (PAINT_OPS.has(name)) {
      if (this.pendingClip) this.applyClip(this.pendingClip)
      this.path = []
      this.pathPoints = []
      this.pendingClip = null
    }
    return true
  }

  private addPoints(op: ContentOp, ctm: Matrix) {
    const n = op.operands.map((o) => (o.type === 'number' ? o.value : 0))
    const pairs =
      op.operator === 're'
        ? [[n[0], n[1]], [n[0] + n[2], n[1]], [n[0] + n[2], n[1] + n[3]], [n[0], n[1] + n[3]]]
        : Array.from({ length: Math.floor(n.length / 2) }, (_, i) => [n[i * 2], n[i * 2 + 1]])
    for (const [x, y] of pairs) this.pathPoints.push(applyMatrix({ x, y }, ctm))
  }

  private applyClip(clipOp: ContentOp) {
    let box: Rect = { x: 0, y: 0, width: 0, height: 0 }
    if (this.pathPoints.length > 0) {
      const xs = this.pathPoints.map((p) => p.x)
      const ys = this.pathPoints.map((p) => p.y)
      const x = Math.min(...xs)
      const y = Math.min(...ys)
      box = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
    }
    const level = this.top
    level.clip = level.clip
      ? intersectRects(level.clip, box) || { x: box.x, y: box.y, width: 0, height: 0 }
      : box
    for (const op of [...this.path, clipOp, { operator: 'n', operands: [] }]) {
      level.ops.push({ op, clip: true })
    }
  }

  /** Vùng cắt bằng chữ (Tr 4–7) không dựng lại được từ lệnh trạng thái nên giữ nguyên tại chỗ. */
  canEscape(): boolean {
    return !this.textClip && !this.inText
  }

  escape(drawing: ContentOp[]): ContentOp[] {
    this.wrapped = true
    const stateOnly = this.levels.flatMap((l) => l.ops.filter((o) => !o.clip).map((o) => o.op))
    return [
      ...this.levels.map(() => restore),
      save,
      ...stateOnly,
      ...drawing,
      restore,
      ...this.levels.flatMap((l) => [save, ...l.ops.map((o) => o.op)]),
    ]
  }

  /** Đóng các q còn mở và bọc cả trang nếu đã phải thoát vùng cắt. */
  close(ops: ContentOp[]): ContentOp[] {
    const tail = this.levels.slice(1).map(() => restore)
    return this.wrapped ? [save, ...ops, ...tail, restore] : [...ops, ...tail]
  }
}
