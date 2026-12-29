import { parseFieldLabel } from './fieldLabels'
import { foldSearchString } from './normalize'

/**
 * Khối chữ ký: tên người ký đứng riêng một dòng, không có nhãn "Đại diện:".
 *   Đại diện KHÁCH HÀNG / Representative of …
 *   (khoảng trống để ký)
 *   NGƯỜI KÝ TÊN / Giám đốc / Director
 */
export interface SignatureLine {
  text: string
  sources: ('body' | 'deleted')[]
}

export interface SignatureHit extends SignatureLine {
  role: 'name' | 'position'
}

const HEAD_REGEX =
  /^(?:(?:(?:nguoi )?dai dien|thay mat|t ?m|(?:legal |authori[sz]ed )?representative|(?:for and )?on behalf of)(?: |$)|(?:ben|party) [a-d]$)/
const POSITION_REGEX =
  /(?:^| )(?:giam doc|chu tich|truong phong|truong ban|hieu truong|vien truong|ke toan truong|director|manager|president|chairman|chairwoman|chief|ceo|cfo|principal|head of)(?: |$)/
const NOT_NAME_REGEX =
  /(?:^| )(?:ky ten|ky va|chu ky|dong dau|ho ten|ho va ten|dai dien|khach hang|nha cung cap|cong ty|tap doan|trung tam|ngan hang|party|full name|name|signature|signed|sign|stamp|seal|company|ltd|corporation|school|institute|bank|representative|behalf|article|hop dong|contract|phu luc|appendix|viet nam|ha noi|ho chi minh|cong hoa|doc lap)(?: |$)/

// So có dấu vì bỏ dấu sẽ trùng họ tên người (Trương, Viên, Diệu…)
const NOT_NAME_ACCENTED_REGEX = /(?:^|\s)(?:trường|viện|điều|bên)(?=\s|$)/iu

const fold = (s: string) =>
  foldSearchString(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

function isPersonName(raw: string): boolean {
  const name = raw.trim().replace(/^(?:ông|bà|mrs?|ms)\.?\s+/iu, '')
  const words = name.split(/\s+/)
  if (words.length < 2 || words.length > 6 || name.length > 50) return false
  if (!words.every((w) => /^\p{Lu}[\p{L}'’.-]*$/u.test(w.normalize('NFC')))) return false
  if (NOT_NAME_ACCENTED_REGEX.test(name.normalize('NFC')) || parseFieldLabel(name)) return false
  const folded = fold(name)
  return !NOT_NAME_REGEX.test(folded) && !POSITION_REGEX.test(folded)
}

/** Tách dòng nhiều cột (tab hoặc từ 3 khoảng trắng) và giữ nguồn của từng ký tự. */
function columns(line: SignatureLine): SignatureLine[] {
  return [...line.text.matchAll(/[^\t]+?(?=\t|\s{3,}|$)/g)]
    .filter((m) => m[0].trim())
    .map((m) => ({
      text: m[0].trim(),
      sources: line.sources.slice(m.index, m.index + m[0].length),
    }))
}

const HEAD_WINDOW = 14

/** Tìm tên người ký và chức vụ ngay cạnh tên trong một chuỗi dòng liên tiếp (một ô hoặc phần thân). */
export function findSignatures(lines: SignatureLine[]): SignatureHit[] {
  const hits: SignatureHit[] = []
  const rows = lines.map(columns).filter((r) => r.length > 0)
  const isHead = (r: SignatureLine[]) =>
    r.some((c) => !c.text.includes(':') && c.text.length <= 80 && HEAD_REGEX.test(fold(c.text)))
  const isPosition = (c: SignatureLine) => c.text.length <= 60 && POSITION_REGEX.test(fold(c.text))

  for (let i = 0; i < rows.length; i++) {
    if (!isHead(rows[i])) continue
    for (let j = i + 1; j < rows.length && j <= i + HEAD_WINDOW; j++) {
      const names = rows[j].filter((c) => isPersonName(c.text))
      if (names.length === 0) {
        // Gặp câu văn bình thường: đây không phải khối chữ ký
        if (rows[j].some((c) => c.text.length > 80 || c.text.includes(':'))) break
        continue
      }
      hits.push(...names.map((n) => ({ ...n, role: 'name' as const })))
      const near = [rows[j - 1], rows[j + 1], rows[j + 2]]
      for (const row of near) {
        for (const c of row ?? []) if (isPosition(c)) hits.push({ ...c, role: 'position' })
      }
      i = j
      break
    }
  }
  return hits
}
