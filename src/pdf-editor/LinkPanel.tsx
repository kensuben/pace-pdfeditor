import { useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import type { LinkTarget } from '../types'
import { IconButton } from './IconButton'
import { parseLinkUrl } from './links'
import './findReplace.css'
import './links.css'

export function LinkPanel({
  target,
  pageCount,
  onSave,
  onDelete,
  onClose,
}: {
  /** Bỏ trống khi đang tạo liên kết mới. */
  target?: LinkTarget
  pageCount: number
  onSave: (target: LinkTarget) => void
  onDelete: () => void
  onClose: () => void
}) {
  const [kind, setKind] = useState<'url' | 'page'>(target?.kind === 'page' ? 'page' : 'url')
  const [url, setUrl] = useState(target?.kind === 'url' ? target.url : '')
  const [page, setPage] = useState(target?.kind === 'page' ? String(target.page) : '1')
  const [error, setError] = useState('')

  const save = (e: FormEvent) => {
    e.preventDefault()
    if (kind === 'url') {
      const parsed = parseLinkUrl(url)
      if (parsed) onSave({ kind: 'url', url: parsed })
      else setError('Địa chỉ chưa đúng. Nhập trang web (https://…), email hoặc tel:số điện thoại.')
      return
    }
    const n = Number(page)
    if (Number.isInteger(n) && n >= 1 && n <= pageCount) onSave({ kind: 'page', page: n })
    else setError(`Nhập số trang từ 1 đến ${pageCount}.`)
  }

  return (
    <section
      className="find-panel"
      aria-label="Liên kết"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className="find-head">
        <b>{target ? 'Sửa liên kết' : 'Thêm liên kết'}</b>
        <IconButton label="Đóng bảng liên kết" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      {target?.kind === 'other' && (
        <p className="find-note">
          Đích của liên kết này thuộc loại chưa đọc được. Lưu đích mới sẽ thay đích cũ.
        </p>
      )}
      <form className="link-form" onSubmit={save} noValidate>
        <div className="find-options">
          <label>
            <input type="radio" name="link-kind" checked={kind === 'url'} onChange={() => { setKind('url'); setError('') }} />
            Trang web, email
          </label>
          <label>
            <input type="radio" name="link-kind" checked={kind === 'page'} onChange={() => { setKind('page'); setError('') }} />
            Trang trong tài liệu
          </label>
        </div>
        {kind === 'url' ? (
          <input
            key="url"
            type="text"
            inputMode="url"
            autoFocus
            aria-label="Địa chỉ liên kết"
            aria-invalid={error !== ''}
            placeholder="https://example.com"
            value={url}
            onChange={(e) => { setUrl(e.target.value); setError('') }}
          />
        ) : (
          <input
            key="page"
            type="text"
            inputMode="numeric"
            autoFocus
            aria-label="Số trang đích"
            aria-invalid={error !== ''}
            value={page}
            onChange={(e) => { setPage(e.target.value); setError('') }}
          />
        )}
        {error && <p className="link-error" role="alert">{error}</p>}
        <div className="find-actions">
          <button type="button" onClick={target ? onDelete : onClose}>
            {target ? 'Xoá liên kết' : 'Huỷ'}
          </button>
          <button type="submit" className="find-primary">Lưu</button>
        </div>
      </form>
    </section>
  )
}
