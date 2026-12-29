import { layoutPageMarks, type PageMarks } from './pageMarks'

const FONT_STACK = 'Arimo, Arial, "Liberation Sans", Helvetica, sans-serif'

let context: CanvasRenderingContext2D | null | undefined
function measure(text: string, fontSize: number): number {
  context ??= document.createElement('canvas').getContext('2d')
  if (!context) return text.length * fontSize * 0.5
  context.font = `100px ${FONT_STACK}`
  return (context.measureText(text).width * fontSize) / 100
}

/** Xem trước watermark và đầu trang/chân trang; không bắt chuột để vẫn sửa được nội dung bên dưới. */
export function PageMarksOverlay({
  marks,
  page,
  total,
  size,
}: {
  marks: PageMarks
  page: number
  total: number
  size: { width: number; height: number }
}) {
  return (
    <svg
      className="page-marks"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {layoutPageMarks(marks, page, total, size, measure, new Date()).map((m, i) => (
        <text
          key={i}
          transform={`translate(${m.x} ${m.y}) rotate(${-m.angle})`}
          fontFamily={FONT_STACK}
          fontSize={m.fontSize}
          fill={m.color}
          opacity={m.opacity}
        >
          {m.text}
        </text>
      ))}
    </svg>
  )
}
