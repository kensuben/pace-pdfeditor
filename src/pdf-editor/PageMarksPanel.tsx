import { X } from 'lucide-react'
import { IconButton } from './IconButton'
import { clamp } from './geometry'
import { EMPTY_PAGE_MARKS, hasPageMarks, hasWatermark, type MarkRow, type PageMarks } from './pageMarks'
import './findReplace.css'
import './pageMarks.css'

const WATERMARK_PRESETS = ['BẢN NHÁP', 'MẬT', 'LƯU HÀNH NỘI BỘ']
const SLOTS = ['Trái', 'Giữa', 'Phải']
const MIN_FONT = 6
const MAX_FONT = 24

export function PageMarksPanel({
  marks,
  onChange,
  onClose,
}: {
  marks: PageMarks
  onChange: (marks: PageMarks) => void
  onClose: () => void
}) {
  const { watermark } = marks
  const setWatermark = (patch: Partial<PageMarks['watermark']>) =>
    onChange({ ...marks, watermark: { ...watermark, ...patch } })
  const setSlot = (row: 'header' | 'footer', index: number, value: string) =>
    onChange({ ...marks, [row]: marks[row].map((s, i) => (i === index ? value : s)) as MarkRow })

  return (
    <section
      className="find-panel marks-panel"
      aria-label="Watermark và đầu trang, chân trang"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="find-head">
        <b>Watermark, đầu trang, chân trang</b>
        <IconButton label="Đóng bảng watermark" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      <input
        type="text"
        aria-label="Chữ watermark"
        placeholder="Chữ watermark"
        autoFocus
        value={watermark.text}
        onChange={(e) => setWatermark({ text: e.target.value })}
      />
      <div className="marks-presets">
        {WATERMARK_PRESETS.map((text) => (
          <button key={text} type="button" onClick={() => setWatermark({ text })}>
            {text}
          </button>
        ))}
      </div>
      {hasWatermark(marks) && (
        <>
          <label className="marks-field">
            Độ đậm
            <input
              type="range"
              min={5}
              max={100}
              step={5}
              value={Math.round(watermark.opacity * 100)}
              onChange={(e) => setWatermark({ opacity: Number(e.target.value) / 100 })}
            />
            <span>{Math.round(watermark.opacity * 100)}%</span>
          </label>
          <label className="marks-field">
            Cỡ chữ
            <input
              type="range"
              min={20}
              max={100}
              step={5}
              value={Math.round(watermark.scale * 100)}
              onChange={(e) => setWatermark({ scale: Number(e.target.value) / 100 })}
            />
            <span>{Math.round(watermark.scale * 100)}%</span>
          </label>
          <div className="find-options">
            <label>
              <input
                type="checkbox"
                checked={watermark.diagonal}
                onChange={(e) => setWatermark({ diagonal: e.target.checked })}
              />
              Đặt chéo
            </label>
            <label>
              <input
                type="color"
                value={watermark.color}
                onChange={(e) => setWatermark({ color: e.target.value })}
              />
              Màu watermark
            </label>
          </div>
        </>
      )}

      {(['header', 'footer'] as const).map((row) => {
        const title = row === 'header' ? 'Đầu trang' : 'Chân trang'
        return (
          <fieldset key={row} className="marks-row">
            <legend>{title}</legend>
            {SLOTS.map((slot, i) => (
              <input
                key={slot}
                type="text"
                aria-label={`${title}, ${slot.toLowerCase()}`}
                placeholder={slot}
                value={marks[row][i]}
                onChange={(e) => setSlot(row, i, e.target.value)}
              />
            ))}
          </fieldset>
        )
      })}
      <div className="marks-presets">
        <button type="button" onClick={() => setSlot('footer', 1, 'Trang {trang}/{tong}')}>
          Đánh số trang ở chân trang
        </button>
      </div>
      <p className="find-note">
        Gõ <code>{'{trang}'}</code> để in số trang, <code>{'{tong}'}</code> tổng số trang,{' '}
        <code>{'{ngay}'}</code> ngày xuất file.
      </p>
      <div className="find-options">
        <label>
          Cỡ
          <input
            type="number"
            aria-label="Cỡ chữ đầu trang, chân trang"
            min={MIN_FONT}
            max={MAX_FONT}
            defaultValue={marks.fontSize}
            onChange={(e) => {
              const size = Number(e.target.value)
              if (size) onChange({ ...marks, fontSize: clamp(size, MIN_FONT, MAX_FONT) })
            }}
          />
        </label>
        <label>
          <input
            type="color"
            value={marks.color}
            onChange={(e) => onChange({ ...marks, color: e.target.value })}
          />
          Màu chữ
        </label>
        <label>
          <input
            type="checkbox"
            checked={marks.skipFirstPage}
            onChange={(e) => onChange({ ...marks, skipFirstPage: e.target.checked })}
          />
          Bỏ qua trang đầu
        </label>
      </div>

      <div className="find-actions">
        <button
          type="button"
          onClick={() =>
            onChange({
              ...marks,
              watermark: { ...watermark, text: '' },
              header: EMPTY_PAGE_MARKS.header,
              footer: EMPTY_PAGE_MARKS.footer,
            })
          }
          disabled={!hasPageMarks(marks)}
        >
          Bỏ tất cả
        </button>
        <button type="button" className="find-primary" onClick={onClose}>
          Xong
        </button>
      </div>
    </section>
  )
}
