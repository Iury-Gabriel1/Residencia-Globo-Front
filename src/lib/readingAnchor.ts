export type ReadingAxis = 'vertical' | 'horizontal'

export type ReadingAnchor = {
  storyId: string
  pageId: string
  blockId: string
  wordIndex: number
  axis: ReadingAxis
}

export type AnchorBlock = {
  id: string
  start: number
  size: number
  text: string
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}

function metrics(container: HTMLElement, axis: ReadingAxis) {
  return axis === 'horizontal'
    ? {
        scroll: container.scrollLeft,
        viewport: container.clientWidth,
        total: container.scrollWidth,
        maximum: Math.max(0, container.scrollWidth - container.clientWidth)
      }
    : {
        scroll: container.scrollTop,
        viewport: container.clientHeight,
        total: container.scrollHeight,
        maximum: Math.max(0, container.scrollHeight - container.clientHeight)
      }
}

/** Índice da palavra que contém um deslocamento em caracteres. */
export function wordIndexAtOffset(text: string, offset: number) {
  const words = Array.from(text.matchAll(/\S+/g))
  if (words.length === 0) return 0
  if (offset <= 0) return 1

  for (let index = 0; index < words.length; index++) {
    const match = words[index]
    const end = (match.index ?? 0) + match[0].length
    if (offset <= end) return index + 1
  }
  return words.length
}

export function wordCount(text: string) {
  return (text.match(/\S+/g) ?? []).length
}

export function anchorMatches(
  anchor: ReadingAnchor | null,
  storyId: string,
  pageId: string
): anchor is ReadingAnchor {
  return Boolean(anchor && anchor.storyId === storyId && anchor.pageId === pageId)
}

export function readAnchorBlocks(container: HTMLElement, axis: ReadingAxis = 'vertical'): AnchorBlock[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-read-block]')).map(element => ({
    id: element.dataset.readBlock ?? '',
    start: axis === 'horizontal' ? element.offsetLeft : element.offsetTop,
    size: axis === 'horizontal' ? element.offsetWidth : element.offsetHeight,
    text: element.innerText || element.textContent || ''
  }))
}

/** Captura bloco e palavra na linha de foco, sem depender de scrollTop absoluto. */
export function captureReadingAnchor(
  container: HTMLElement,
  storyId: string,
  pageId: string,
  axis: ReadingAxis = 'vertical'
): ReadingAnchor | null {
  const blocks = readAnchorBlocks(container, axis)
  if (blocks.length === 0) return null

  const { scroll, viewport } = metrics(container, axis)
  const focusLine = scroll + viewport * 0.28
  const block = blocks.find(item => item.start <= focusLine && item.start + item.size >= focusLine)
    ?? blocks[blocks.length - 1]

  const localOffset = clamp(
    ((focusLine - block.start) / Math.max(1, block.size)) * block.text.length,
    0,
    block.text.length
  )
  return {
    storyId,
    pageId,
    blockId: block.id,
    wordIndex: wordIndexAtOffset(block.text, localOffset),
    axis
  }
}

/**
 * Restaura a leitura por matéria, página, bloco e palavra após uma edição do operador.
 * O eixo atual da tela tem prioridade sobre o eixo gravado na âncora: quando o
 * apresentador troca vertical/horizontal, a posição antiga não deve forçar o
 * eixo anterior nem deixar a leitura presa no eixo errado.
 */
export function restoreReadingScroll(
  container: HTMLElement,
  anchor: ReadingAnchor,
  storyId: string,
  pageId: string,
  axis: ReadingAxis = anchor.axis ?? 'vertical'
) {
  if (!anchorMatches(anchor, storyId, pageId)) return false
  const blocks = readAnchorBlocks(container, axis)
  const block = blocks.find(item => item.id === anchor.blockId)
  if (!block) return false

  const { viewport, maximum } = metrics(container, axis)
  const words = wordCount(block.text)
  const ratio = words ? clamp(anchor.wordIndex / words, 0, 1) : 0
  const target = block.start + ratio * block.size - viewport * 0.28
  const position = clamp(target, 0, maximum)
  if (axis === 'horizontal') container.scrollLeft = position
  else container.scrollTop = position
  return true
}
