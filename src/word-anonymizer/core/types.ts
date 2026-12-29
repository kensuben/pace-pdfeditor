export type AnonymizerErrorCode =
  | 'TOO_LARGE'
  | 'ZIP_BOMB'
  | 'NOT_DOCX'
  | 'MACRO_ENABLED'
  | 'ENCRYPTED_OR_LEGACY'
  | 'INVALID_XML'

export class AnonymizerError extends Error {
  readonly code: AnonymizerErrorCode

  constructor(code: AnonymizerErrorCode, message: string) {
    super(message)
    this.name = 'AnonymizerError'
    this.code = code
  }
}

export type IdentityKind = 'contributor' | 'mentioned'

export interface KnownIdentity {
  author: string
  kind: IdentityKind
  initials?: string
  email?: string
  userId?: string
  sources: string[]
}

export interface InspectionStats {
  commentCount: number
  revisionCount: number
  authorCount: number
}

export type EntityKind = 'organization' | 'representative'

export interface CustomEntity {
  id: string
  kind: EntityKind
  label: string
  values: string[]
}

export interface KeywordRule {
  id: string
  find: string
  replace: string
  ignoreDiacritics?: boolean
}

export type SensitiveKind =
  | 'email'
  | 'phone'
  | 'nationalId'
  | 'taxCode'
  | 'bankAccount'
  | 'address'

export interface SensitiveItem {
  kind: SensitiveKind
  value: string
  normalized: string
  count: number
}

export interface DeletedTextHit {
  kind: SensitiveKind | 'entity'
  count: number
  type?: 'entity' | 'sensitive'
  label?: string
  text?: string
  part?: string
}

export type SuggestionKind = 'organization' | 'representative' | 'keyword'
export type SuggestionHint = 'party' | 'representative' | 'position' | 'authorization' | 'contractNo' | 'bank'

export interface LabelSuggestion {
  kind: SuggestionKind
  value: string
  hint: SuggestionHint
  count: number
  sources: ('body' | 'deleted')[]
  /** Giá trị tiếng Việt đi cặp: đây là tên tiếng Anh của cùng một bên/người. */
  aliasOf?: string
}

export interface SuggestParagraph {
  text: string
  source: 'body' | 'deleted'
  charSources?: ('body' | 'deleted')[]
  paraId?: string | number
  /** Các dòng trong cùng một ô bảng có chung cellId. */
  cellId?: string
  /** Thứ tự đoạn trong tài liệu, để ghép tên viết tắt với bên đứng ngay trước. */
  order?: number
  stream?: 'original' | 'body'
}

export interface InspectionReport {
  identities: KnownIdentity[]
  stats: InspectionStats
  warnings: string[]
  hasMacro: boolean
  hasEmbeddings: boolean
  sensitive: SensitiveItem[]
  deletedTextHits: DeletedTextHit[]
  suggestions?: LabelSuggestion[]
}

export interface MappedIdentity {
  label: string
  initials: string
  alias: string
}

export type IdentityMapping = Record<string, MappedIdentity>

export type CustomPropsPolicy = 'keep-sensitivity-labels' | 'keep-all' | 'remove-all'

export type DeletedTextMode = 'mask' | 'remove' | 'keep'

export interface AnonymizeOptions {
  removeDates: boolean
  replaceMentions: boolean
  replaceNamesInCommentText: boolean
  scrubDocProps: boolean
  customPropsPolicy: CustomPropsPolicy
  customEntities?: CustomEntity[]
  maskKinds?: Partial<Record<SensitiveKind, boolean>>
  keepValues?: string[]
  deletedTextMode?: DeletedTextMode
  keywordRules?: KeywordRule[]
}

export interface AnonymizeReplacements {
  entities: number
  keywords: number
  byKind: Record<SensitiveKind, number>
  deletedRunsRemoved: number
}

export interface KeywordMatchCounts {
  byRule: Record<string, number>
  total: number
  byGroup: {
    body: number
    deleted: number
    comments: number
    headerFooter: number
    metadata: number
  }
}

export type HistoryCategory =
  | 'identity'
  | EntityKind
  | 'keyword'
  | SensitiveKind
  | 'deleted-text'
  | 'metadata'
  | 'date'

export type HistoryMethod = 'replaced' | 'masked' | 'removed'

/** Một dòng trong lịch sử ẩn danh. `original` là dữ liệu thật: chỉ dùng tại trình duyệt hoặc bản nội bộ. */
export interface HistoryEntry {
  seq: number
  category: HistoryCategory
  method: HistoryMethod
  original: string
  replacement: string
  location: string
}

export interface AnonymizeReport {
  history: HistoryEntry[]
  identities: KnownIdentity[]
  mapping: IdentityMapping
  modifiedParts: string[]
  warnings: string[]
  replacements: AnonymizeReplacements
}

export interface AnonymizeResult {
  blob: Blob
  report: AnonymizeReport
}

export type ResidualCategory =
  | 'metadata'
  | 'comment-text'
  | 'body-text'
  | 'deleted-text'

export interface ResidualFinding {
  part: string
  matchedString: string
  count: number
  category: ResidualCategory
}

export interface ResidualReport {
  status: 'PASS' | 'WARN' | 'FAIL'
  findings: ResidualFinding[]
}
