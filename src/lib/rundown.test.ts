import { describe, expect, it } from 'vitest'
import stories from '../data/stories.json'
import { parseRundownJson } from './rundown'

describe('parseRundownJson', () => {
  it('aceita o espelho real em formato de array', () => {
    const parsed = parseRundownJson(stories)
    expect(parsed).toHaveLength(stories.length)
    expect(parsed[0].pages.length).toBeGreaterThan(0)
    expect(parsed[0].pages[0].keywords).toEqual(stories[0].pages[0].keywords)
  })

  it('aceita o espelho envolvido em { stories }', () => {
    const parsed = parseRundownJson({ stories })
    expect(parsed.map(story => story.code)).toEqual(stories.map(story => story.code))
  })

  it('rejeita lista vazia', () => {
    expect(() => parseRundownJson([])).toThrow('lista não vazia')
  })

  it('rejeita categoria desconhecida', () => {
    const invalid = structuredClone(stories) as unknown as Record<string, unknown>[]
    invalid[0].category = 'Categoria inexistente'
    expect(() => parseRundownJson(invalid)).toThrow('categoria ou orientação inválida')
  })

  it('rejeita página sem campos obrigatórios', () => {
    const invalid = structuredClone(stories) as unknown as Array<Record<string, unknown> & { pages: Record<string, unknown>[] }>
    delete invalid[0].pages[0].text
    expect(() => parseRundownJson(invalid)).toThrow('dados incompletos ou inválidos')
  })
})
