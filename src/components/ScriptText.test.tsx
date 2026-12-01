import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { sanitizeScriptHtml, ScriptText } from './ScriptText'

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

  it('renderiza texto simples sem interpretar HTML', () => {
    const { container } = render(<ScriptText text={'Linha 1\n<script>alert(1)</script>'} />)

    expect(screen.getByText(/Linha 1/)).toBeTruthy()
    expect(container.querySelector('script')).toBeNull()
    expect(container.innerHTML).not.toMatch(/<script/i)
  })
})
