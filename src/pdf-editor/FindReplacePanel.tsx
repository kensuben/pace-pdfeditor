import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { IconButton } from './IconButton'
import type { FindReplaceState } from './useFindReplace'
import './findReplace.css'

const RESULT_PAGE_SIZE = 100
const MAX_LISTED_PAGES = 5

export function FindReplacePanel({ state, onClose }: { state: FindReplaceState; onClose: () => void }) {
  const queryRef = useRef<HTMLInputElement>(null)
  const [limit, setLimit] = useState(RESULT_PAGE_SIZE)
  const { matches, activeIndex, emptyPages, complete } = state
  const replaceableCount = matches.filter((m) => m.replaceable).length
  const rotatedCount = matches.length - replaceableCount
  const hasQuery = state.query.trim().length > 0

  useEffect(() => {
    queryRef.current?.focus()
  }, [])

  const status = !hasQuery
    ? ''
    : matches.length > 0
      ? `${activeIndex + 1}/${matches.length}`
      : complete
        ? 'Không tìm thấy'
        : ''

  return (
    <section
      className="find-panel"
      aria-label="Tìm và thay thế chữ"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="find-head">
        <b>Tìm và thay thế</b>
        <IconButton label="Đóng tìm kiếm" onClick={onClose}>
          <X />
        </IconButton>
      </div>

      <div className="find-row">
        <input
          ref={queryRef}
          type="text"
          aria-label="Chữ cần tìm"
          placeholder="Chữ cần tìm"
          value={state.query}
          onChange={(e) => {
            state.setQuery(e.target.value)
            setLimit(RESULT_PAGE_SIZE)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            state.step(e.shiftKey ? -1 : 1)
          }}
        />
        <span className="find-status" role="status">
          {status}
        </span>
        <IconButton label="Kết quả trước" onClick={() => state.step(-1)} disabled={!matches.length}>
          <ChevronUp />
        </IconButton>
        <IconButton label="Kết quả sau" onClick={() => state.step(1)} disabled={!matches.length}>
          <ChevronDown />
        </IconButton>
      </div>

      <input
        type="text"
        aria-label="Thay bằng"
        placeholder="Thay bằng (để trống là xoá chữ)"
        value={state.replacement}
        onChange={(e) => state.setReplacement(e.target.value)}
      />

      <div className="find-options">
        <label>
          <input
            type="checkbox"
            checked={state.matchCase}
            onChange={(e) => state.setMatchCase(e.target.checked)}
          />
          Phân biệt hoa thường
        </label>
        <label>
          <input
            type="checkbox"
            checked={state.wholeWord}
            onChange={(e) => state.setWholeWord(e.target.checked)}
          />
          Đúng cả từ
        </label>
      </div>

      <div className="find-actions">
        <button
          type="button"
          onClick={() => void state.replaceActive()}
          disabled={!complete || !state.activeMatch?.replaceable}
        >
          Thay
        </button>
        <button
          type="button"
          className="find-primary"
          onClick={() => void state.replaceAll()}
          disabled={!complete || replaceableCount === 0}
        >
          Thay tất cả{replaceableCount > 0 ? ` (${replaceableCount})` : ''}
        </button>
      </div>

      {hasQuery && !complete && (
        <p className="find-note">
          Đang đọc trang {state.loadedPages}/{state.pageCount}…
        </p>
      )}
      {rotatedCount > 0 && <p className="find-note">{rotatedCount} kết quả là chữ xoay, chưa thay được.</p>}
      {hasQuery && emptyPages.length > 0 && (
        <p className="find-note">
          Trang {emptyPages.slice(0, MAX_LISTED_PAGES).join(', ')}
          {emptyPages.length > MAX_LISTED_PAGES ? ` và ${emptyPages.length - MAX_LISTED_PAGES} trang khác` : ''}{' '}
          không có chữ để tìm. Nếu là ảnh scan, hãy chạy Scan OCR ở trang đó trước.
        </p>
      )}

      {matches.length > 0 && (
        <ol className="find-results">
          {matches.slice(0, limit).map((m, i) => (
            <li key={`${m.targetKey}-${m.occurrence}`}>
              <button
                type="button"
                className={i === activeIndex ? 'active' : ''}
                aria-current={i === activeIndex || undefined}
                onClick={() => state.show(i)}
              >
                <small>Trang {m.page}</small>
                <span>
                  {m.before}
                  <mark>{m.found}</mark>
                  {m.after}
                </span>
              </button>
            </li>
          ))}
          {matches.length > limit && (
            <li>
              <button type="button" onClick={() => setLimit((n) => n + RESULT_PAGE_SIZE)}>
                Xem thêm {Math.min(RESULT_PAGE_SIZE, matches.length - limit)} kết quả
              </button>
            </li>
          )}
        </ol>
      )}
    </section>
  )
}
