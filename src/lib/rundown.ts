import type { Story } from '../types/script'

export const categories: Story['category'][] = [
  'Cidade',
  'Previsão do tempo',
  'Economia',
  'Política',
  'Cultura',
  'Notícia séria',
  'Falecimento',
  'Conteúdo leve'
]

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Valida a estrutura do espelho importado antes de compartilhá-lo com a sessão. */
export function parseRundownJson(value: unknown): Story[] {
  const stories = Array.isArray(value) ? value : isRecord(value) ? value.stories : undefined
  if (!Array.isArray(stories) || stories.length === 0) {
    throw new Error('O arquivo precisa conter uma lista não vazia de matérias.')
  }

  for (const [storyIndex, item] of stories.entries()) {
    if (
      !isRecord(item) ||
      !['id', 'code', 'headline', 'category', 'tone'].every(key => typeof item[key] === 'string')
    ) {
      throw new Error(`Matéria ${storyIndex + 1}: campos id, code, headline, category e tone são obrigatórios.`)
    }
    if (!categories.includes(item.category as Story['category']) || typeof item.guidance !== 'string') {
      throw new Error(`Matéria ${storyIndex + 1}: categoria ou orientação inválida.`)
    }
    if (!Array.isArray(item.pages) || item.pages.length === 0) {
      throw new Error(`Matéria ${storyIndex + 1}: inclua ao menos uma página.`)
    }
    for (const [pageIndex, page] of item.pages.entries()) {
      if (
        !isRecord(page) ||
        !['id', 'title', 'label', 'text'].every(key => typeof page[key] === 'string') ||
        !Array.isArray(page.keywords) ||
        !page.keywords.every(keyword => typeof keyword === 'string') ||
        (page.secondary !== undefined && typeof page.secondary !== 'string')
      ) {
        throw new Error(`Matéria ${storyIndex + 1}, página ${pageIndex + 1}: dados incompletos ou inválidos.`)
      }
    }
  }
  return stories as Story[]
}
