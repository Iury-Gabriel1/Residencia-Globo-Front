import { useLayoutEffect, useRef } from 'react'

type Format = 'highlight' | 'covered'
type ScriptTextProps = { html?: string; text: string; className?: string; spokenWords?: number }
type ScriptEditorProps = {
  label: string
  html?: string
  text: string
  onChange: (html: string, text: string) => void
  onClearPage?: () => void
  onClearStory?: () => void
  onClearRundown?: () => void
  onBeforeClearSelection?: () => void
  onUndo?: () => void
  onRedo?: () => void
}

const allowedTags = new Set(['BR', 'DIV', 'EM', 'I', 'MARK', 'P', 'SPAN', 'STRONG', 'U', 'B'])

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]!)
}

export function sanitizeScriptHtml(value: string) {
  const parsed = new DOMParser().parseFromString(value, 'text/html')

  function serialize(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? '')
    if (!(node instanceof Element)) return ''
    const children = Array.from(node.childNodes, serialize).join('')
    if (!allowedTags.has(node.tagName)) return children
    if (node.tagName === 'BR') return '<br>'
    if (node.tagName === 'U' && node.getAttribute('data-kind') === 'covered') {
      return `<u data-kind="covered">${children}</u>`
    }
    if (node.tagName === 'SPAN' && node.getAttribute('data-kind') === 'improvisation') {
      const eventId = node.getAttribute('data-event-id')
      const safeEventId = /^[0-9]+$/.test(eventId ?? '') ? eventId : ''
      return `<span class="improvisation-annotation" data-kind="improvisation" data-event-id="${safeEventId}" aria-label="Improviso anotado"></span>`
    }
    return `<${node.tagName.toLowerCase()}>${children}</${node.tagName.toLowerCase()}>`
  }

  return Array.from(parsed.body.childNodes, serialize).join('')
}

export function scriptTextFromHtml(value: string) {
  const parsed = new DOMParser().parseFromString(value, 'text/html')
  const blockTags = new Set(['DIV', 'P'])

  function text(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof Element)) return ''
    if (node.tagName === 'BR') return '\n'
    const contents = Array.from(node.childNodes, text).join('')
    return blockTags.has(node.tagName) ? `${contents}\n` : contents
  }

  return Array.from(parsed.body.childNodes, text).join('').replace(/\n+$/, '')
}

export function countScriptWords(value: string) {
  return value.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0
}

function markSpokenPrefix(html: string, wordCount: number) {
  let remaining = Math.max(0, Math.floor(wordCount))
  if (!remaining) return html

  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const walker = document.createTreeWalker(parsed.body, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text)

  for (const textNode of textNodes) {
    const value = textNode.textContent ?? ''
    const matches = Array.from(value.matchAll(/[\p{L}\p{N}_]+/gu))
    if (!matches.length) continue

    const fragment = document.createDocumentFragment()
    let offset = 0
    for (const match of matches) {
      if (remaining === 0) break
      const start = match.index ?? 0
      const token = match[0]
      if (start > offset) fragment.append(value.slice(offset, start))
      const marker = document.createElement('mark')
      marker.dataset.kind = 'spoken-progress'
      marker.textContent = token
      fragment.append(marker)
      offset = start + token.length
      remaining -= 1
    }
    if (offset < value.length) fragment.append(value.slice(offset))
    textNode.parentNode?.replaceChild(fragment, textNode)
    if (remaining === 0) break
  }
  return parsed.body.innerHTML
}

function unwrapNode(node: Element) {
  const parent = node.parentNode
  if (!parent) return
  while (node.firstChild) parent.insertBefore(node.firstChild, node)
  parent.removeChild(node)
}

export function clearScriptMarkings(html: string) {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const markings = Array.from(parsed.body.querySelectorAll('mark, u[data-kind="covered"]'))
  for (const marking of markings.reverse()) unwrapNode(marking)
  return sanitizeScriptHtml(parsed.body.innerHTML)
}

export function ScriptText({ html, text, className, spokenWords = 0 }: ScriptTextProps) {
  const safeHtml = sanitizeScriptHtml(html ?? escapeHtml(text).replace(/\n/g, '<br>'))
  const renderedHtml = markSpokenPrefix(safeHtml, spokenWords)
  return <div className={className} dangerouslySetInnerHTML={{ __html: renderedHtml }} />
}

