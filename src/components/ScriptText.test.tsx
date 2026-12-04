import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { clearScriptMarkings, sanitizeScriptHtml, scriptTextFromHtml, ScriptText } from './ScriptText'

describe('sanitização do roteiro', () => {
  it('remove marcação perigosa e preserva apenas formatação editorial', () => {
    const html = [
      '<p>Chamada <script>window.__x = 1</script>',
      '<img src=x onerror="window.__y=1">',
      '<a href="javascript:alert(1)">link</a>',
      '<mark>destaque</mark> e <u data-kind="covered">nota coberta</u></p>'
    ].join('')

    const safe = sanitizeScriptHtml(html)

    expect(safe).not.toMatch(/<script|onerror|href=|javascript:|<img|<a\b/i)
    expect(safe).toContain('<mark>destaque</mark>')
    expect(safe).toContain('<u data-kind="covered">nota coberta</u>')
  })

  it('limpa marcações sem apagar texto ou formatações legítimas', () => {
    const html = '<p>Texto <mark>destaque</mark> <strong>forte</strong> <u data-kind="covered">nota</u> final.</p>'
    const cleaned = clearScriptMarkings(html)

    expect(cleaned).not.toContain('<mark')
    expect(cleaned).not.toContain('data-kind="covered"')
    expect(cleaned).toContain('<strong>forte</strong>')
    expect(scriptTextFromHtml(cleaned)).toBe('Texto destaque forte nota final.')
  })

  it('renderiza texto simples sem interpretar HTML', () => {
    const { container } = render(<ScriptText text={'Linha 1\n<script>alert(1)</script>'} />)

    expect(screen.getByText(/Linha 1/)).toBeTruthy()
    expect(container.querySelector('script')).toBeNull()
    expect(container.innerHTML).not.toMatch(/<script/i)
  })

  it('marca exatamente o prefixo de palavras confirmado pela transcrição', () => {
    const { container } = render(
      <ScriptText text="A prefeitura abriu novas unidades." spokenWords={2} />
    )

    expect(
      Array.from(container.querySelectorAll('mark[data-kind="spoken-progress"]'), marker => marker.textContent)
    ).toEqual(['A', 'prefeitura'])
    expect(container.textContent).toBe('A prefeitura abriu novas unidades.')
  })
})
