import { useRef, type PointerEvent } from 'react'
import { setInset, type CropInsets, type CropSide } from './pageCrop'
import './pageCrop.css'

const HANDLES: CropSide[][] = [
  ['left'], ['top'], ['right'], ['bottom'],
  ['top', 'left'], ['top', 'right'], ['bottom', 'left'], ['bottom', 'right'],
]

/** Khung cắt trên trang: kéo cạnh hoặc góc để đổi phần giữ lại. */
export function CropOverlay({
  insets,
  onChange,
}: {
  insets: CropInsets
  onChange: (insets: CropInsets) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const startRef = useRef<{ x: number; y: number; insets: CropInsets } | null>(null)

  const drag = (e: PointerEvent<HTMLDivElement>, sides: CropSide[]) => {
    const start = startRef.current
    if (!rootRef.current || !start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const r = rootRef.current.getBoundingClientRect()
    const dx = (e.clientX - start.x) / r.width
    const dy = (e.clientY - start.y) / r.height
    const moved: CropInsets = { left: dx, top: dy, right: -dx, bottom: -dy }
    onChange(
      sides.reduce((next, side) => setInset(next, side, start.insets[side] + moved[side]), start.insets),
    )
  }

  return (
    <div ref={rootRef} className="crop-overlay" aria-hidden="true">
      <div
        className="crop-frame"
        style={{
          left: `${insets.left * 100}%`,
          top: `${insets.top * 100}%`,
          right: `${insets.right * 100}%`,
          bottom: `${insets.bottom * 100}%`,
        }}
      >
        {HANDLES.map((sides) => (
          <div
            key={sides.join('-')}
            className={`crop-handle ${sides.length > 1 ? 'corner' : 'edge'} ${sides.join(' ')}`}
            onPointerDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              startRef.current = { x: e.clientX, y: e.clientY, insets }
            }}
            onPointerMove={(e) => drag(e, sides)}
          />
        ))}
      </div>
    </div>
  )
}