export function ScriptEditor({ label, html, text, onChange, onClearPage, onClearStory, onClearRundown, onBeforeClearSelection, onUndo, onRedo }: ScriptEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null)
  const safeHtml = sanitizeScriptHtml(html ?? escapeHtml(text).replace(/\n/g, '<br>'))

  useLayoutEffect(() => {
    const editor = editorRef.current
    if (editor && document.activeElement !== editor && editor.innerHTML !== safeHtml) {
      editor.innerHTML = safeHtml
    }
  }, [safeHtml])

  function publishChange() {
    const editor = editorRef.current
    if (!editor) return
    const sanitized = sanitizeScriptHtml(editor.innerHTML)
    if (editor.innerHTML !== sanitized) editor.innerHTML = sanitized
    onChange(sanitized, scriptTextFromHtml(sanitized))
  }

  function clearSelectedMarkings() {
    const editor = editorRef.current
    const selection = window.getSelection()
    if (!editor || !selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!editor.contains(range.commonAncestorContainer)) return
    onBeforeClearSelection?.()
    const fragment = range.extractContents()
    const fragmentRoot = document.createElement('div')
    fragmentRoot.append(fragment)
    const fragmentMarkings = Array.from(fragmentRoot.querySelectorAll('mark, u[data-kind="covered"]'))
    for (const marking of fragmentMarkings.reverse()) unwrapNode(marking)
    range.insertNode(fragmentRoot)
    while (fragmentRoot.firstChild) fragmentRoot.parentNode?.insertBefore(fragmentRoot.firstChild, fragmentRoot)
    fragmentRoot.remove()
    selection.removeAllRanges()
    selection.addRange(range)
    publishChange()
  }

  function applyFormat(format: Format) {
    const editor = editorRef.current
    const selection = window.getSelection()
    if (!editor || !selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!editor.contains(range.commonAncestorContainer)) return

    const wrapper = document.createElement(format === 'highlight' ? 'mark' : 'u')
    if (format === 'covered') wrapper.dataset.kind = 'covered'
    wrapper.append(range.extractContents())
    range.insertNode(wrapper)
    selection.removeAllRanges()
    const selected = document.createRange()
    selected.selectNodeContents(wrapper)
    selection.addRange(selected)
    publishChange()
  }

  return <section className="script-editor-field">
    <label>{label}</label>
    <div className="format-toolbar" role="toolbar" aria-label={`Formatação de ${label}`}>
      <button type="button" className="secondary small" onMouseDown={event => event.preventDefault()} onClick={() => applyFormat('highlight')}>Marca-texto</button>
      <button type="button" className="secondary small" onMouseDown={event => event.preventDefault()} onClick={() => applyFormat('covered')}>Sublinhar nota coberta</button>
      <details className="clear-markings-menu">
        <summary className="secondary small" onMouseDown={event => event.preventDefault()}>Limpar marcações</summary>
        <div className="clear-markings-options" role="menu">
          <button type="button" role="menuitem" onMouseDown={event => event.preventDefault()} onClick={clearSelectedMarkings}>Trecho selecionado</button>
          {onClearPage && <button type="button" role="menuitem" onMouseDown={event => event.preventDefault()} onClick={onClearPage}>Esta página</button>}
          {onClearStory && <button type="button" role="menuitem" onMouseDown={event => event.preventDefault()} onClick={onClearStory}>Esta matéria</button>}
          {onClearRundown && <button type="button" role="menuitem" onMouseDown={event => event.preventDefault()} onClick={onClearRundown}>Todo o roteiro</button>}
        </div>
      </details>
      {onUndo && <button type="button" className="secondary small" onMouseDown={event => event.preventDefault()} onClick={onUndo}>Desfazer limpeza</button>}
      {onRedo && <button type="button" className="secondary small" onMouseDown={event => event.preventDefault()} onClick={onRedo}>Refazer limpeza</button>}
    </div>
    <div
      ref={editorRef}
      className="script-editor"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      onInput={publishChange}
      onBlur={() => {
        const editor = editorRef.current
        if (editor && editor.innerHTML !== safeHtml) editor.innerHTML = safeHtml
      }}
    />
  </section>
}
