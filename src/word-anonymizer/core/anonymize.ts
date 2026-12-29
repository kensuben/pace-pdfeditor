import { OOXML_NAMESPACES } from './constants'
import {
  collectCustomXmlSlots,
  collectDrawingTextGroups,
  collectHiddenAttributes,
  isCustomXmlItem,
  readXmlText,
} from './hiddenText'
import { createParagraphLocator, describePart, HistoryRecorder, isFallbackCopy } from './history'
import { inspectLoadedDocx } from './inspect'
import { normalizeString } from './normalize'
import { maskPhone, normalizePhone } from './sensitive'
import {
  replaceInString,
  replaceKeywordsInString,
  replaceNamesInParagraph,
  replaceNodeListText,
  replaceTextInXmlDocument,
} from './textReplace'
import {
  AnonymizeOptions,
  AnonymizeReplacements,
  AnonymizeResult,
  HistoryCategory,
  HistoryEntry,
  HistoryMethod,
  IdentityMapping,
  MappedIdentity,
} from './types'
import { parseXml, serializeXml } from './xml'
import { loadSafeDocx } from './zip'

const DEFAULT_OPTIONS: Required<AnonymizeOptions> = {
  removeDates: false,
  replaceMentions: true,
  replaceNamesInCommentText: false,
  scrubDocProps: true,
  customPropsPolicy: 'keep-sensitivity-labels',
  customEntities: [],
  maskKinds: {
    email: true,
    phone: true,
    nationalId: true,
    taxCode: true,
    bankAccount: true,
    address: true,
  },
  keepValues: [],
  deletedTextMode: 'mask',
  keywordRules: [],
}

