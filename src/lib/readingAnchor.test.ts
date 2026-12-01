import { describe, expect, it } from 'vitest'
import {
  anchorMatches,
  captureReadingAnchor,
  restoreReadingScroll,
  wordCount,
  wordIndexAtOffset
} from './readingAnchor'

function block(
  id: string,
  text: string,
  offsetTop: number,
  offsetHeight: number,
  horizontal: { offsetLeft: number; offsetWidth: number } | null = null
) {
  const element = document.createElement('div')
  element.dataset.readBlock = id
  element.textContent = text
  Object.defineProperty(element, 'offsetTop', { configurable: true, value: offsetTop })
  Object.defineProperty(element, 'offsetHeight', { configurable: true, value: offsetHeight })
  if (horizontal) {
    Object.defineProperty(element, 'offsetLeft', { configurable: true, value: horizontal.offsetLeft })
    Object.defineProperty(element, 'offsetWidth', { configurable: true, value: horizontal.offsetWidth })
  }
  return element
}

describe('referência estável de leitura', () => {
  it('identifica a palavra por deslocamento textual', () => {
    expect(wordIndexAtOffset('um dois três', 0)).toBe(1)
    expect(wordIndexAtOffset('um dois três', 5)).toBe(2)
    expect(wordIndexAtOffset('um dois três', 99)).toBe(3)
    expect(wordCount('um  dois\ntrês')).toBe(3)
  })

  it('captura bloco e palavra na linha de leitura', () => {
    const container = document.createElement('div')
    container.append(
      block('title', 'Primeira matéria', 0, 100),
      block('body', 'Boa noite. Esta é a leitura atual do apresentador.', 100, 400)
    )
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 })
    container.scrollTop = 260

    const anchor = captureReadingAnchor(container, 'materia-1', 'pagina-1')

    expect(anchor).toEqual({
      storyId: 'materia-1',
      pageId: 'pagina-1',
      blockId: 'body',
      wordIndex: expect.any(Number),
      axis: 'vertical'
    })
    expect(anchor?.wordIndex).toBeGreaterThan(1)
    expect(anchorMatches(anchor, 'materia-1', 'pagina-1')).toBe(true)
    expect(anchorMatches(anchor, 'materia-2', 'pagina-1')).toBe(false)
  })

  it('restaura a posição pelo bloco estável mesmo após mudança de altura', () => {
    const container = document.createElement('div')
    container.append(
      block('title', 'Primeira matéria', 0, 160),
      block('body', 'Boa noite. Esta é a leitura atual do apresentador.', 160, 700)
    )
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 1100 })

    const restored = restoreReadingScroll(container, {
      storyId: 'materia-1',
      pageId: 'pagina-1',
      blockId: 'body',
      wordIndex: 5,
      axis: 'vertical'
    }, 'materia-1', 'pagina-1')

    expect(restored).toBe(true)
    expect(container.scrollTop).toBeGreaterThan(0)
    expect(container.scrollTop).toBeLessThanOrEqual(700)
    expect(restoreReadingScroll(container, {
      storyId: 'outra',
      pageId: 'pagina-1',
      blockId: 'body',
      wordIndex: 5,
      axis: 'vertical'
    }, 'materia-1', 'pagina-1')).toBe(false)
  })

  it('captura e restaura a leitura horizontal pelo bloco e palavra', () => {
    const container = document.createElement('div')
    container.append(
      block('title', 'Primeira matéria', 0, 100, { offsetLeft: 0, offsetWidth: 300 }),
      block('body', 'Boa noite. Esta é a leitura horizontal do apresentador.', 0, 100, {
        offsetLeft: 300,
        offsetWidth: 1400
      })
    )
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(container, 'scrollWidth', { configurable: true, value: 1800 })
    container.scrollLeft = 600

    const anchor = captureReadingAnchor(container, 'materia-1', 'pagina-1', 'horizontal')
    expect(anchor?.axis).toBe('horizontal')
    expect(anchor?.blockId).toBe('body')

    const edited = document.createElement('div')
    edited.append(
      block('title', 'Primeira matéria', 0, 100, { offsetLeft: 0, offsetWidth: 300 }),
      block('body', 'Boa noite. Texto novo acrescentado pelo operador antes da leitura horizontal.', 0, 100, {
        offsetLeft: 300,
        offsetWidth: 1800
      })
    )
    Object.defineProperty(edited, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(edited, 'scrollWidth', { configurable: true, value: 2200 })

    expect(restoreReadingScroll(edited, anchor!, 'materia-1', 'pagina-1')).toBe(true)
    expect(edited.scrollLeft).toBeGreaterThan(0)
    expect(edited.scrollLeft).toBeLessThan(1200)
  })

  it('restaura no eixo atual mesmo quando a âncora foi capturada no eixo oposto', () => {
    const container = document.createElement('div')
    container.append(
      block('body', 'Boa noite. Texto restaurado após troca de orientação.', 0, 100, {
        offsetLeft: 300,
        offsetWidth: 1400
      })
    )
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(container, 'scrollWidth', { configurable: true, value: 1800 })
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 100 })

    const restored = restoreReadingScroll(container, {
      storyId: 'materia-1',
      pageId: 'pagina-1',
      blockId: 'body',
      wordIndex: 5,
      axis: 'vertical'
    }, 'materia-1', 'pagina-1', 'horizontal')

    expect(restored).toBe(true)
    expect(container.scrollLeft).toBeGreaterThan(0)
    expect(container.scrollTop).toBe(0)
  })
})
