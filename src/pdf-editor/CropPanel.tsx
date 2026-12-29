import { useEffect, useState } from 'react'
import type * as pdfjs from 'pdfjs-dist'
import { X } from 'lucide-react'
import { clamp } from './geometry'
import { IconButton } from './IconButton'
import { hasCrop, setInset, type CropInsets, type CropSide } from './pageCrop'
import './findReplace.css'
import './pageCrop.css'

export type CropScope = 'current' | 'all'

const MM_PER_PT = 25.4 / 72
const SIDES: Array<[CropSide, string]> = [
  ['left', 'Trái'],
  ['right', 'Phải'],
  ['top', 'Trên'],
  ['bottom', 'Dưới'],
]

export function CropPanel({
  insets,
  onChange,
  scope,
  onScopeChange,
  page,
  onPageChange,
  pdf,
  onApply,
  onRestore,
  onClose,
}: {
  insets: CropInsets
  onChange: (insets: CropInsets) => void
  scope: CropScope
  onScopeChange: (scope: CropScope) => void
  /** Trang cần cắt; tách khỏi trang đang cuộn tới, vì trang vừa cắt thấp đi có thể nhường chỗ cho trang sau. */
  page: number
  onPageChange: (page: number) => void
  pdf: pdfjs.PDFDocumentProxy
  onApply: () => void
  onRestore: () => void
  onClose: () => void
}) {
  const pageCount = pdf.numPages
  const [pageSizePt, setPageSizePt] = useState({ width: 595, height: 842 })

  useEffect(() => {
    let cancelled = false
    void pdf.getPage(page).then((p) => {
      const { width, height } = p.getViewport({ scale: 1 })
      if (!cancelled) setPageSizePt({ width, height })
    })
    return () => {
      cancelled = true
    }
  }, [pdf, page])

  const sizeMm = (side: CropSide) =>
    (side === 'left' || side === 'right' ? pageSizePt.width : pageSizePt.height) * MM_PER_PT
  const keptWidth = pageSizePt.width * MM_PER_PT * (1 - insets.left - insets.right)
  const keptHeight = pageSizePt.height * MM_PER_PT * (1 - insets.top - insets.bottom)
  const target = scope === 'all' ? `${pageCount} trang` : `trang ${page}`

  return (
    <section
      className="find-panel crop-panel"
      aria-label="Cắt trang"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="find-head">
        <b>Cắt trang</b>
        <IconButton label="Đóng bảng cắt trang" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      <p className="find-note">Kéo cạnh hoặc góc khung trên trang, hoặc nhập số mm muốn cắt ở mỗi cạnh.</p>
      <div className="crop-sides">
        {SIDES.map(([side, label]) => (
          <label key={side}>
            {label}
            <input
              type="number"
              min={0}
              value={Math.round(insets[side] * sizeMm(side))}
              onChange={(e) => onChange(setInset(insets, side, Number(e.target.value) / sizeMm(side)))}
            />
            mm
          </label>
        ))}
      </div>
      <p className="find-note" role="status">
        Khổ trang {page} sau khi cắt: {Math.round(keptWidth)} × {Math.round(keptHeight)} mm
      </p>

      <div className="find-options" role="radiogroup" aria-label="Phạm vi cắt">
        <label>
          <input
            type="radio"
            name="crop-scope"
            checked={scope === 'current'}
            onChange={() => onScopeChange('current')}
          />
          Trang
        </label>
        <input
          type="number"
          aria-label="Số trang cần cắt"
          min={1}
          max={pageCount}
          value={page}
          onChange={(e) => {
            onScopeChange('current')
            onPageChange(clamp(Math.trunc(Number(e.target.value)) || 1, 1, pageCount))
          }}
        />
        <label>
          <input
            type="radio"
            name="crop-scope"
            checked={scope === 'all'}
            onChange={() => onScopeChange('all')}
          />
          Mọi trang (cùng tỉ lệ)
        </label>
      </div>

      <p className="crop-warning">
        Phần bị cắt chỉ <b>ẩn đi, vẫn còn trong file</b>. Không dùng cách này để xoá thông tin mật.
      </p>

      <div className="find-actions">
        <button type="button" onClick={onRestore} title="Bỏ khung cắt đã áp dụng, kể cả khung có sẵn trong file">
          Hiện lại toàn trang
        </button>
        <button type="button" className="find-primary" onClick={onApply} disabled={!hasCrop(insets)}>
          Cắt {target}
        </button>
      </div>
    </section>
  )
}