function findNearestHyperlinkAncestor(node: Node): Element | null {
  let curr: Node | null = node.parentNode
  while (curr && curr.nodeType === 1 /* Node.ELEMENT_NODE */) {
    const el = curr as Element
    if (
      el.localName === 'hyperlink' &&
      (el.namespaceURI === OOXML_NAMESPACES.w || !el.namespaceURI)
    ) {
      return el
    }
    curr = curr.parentNode
  }
  return null
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectTextNodes(root: Node): Node[] {
  if (root.nodeType === 3 /* Node.TEXT_NODE */) return [root]
  return Array.from(root.childNodes).flatMap(collectTextNodes)
}

// TODO(verify): Cấu trúc mention w:hyperlink kết hợp mailto: - Word 365 dùng w:hyperlink trỏ rel mailto, cần kiểm tra thêm khi mention nằm trong comment phức tạp hoặc phân tách nhiều w:r/w:t.
export async function anonymizeDocx(
  input: ArrayBuffer,
  mapping: IdentityMapping,
  options?: Partial<AnonymizeOptions>
): Promise<AnonymizeResult> {
  const opts: Required<AnonymizeOptions> = {
    ...DEFAULT_OPTIONS,
    ...options,
    maskKinds: {
      ...DEFAULT_OPTIONS.maskKinds,
      ...(options?.maskKinds || {}),
    },
    customEntities: options?.customEntities || [],
    keepValues: options?.keepValues || [],
    deletedTextMode: options?.deletedTextMode || 'mask',
    keywordRules: options?.keywordRules || [],
  }
  const zip = await loadSafeDocx(input)
  const inspection = await inspectLoadedDocx(zip, opts.customEntities)

  const modifiedParts: string[] = []
  const warnings: string[] = [...inspection.warnings]
  const processedMentionHyperlinks = new Set<Element>()

  const replacements: AnonymizeReplacements = {
    entities: 0,
    keywords: 0,
    byKind: {
      email: 0,
      phone: 0,
      nationalId: 0,
      taxCode: 0,
      bankAccount: 0,
      address: 0,
    },
    deletedRunsRemoved: 0,
  }

  const history: { rank: number; entry: Omit<HistoryEntry, 'seq'> }[] = []
  const note = (
    path: string,
    category: HistoryCategory,
    method: HistoryMethod,
    original: string,
    replacement: string,
    where = ''
  ) => {
    const part = describePart(path)
    history.push({
      rank: part.rank,
      entry: {
        category,
        method,
        original: original.trim(),
        replacement,
        location: where ? `${part.label}, ${where}` : part.label,
      },
    })
  }
  const recorderAt = (path: string, where = ''): HistoryRecorder => (e) =>
    note(path, e.category, e.method, e.original, e.replacement, where)

  // Tên tác giả và ngày giờ lặp lại ở từng bình luận/sửa đổi nên gộp thành một dòng kèm số chỗ.
  const authorHits = new Map<string, { path: string; author: string; label: string; count: number }>()
  const dateHits = new Map<string, number>()
  const noteAuthor = (path: string, author: string, label: string) => {
    const key = `${path}|${author}`
    const hit = authorHits.get(key)
    if (hit) hit.count++
    else authorHits.set(key, { path, author, label, count: 1 })
  }
  const noteDate = (path: string) => dateHits.set(path, (dateHits.get(path) || 0) + 1)

  const getMapped = (rawAuthor: string): MappedIdentity | undefined => {
    const key = normalizeString(rawAuthor)
    return mapping[key]
  }

  // Load comments rels map if present
  const commentsRelsFile = zip.file('word/_rels/comments.xml.rels')
  let commentsRelsDoc: Document | null = null
  let commentsRelsModified = false
  const relIdToElementMap = new Map<string, Element>()

  if (commentsRelsFile) {
    const relsText = await commentsRelsFile.async('string')
    commentsRelsDoc = parseXml(relsText)
    const relEls = commentsRelsDoc.getElementsByTagNameNS(
      OOXML_NAMESPACES.rels,
      'Relationship'
    )
    for (let i = 0; i < relEls.length; i++) {
      const rel = relEls[i]
      const id = rel.getAttribute('Id')
      if (id) {
        relIdToElementMap.set(id, rel)
      }
    }
  }

  // Helper to find mapped identity for a mention by email or display text
  const findMappedForMention = (
    email: string,
    displayText: string
  ): MappedIdentity | undefined => {
    for (const ident of inspection.identities) {
      if (ident.email && ident.email.toLowerCase() === email.toLowerCase()) {
        const mapped = getMapped(ident.author)
        if (mapped) return mapped
      }
    }

    if (displayText) {
      const mapped = getMapped(displayText)
      if (mapped) return mapped
    }

    return getMapped(email)
  }

  // 1. Process word/comments.xml (participant metadata & author mentions)
  const commentsFile = zip.file('word/comments.xml')
  if (commentsFile) {
    const xmlText = await commentsFile.async('string')
    const doc = parseXml(xmlText)
    let commentsModified = false

    // Process comment authors and initials
    const commentEls = doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'comment')
    for (let i = 0; i < commentEls.length; i++) {
      const commentEl = commentEls[i]
      const authorAttr = commentEl.getAttributeNodeNS(OOXML_NAMESPACES.w, 'author')
      if (authorAttr?.value) {
        const mapped = getMapped(authorAttr.value)
        if (mapped) {
          noteAuthor('word/comments.xml', authorAttr.value, mapped.label)
          authorAttr.value = mapped.label
          commentsModified = true

          const initialsAttr = commentEl.getAttributeNodeNS(
            OOXML_NAMESPACES.w,
            'initials'
          )
          if (initialsAttr) {
            initialsAttr.value = mapped.initials
          }
        }
      }

      if (opts.removeDates) {
        const dateAttr = commentEl.getAttributeNodeNS(OOXML_NAMESPACES.w, 'date')
        if (dateAttr) {
          commentEl.removeAttributeNode(dateAttr)
          noteDate('word/comments.xml')
          commentsModified = true
        }

        const attrs = Array.from(commentEl.attributes)
        for (const attr of attrs) {
          if (
            attr.localName === 'dateUtc' &&
            (attr.namespaceURI?.startsWith('http://schemas.microsoft.com/office/word/') ||
              attr.namespaceURI === OOXML_NAMESPACES.w16du ||
              attr.namespaceURI === OOXML_NAMESPACES.w16cex)
          ) {
            commentEl.removeAttributeNode(attr)
            commentsModified = true
          }
        }
      }
    }

    // Process revisions INSIDE comments (w:ins, w:del, etc.)
    const allElsInComments = doc.getElementsByTagName('*')
    for (let i = 0; i < allElsInComments.length; i++) {
      const el = allElsInComments[i]
      if (el.localName === 'comment' && el.namespaceURI === OOXML_NAMESPACES.w) {
        continue
      }

      const attrs = Array.from(el.attributes)
      for (const attr of attrs) {
        if (
          attr.localName === 'author' &&
          attr.namespaceURI === OOXML_NAMESPACES.w &&
          attr.value
        ) {
          const mapped = getMapped(attr.value)
          if (mapped) {
            noteAuthor('word/comments.xml', attr.value, mapped.label)
            attr.value = mapped.label
            commentsModified = true
          }
        }

        if (opts.removeDates) {
          if (
            attr.localName === 'date' &&
            attr.namespaceURI === OOXML_NAMESPACES.w
          ) {
            el.removeAttributeNode(attr)
            noteDate('word/comments.xml')
            commentsModified = true
          } else if (
            attr.localName === 'dateUtc' &&
            (attr.namespaceURI?.startsWith('http://schemas.microsoft.com/office/word/') ||
              attr.namespaceURI === OOXML_NAMESPACES.w16du ||
              attr.namespaceURI === OOXML_NAMESPACES.w16cex)
          ) {
            el.removeAttributeNode(attr)
            commentsModified = true
          }
        }
      }
    }

    const locateComment = createParagraphLocator('word/comments.xml', doc)
    const recordInComment = (el: Element, original: string, replacement: string) =>
      history.push({
        rank: describePart('word/comments.xml').rank,
        entry: {
          category: 'identity',
          method: 'replaced',
          original,
          replacement,
          location: locateComment(el),
        },
      })

    // Process mentions via w:hyperlink
    if (opts.replaceMentions) {
      const hyperlinkEls = doc.getElementsByTagNameNS(
        OOXML_NAMESPACES.w,
        'hyperlink'
      )
      for (let i = 0; i < hyperlinkEls.length; i++) {
        const hl = hyperlinkEls[i]
        const rId =
          hl.getAttributeNS(
            'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
            'id'
          ) ||
          hl.getAttribute('r:id') ||
          hl.getAttribute('id')

        if (!rId) continue
        const relEl = relIdToElementMap.get(rId)
        if (!relEl) continue

        const target = relEl.getAttribute('Target') || ''
        if (target.toLowerCase().startsWith('mailto:')) {
          const email = target.slice('mailto:'.length).trim().toLowerCase()
          const textNodes = Array.from(
            hl.getElementsByTagNameNS(OOXML_NAMESPACES.w, 't')
          )
          let displayText = ''
          for (const tNode of textNodes) {
            displayText += tNode.textContent || ''
          }
          displayText = displayText.replace(/^@/, '').trim()

          const mapped = findMappedForMention(email, displayText)
          recordInComment(
            hl,
            [displayText && `@${displayText}`, email].filter(Boolean).join(' — '),
            `@${mapped?.label ?? 'Người khác'}`
          )
          if (mapped) {
            if (textNodes.length > 0) {
              textNodes[0].textContent = `@${mapped.label}`
              for (let k = 1; k < textNodes.length; k++) {
                textNodes[k].textContent = ''
              }
              commentsModified = true
            }

            relEl.setAttribute(
              'Target',
              `mailto:${mapped.alias}@anonymized.invalid`
            )
            commentsRelsModified = true
            processedMentionHyperlinks.add(hl)
          } else {
            if (textNodes.length > 0) {
              textNodes[0].textContent = '@Người khác'
              for (let k = 1; k < textNodes.length; k++) {
                textNodes[k].textContent = ''
              }
              commentsModified = true
            }
            relEl.setAttribute(
              'Target',
              'mailto:nguoi-khac@anonymized.invalid'
            )
            commentsRelsModified = true
            processedMentionHyperlinks.add(hl)
            warnings.push(
              `Không tìm thấy danh tính cho liên kết mailto '${target}'. Đã đổi thành 'mailto:nguoi-khac@anonymized.invalid'.`
            )
          }
        }
      }

      // Process any remaining mailto: in comments.xml.rels
      if (commentsRelsDoc) {
        const relEls = commentsRelsDoc.getElementsByTagNameNS(
          OOXML_NAMESPACES.rels,
          'Relationship'
        )
        for (let i = 0; i < relEls.length; i++) {
          const rel = relEls[i]
          const target = rel.getAttribute('Target') || ''
          if (
            target.toLowerCase().startsWith('mailto:') &&
            !target.endsWith('@anonymized.invalid')
          ) {
            const rawEmail = target.slice('mailto:'.length).trim().toLowerCase()
            const mapped = findMappedForMention(rawEmail, '')
            note('word/_rels/comments.xml.rels', 'identity', 'replaced', rawEmail, mapped?.label ?? 'Người khác')
            if (mapped) {
              rel.setAttribute(
                'Target',
                `mailto:${mapped.alias}@anonymized.invalid`
              )
              commentsRelsModified = true
            } else {
              rel.setAttribute(
                'Target',
                'mailto:nguoi-khac@anonymized.invalid'
              )
              commentsRelsModified = true
              warnings.push(
                `Không tìm thấy danh tính cho liên kết mailto '${target}'. Đã đổi thành 'mailto:nguoi-khac@anonymized.invalid'.`
              )
            }
          }
        }
      }
    }

    // Process plain text inside comments for participants
    if (opts.replaceMentions || opts.replaceNamesInCommentText) {
      const names = Object.entries(mapping).map(([name, m]) => ({ name, label: m.label }))
      const scope = {
        mentions: opts.replaceMentions,
        plain: opts.replaceNamesInCommentText,
        deleted: opts.deletedTextMode === 'mask',
      }
      const isProcessedMention = (node: Element) => {
        const hl = findNearestHyperlinkAncestor(node)
        return hl !== null && processedMentionHyperlinks.has(hl)
      }
      for (const p of Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'p'))) {
        const changed = replaceNamesInParagraph(p, names, scope, isProcessedMention, replacements, (e) =>
          recordInComment(p, e.original, e.replacement)
        )
        if (changed) commentsModified = true
      }
    }

    if (commentsModified) {
      zip.file('word/comments.xml', serializeXml(doc))
      modifiedParts.push('word/comments.xml')
    }
  }

  // Save modified word/_rels/comments.xml.rels
  if (commentsRelsModified && commentsRelsDoc) {
    zip.file('word/_rels/comments.xml.rels', serializeXml(commentsRelsDoc))
    modifiedParts.push('word/_rels/comments.xml.rels')
  }

  // 2. Process all other XML parts under word/ for revisions
  const entries = Object.keys(zip.files).sort()
  for (const path of entries) {
    if (!path.startsWith('word/') || !path.endsWith('.xml')) continue
    if (
      path === 'word/comments.xml' ||
      path === 'word/people.xml' ||
      path === 'word/commentsExtended.xml' ||
      path === 'word/commentsIds.xml'
    ) {
      continue
    }

    const file = zip.file(path)
    if (!file) continue

    const xmlText = await file.async('string')
    const doc = parseXml(xmlText)
    let partModified = false

    const allEls = doc.getElementsByTagName('*')
    for (let i = 0; i < allEls.length; i++) {
      const el = allEls[i]
      const attrs = Array.from(el.attributes)

      for (const attr of attrs) {
        if (
          attr.localName === 'author' &&
          attr.namespaceURI === OOXML_NAMESPACES.w &&
          attr.value
        ) {
          const mapped = getMapped(attr.value)
          if (mapped) {
            noteAuthor(path, attr.value, mapped.label)
            attr.value = mapped.label
            partModified = true
          }
        }

        if (opts.removeDates) {
          if (
            attr.localName === 'date' &&
            attr.namespaceURI === OOXML_NAMESPACES.w
          ) {
            el.removeAttributeNode(attr)
            noteDate(path)
            partModified = true
          } else if (
            attr.localName === 'dateUtc' &&
            (attr.namespaceURI?.startsWith('http://schemas.microsoft.com/office/word/') ||
              attr.namespaceURI === OOXML_NAMESPACES.w16du ||
              attr.namespaceURI === OOXML_NAMESPACES.w16cex)
          ) {
            el.removeAttributeNode(attr)
            partModified = true
          }
        }
      }
    }

    if (partModified) {
      zip.file(path, serializeXml(doc))
      modifiedParts.push(path)
    }
  }

  // 3. Handle date removal in commentsExtended if opts.removeDates is true
  if (opts.removeDates) {
    for (const extendedPath of ['word/commentsExtended.xml', 'word/commentsIds.xml']) {
      const extFile = zip.file(extendedPath)
      if (extFile) {
        const xmlText = await extFile.async('string')
        const doc = parseXml(xmlText)
        let extModified = false

        const allEls = doc.getElementsByTagName('*')
        for (let i = 0; i < allEls.length; i++) {
          const el = allEls[i]
          const attrs = Array.from(el.attributes)
          for (const attr of attrs) {
            if (
              (attr.localName === 'dateUtc' || attr.localName === 'date') &&
              (attr.namespaceURI?.startsWith('http://schemas.microsoft.com/office/word/') ||
                attr.namespaceURI === OOXML_NAMESPACES.w ||
                attr.namespaceURI === OOXML_NAMESPACES.w16du ||
                attr.namespaceURI === OOXML_NAMESPACES.w16cex)
            ) {
              el.removeAttributeNode(attr)
              extModified = true
            }
          }
        }

        if (extModified) {
          zip.file(extendedPath, serializeXml(doc))
          modifiedParts.push(extendedPath)
        }
      }
    }
  }

  // 4. Process word/people.xml
  const peopleFile = zip.file('word/people.xml')
  if (peopleFile) {
    const xmlText = await peopleFile.async('string')
    const doc = parseXml(xmlText)
    let peopleModified = false

    const personEls = doc.getElementsByTagNameNS(OOXML_NAMESPACES.w15, 'person')
    for (let i = 0; i < personEls.length; i++) {
      const personEl = personEls[i]
      const author =
        personEl.getAttributeNS(OOXML_NAMESPACES.w15, 'author') ||
        personEl.getAttribute('author')

      if (author) {
        const mapped = getMapped(author)
        if (mapped) {
          note('docProps/', 'identity', 'replaced', author, mapped.label, 'danh sách người tham gia')
          if (personEl.hasAttributeNS(OOXML_NAMESPACES.w15, 'author')) {
            const attr = personEl.getAttributeNodeNS(OOXML_NAMESPACES.w15, 'author')
            if (attr) attr.value = mapped.label
          } else {
            personEl.setAttribute('author', mapped.label)
          }
          peopleModified = true
        }
      }

      const presenceEls = Array.from(
        personEl.getElementsByTagNameNS(OOXML_NAMESPACES.w15, 'presenceInfo')
      )
      for (const presence of presenceEls) {
        const userId =
          presence.getAttributeNS(OOXML_NAMESPACES.w15, 'userId') || presence.getAttribute('userId')
        if (userId) {
          note('docProps/', 'identity', 'removed', userId, '', 'mã tài khoản người tham gia')
        }
        personEl.removeChild(presence)
        peopleModified = true
      }
    }

    if (peopleModified) {
      zip.file('word/people.xml', serializeXml(doc))
      modifiedParts.push('word/people.xml')
    }
  }

  // 5. Process docProps/core.xml
  if (opts.scrubDocProps) {
    const coreFile = zip.file('docProps/core.xml')
    if (coreFile) {
      const xmlText = await coreFile.async('string')
      const doc = parseXml(xmlText)
      let coreModified = false

      const creatorEl = doc.getElementsByTagNameNS(OOXML_NAMESPACES.dc, 'creator')[0]
      if (creatorEl) {
        if (creatorEl.textContent?.trim()) {
          note('docProps/core.xml', 'metadata', 'replaced', creatorEl.textContent, 'Anonymized', 'người tạo')
        }
        creatorEl.textContent = 'Anonymized'
        coreModified = true
      }

      const modifiedByEl = doc.getElementsByTagNameNS(
        OOXML_NAMESPACES.coreProps,
        'lastModifiedBy'
      )[0]
      if (modifiedByEl) {
        if (modifiedByEl.textContent?.trim()) {
          note('docProps/core.xml', 'metadata', 'replaced', modifiedByEl.textContent, 'Anonymized', 'người sửa cuối')
        }
        modifiedByEl.textContent = 'Anonymized'
        coreModified = true
      }

      const lastPrintedEl = doc.getElementsByTagNameNS(
        OOXML_NAMESPACES.coreProps,
        'lastPrinted'
      )[0]
      if (lastPrintedEl && lastPrintedEl.parentNode) {
        note('docProps/core.xml', 'metadata', 'removed', lastPrintedEl.textContent || '', '', 'thời điểm in cuối')
        lastPrintedEl.parentNode.removeChild(lastPrintedEl)
        coreModified = true
      }

      if (coreModified) {
        zip.file('docProps/core.xml', serializeXml(doc))
        modifiedParts.push('docProps/core.xml')
      }
    }
  }

  // 6. Process docProps/app.xml
  if (opts.scrubDocProps) {
    const appFile = zip.file('docProps/app.xml')
    if (appFile) {
      const xmlText = await appFile.async('string')
      const doc = parseXml(xmlText)
      let appModified = false

      const appFields = { Company: 'công ty', Manager: 'người quản lý', HyperlinkBase: 'gốc liên kết' }
      for (const [tag, where] of Object.entries(appFields)) {
        const el = doc.getElementsByTagNameNS(OOXML_NAMESPACES.appProps, tag)[0]
        if (el) {
          if (el.textContent?.trim()) {
            note('docProps/app.xml', 'metadata', 'removed', el.textContent, '', where)
          }
          el.textContent = ''
          appModified = true
        }
      }

      const templateEl = doc.getElementsByTagNameNS(
        OOXML_NAMESPACES.appProps,
        'Template'
      )[0]
      if (templateEl) {
        const template = templateEl.textContent?.trim() || ''
        if (template && !/^Normal(\.dotm?)?$/i.test(template)) {
          note('docProps/app.xml', 'metadata', 'replaced', template, 'Normal.dotm', 'tên mẫu tài liệu')
        }
        templateEl.textContent = 'Normal.dotm'
        appModified = true
      }

      if (appModified) {
        zip.file('docProps/app.xml', serializeXml(doc))
        modifiedParts.push('docProps/app.xml')
      }
    }
  }

  // 6b. Ảnh thu nhỏ là hình chụp trang đầu của bản gốc: để lại thì mọi thứ vừa che vẫn đọc được
  if (opts.scrubDocProps) {
    const rootRelsFile = zip.file('_rels/.rels')
    if (rootRelsFile) {
      const doc = parseXml(await rootRelsFile.async('string'))
      const thumbnailRels = Array.from(
        doc.getElementsByTagNameNS(OOXML_NAMESPACES.rels, 'Relationship')
      ).filter((rel) => rel.getAttribute('Type')?.endsWith('/metadata/thumbnail'))
      for (const rel of thumbnailRels) {
        zip.remove((rel.getAttribute('Target') || '').replace(/^\//, ''))
        rel.parentNode?.removeChild(rel)
      }
      if (thumbnailRels.length > 0) {
        zip.file('_rels/.rels', serializeXml(doc))
        modifiedParts.push('_rels/.rels')
      }
    }
    for (const path of entries.filter((p) => p.startsWith('docProps/thumbnail'))) {
      zip.remove(path)
      note('docProps/', 'metadata', 'removed', 'Ảnh thu nhỏ trang đầu', '', 'ảnh thu nhỏ')
    }
  }

  // 7. Process docProps/custom.xml
  const customFile = zip.file('docProps/custom.xml')
  if (customFile) {
    const xmlText = await customFile.async('string')
    const doc = parseXml(xmlText)
    let customModified = false

    const noteProp = (prop: Element) =>
      note(
        'docProps/custom.xml',
        'metadata',
        'removed',
        `${prop.getAttribute('name') || ''}: ${prop.textContent?.trim() || ''}`,
        '',
        'thuộc tính tuỳ chỉnh'
      )

    if (opts.customPropsPolicy === 'remove-all') {
      Array.from(
        doc.getElementsByTagNameNS(OOXML_NAMESPACES.customProps, 'property')
      ).forEach(noteProp)
      const root = doc.documentElement
      while (root.firstChild) {
        root.removeChild(root.firstChild)
      }
      customModified = true
    } else if (opts.customPropsPolicy === 'keep-sensitivity-labels') {
      const propEls = Array.from(
        doc.getElementsByTagNameNS(OOXML_NAMESPACES.customProps, 'property')
      )
      for (const prop of propEls) {
        const name = prop.getAttribute('name') || ''
        if (!name.startsWith('MSIP_Label_')) {
          noteProp(prop)
          prop.parentNode?.removeChild(prop)
          customModified = true
        }
      }
    }

    if (customModified) {
      zip.file('docProps/custom.xml', serializeXml(doc))
      modifiedParts.push('docProps/custom.xml')
    }
  }

  // ==========================================
  // W-5a: Text replacement (entities + sensitive)
  // ==========================================

  // Determine which emails and phones are masked to update links/fields
  const isEmailMasked = (email: string): boolean => {
    if (!opts.maskKinds.email) return false
    const norm = email.trim().toLowerCase()
    return !opts.keepValues.includes(norm)
  }

  const isPhoneMasked = (phone: string): { masked: boolean; maskedValue: string } => {
    if (!opts.maskKinds.phone) return { masked: false, maskedValue: phone }
    const norm = normalizePhone(phone)
    if (!norm) return { masked: false, maskedValue: phone }
    if (opts.keepValues.includes(norm)) return { masked: false, maskedValue: phone }
    return { masked: true, maskedValue: maskPhone(norm) }
  }

  const rewriteFieldCode = (instr: string, path: string): string => {
    const where = 'mã trường'
    let next = instr
    if (/HYPERLINK/i.test(next)) {
      next = next.replace(/mailto:([^\s"]+)/i, (whole, email: string) => {
        if (!isEmailMasked(email)) return whole
        note(path, 'email', 'masked', email, 'masked@anonymized.invalid', where)
        return 'mailto:masked@anonymized.invalid'
      })
      next = next.replace(/tel:([^\s"]+)/i, (whole, phone: string) => {
        const { masked, maskedValue } = isPhoneMasked(phone)
        if (!masked) return whole
        note(path, 'phone', 'masked', phone, maskedValue, where)
        return `tel:${maskedValue}`
      })
    }
    for (const entity of opts.customEntities) {
      for (const val of entity.values) {
        if (!val) continue
        next = next.replace(new RegExp(escapeRegex(val), 'gi'), (found) => {
          note(path, entity.kind, 'replaced', found, entity.label, where)
          return entity.label
        })
      }
    }
    const kwRes = replaceKeywordsInString(next, opts.keywordRules)
    if (kwRes.count > 0) {
      note(path, 'keyword', 'replaced', next, kwRes.text, where)
      replacements.keywords += kwRes.count
      next = kwRes.text
    }
    return next
  }

  // 8. Run paragraph text replacement on all document text parts (document, header, footer, footnote, endnote, comments, etc.)
  for (const path of entries) {
    if (!path.startsWith('word/') || !path.endsWith('.xml') || path === 'word/people.xml') {
      continue
    }

    const file = zip.file(path)
    if (!file) continue

    const xmlText = await file.async('string')
    const doc = parseXml(xmlText)

    let docModified = false
    const locate = createParagraphLocator(path, doc)
    const textOpts = {
      customEntities: opts.customEntities,
      maskKinds: opts.maskKinds,
      keepValues: opts.keepValues,
      keywordRules: opts.keywordRules,
    }

    // W-13: Handle 'remove' mode for deleted text (Track Changes)
    if (opts.deletedTextMode === 'remove') {
      const delElements = Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'del'))
      for (const del of delElements) {
        // Do not touch w:del inside w:rPr or w:pPr (paragraph / run mark deletion indicators)
        let curr: Node | null = del.parentNode
        let isProtected = false
        while (curr && curr !== doc) {
          if (curr.nodeType === 1 /* Element */) {
            const el = curr as Element
            if (
              el.namespaceURI === OOXML_NAMESPACES.w &&
              (el.localName === 'rPr' || el.localName === 'pPr')
            ) {
              isProtected = true
              break
            }
          }
          curr = curr.parentNode
        }
        if (isProtected) continue

        // TODO(verify): w:moveFrom handling for moved text is not verified across Word versions, skipped per instruction

        const delTexts = del.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'delText')
        const delInstrs = del.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'delInstrText')
        if (delTexts.length > 0 || delInstrs.length > 0) {
          const runCount = del.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'r').length
          const textCount = delTexts.length + delInstrs.length
          replacements.deletedRunsRemoved += Math.max(1, runCount, textCount)
          const removedText = Array.from(delTexts)
            .map((el) => el.textContent || '')
            .join('')
          let paragraph: Element | null = del.parentElement
          while (paragraph && paragraph.localName !== 'p') paragraph = paragraph.parentElement
          if (removedText.trim() && !isFallbackCopy(del)) {
            history.push({
              rank: describePart(path).rank,
              entry: {
                category: 'deleted-text',
                method: 'removed',
                original: removedText.trim(),
                replacement: '',
                location: paragraph ? locate(paragraph) : describePart(path).label,
              },
            })
          }
          del.parentNode?.removeChild(del)
          docModified = true
        }
      }
    }

    if (
      replaceTextInXmlDocument(
        doc,
        { ...textOpts, deletedTextMode: opts.deletedTextMode },
        replacements,
        path,
        (entry) => history.push({ rank: describePart(path).rank, entry })
      )
    ) {
      docModified = true
    }

    // Chữ trong biểu đồ/SmartArt và chữ nằm trong thuộc tính (mô tả hình, ô nhập liệu, biến tài liệu…)
    for (const nodes of collectDrawingTextGroups(doc)) {
      if (replaceNodeListText(nodes, textOpts, replacements, recorderAt(path))) docModified = true
    }
    for (const slot of collectHiddenAttributes(doc)) {
      const next = replaceInString(
        slot.text,
        textOpts,
        replacements,
        slot.duplicate ? undefined : recorderAt(path, slot.where)
      )
      if (next !== slot.text) {
        slot.write(next)
        docModified = true
      }
    }

    // Also replace HYPERLINK field codes in w:instrText, w:delInstrText, and w:fldSimple
    for (const el of Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'fldSimple'))) {
      const instr = el.getAttributeNS(OOXML_NAMESPACES.w, 'instr') || ''
      const next = rewriteFieldCode(instr, path)
      if (next !== instr) {
        el.setAttributeNS(OOXML_NAMESPACES.w, 'instr', next)
        docModified = true
      }
    }
    for (const el of [
      ...Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'instrText')),
      ...(opts.deletedTextMode !== 'keep'
        ? Array.from(doc.getElementsByTagNameNS(OOXML_NAMESPACES.w, 'delInstrText'))
        : []),
    ]) {
      const instr = el.textContent || ''
      const next = rewriteFieldCode(instr, path)
      if (next !== instr) {
        el.textContent = next
        docModified = true
      }
    }

    if (docModified) {
      zip.file(path, serializeXml(doc))
      if (!modifiedParts.includes(path)) {
        modifiedParts.push(path)
      }
    }
  }

  // 9. Process links in ALL .rels files EXCEPT comments.xml.rels (comments mentions handled in step 1)
  for (const path of entries) {
    if (!path.endsWith('.rels')) continue
    if (path === 'word/_rels/comments.xml.rels') continue

    const file = zip.file(path)
    if (!file) continue

    const xmlText = await file.async('string')
    const doc = parseXml(xmlText)
    let relsModified = false

    const relEls = doc.getElementsByTagNameNS(OOXML_NAMESPACES.rels, 'Relationship')
    for (let i = 0; i < relEls.length; i++) {
      const rel = relEls[i]
      const target = rel.getAttribute('Target') || ''

      if (target.toLowerCase().startsWith('mailto:')) {
        const rawEmail = target.slice('mailto:'.length).trim()
        if (
          !rawEmail.toLowerCase().endsWith('@anonymized.invalid') &&
          isEmailMasked(rawEmail)
        ) {
          rel.setAttribute('Target', 'mailto:masked@anonymized.invalid')
          note(path, 'email', 'masked', rawEmail, 'masked@anonymized.invalid')
          relsModified = true
        }
      } else if (target.toLowerCase().startsWith('tel:')) {
        const rawPhone = target.slice('tel:'.length).trim()
        const { masked, maskedValue } = isPhoneMasked(rawPhone)
        if (masked) {
          rel.setAttribute('Target', `tel:${maskedValue}`)
          note(path, 'phone', 'masked', rawPhone, maskedValue)
          relsModified = true
        }
      }
    }

    if (relsModified) {
      zip.file(path, serializeXml(doc))
      if (!modifiedParts.includes(path)) {
        modifiedParts.push(path)
      }
    }
  }

  // 10. Replace entities and keywords in docProps metadata (core.xml, app.xml, custom.xml)
  for (const metaPath of ['docProps/core.xml', 'docProps/app.xml', 'docProps/custom.xml']) {
    const file = zip.file(metaPath)
    if (!file) continue

    const xmlText = await file.async('string')
    const doc = parseXml(xmlText)

    // custom.xml giữ nhãn bảo mật MSIP dạng GUID nên không dò số/email ở đó, chỉ thay tên và từ khoá
    const metaOpts = {
      customEntities: opts.customEntities,
      keywordRules: opts.keywordRules,
      keepValues: opts.keepValues,
      maskKinds: metaPath === 'docProps/custom.xml' ? {} : opts.maskKinds,
    }
    let metaModified = false
    for (const node of collectTextNodes(doc.documentElement)) {
      const text = node.textContent || ''
      const next = replaceInString(text, metaOpts, replacements, recorderAt(metaPath))
      if (next !== text) {
        node.textContent = next
        metaModified = true
      }
    }
    if (metaModified) {
      zip.file(metaPath, serializeXml(doc))
      if (!modifiedParts.includes(metaPath)) {
        modifiedParts.push(metaPath)
      }
    }
  }

  // 11. customXml: Word lấy dữ liệu ở đây điền lại vào ô nhập liệu khi mở file, để sót là tên thật hiện trở lại
  for (const path of entries.filter(isCustomXmlItem)) {
    const file = zip.file(path)
    if (!file) continue
    let doc: Document
    try {
      doc = parseXml(await readXmlText(file))
    } catch {
      warnings.push(`Không đọc được '${path}' nên phần này chưa được ẩn danh. Cần kiểm tra thủ công.`)
      continue
    }
    let itemModified = false
    const itemOpts = {
      customEntities: opts.customEntities,
      maskKinds: opts.maskKinds,
      keepValues: opts.keepValues,
      keywordRules: opts.keywordRules,
    }
    for (const slot of collectCustomXmlSlots(doc)) {
      const next = replaceInString(slot.text, itemOpts, replacements, recorderAt(path))
      if (next !== slot.text) {
        slot.write(next)
        itemModified = true
      }
    }
    if (itemModified) {
      zip.file(path, serializeXml(doc))
      modifiedParts.push(path)
    }
  }

  for (const hit of authorHits.values()) {
    note(hit.path, 'identity', 'replaced', hit.author, hit.label, `tên tác giả (${hit.count} chỗ)`)
  }
  for (const [path, count] of dateHits) {
    note(path, 'date', 'removed', '', '', `${count} mốc thời gian`)
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: {
      level: 6,
    },
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  })

  return {
    blob,
    report: {
      identities: inspection.identities,
      mapping,
      modifiedParts,
      warnings,
      replacements,
      history: history
        .sort((a, b) => a.rank - b.rank)
        .map(({ entry }, i) => ({ seq: i + 1, ...entry })),
    },
  }
}
