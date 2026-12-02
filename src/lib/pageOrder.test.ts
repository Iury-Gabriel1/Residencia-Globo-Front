import { describe, expect, it } from 'vitest'
import type { Page, Story } from '../types/script'
import { findPageIndexById, movePage, moveStory, reorderStoriesPages, reorderStoryPages } from './pageOrder'

function page(id: string, title: string): Page {
  return { id, title, label: title, text: title, keywords: [] }
}

const story: Story = {
  id: 's1',
  code: 'A01',
  headline: 'Matéria',
  category: 'Cidade',
  tone: 'Informativo',
  guidance: '',
  pages: [page('p1', 'Primeira'), page('p2', 'Segunda'), page('p3', 'Terceira')]
}

describe('reordenação de páginas com página ancorada', () => {
  it('move uma matéria inteira preservando páginas e IDs', () => {
    const other: Story = { ...story, id: 's2', code: 'A02', pages: [page('q1', 'Outra')] }
    const moved = moveStory([story, other], 0, 1)
    expect(moved.map(item => item.id)).toEqual(['s2', 's1'])
    expect(moved[1].pages.map(item => item.id)).toEqual(['p1', 'p2', 'p3'])
  })
  it('move a página mantendo os ids estáveis', () => {
    const moved = movePage(story.pages, 0, 2)
    expect(moved.map(item => item.id)).toEqual(['p2', 'p3', 'p1'])
    expect(moved[2]).toBe(story.pages[0])
    expect(movePage(story.pages, 2, 2)).toBe(story.pages)
    expect(movePage(story.pages, -1, 2)).toBe(story.pages)
  })

  it('recalcula o índice da página que estava sendo lida pelo id', () => {
    const result = reorderStoryPages(story, 2, 0, 'p1')
    expect(result.pages.map(item => item.id)).toEqual(['p3', 'p1', 'p2'])
    expect(result.pageIndex).toBe(1)
    expect(result.story.pages).toBe(result.pages)
  })

  it('preserva o índice da página ancorada quando outra página é movida', () => {
    const result = reorderStoryPages(story, 0, 2, 'p1')
    expect(result.pages.map(item => item.id)).toEqual(['p2', 'p3', 'p1'])
    expect(result.pageIndex).toBe(2)
    expect(findPageIndexById(result.pages, 'p1')).toBe(2)
  })

  it('atualiza somente a matéria reordenada dentro do espelho', () => {
    const other: Story = { ...story, id: 's2', pages: [page('q1', 'Outra')] }
    const result = reorderStoriesPages([story, other], 0, 0, 1, 'p1')
    expect(result.stories[0].pages.map(item => item.id)).toEqual(['p2', 'p1', 'p3'])
    expect(result.stories[1]).toBe(other)
    expect(result.pageIndex).toBe(1)
  })
})
