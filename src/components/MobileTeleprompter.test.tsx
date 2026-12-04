import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileTeleprompter } from './MobileTeleprompter'
import type { Page, Story } from '../types/script'

const page: Page = {
  id: 'p1',
  title: 'Abertura',
  label: 'Bloco A',
  text: 'Boa noite. Esta é a primeira matéria do teleprompter.',
  bodyHtml: '<p>Boa noite. <mark>Esta é</mark> a <u data-kind="covered">nota coberta</u> do teleprompter.</p>',
  keywords: ['economia', 'jornal']
}

const story: Story = {
  id: 's1',
  code: 'EC1',
  headline: 'Primeira matéria',
  category: 'Economia',
  tone: 'Objetivo',
  guidance: 'Manter ritmo estável.',
  alertLevel: 'attention',
  pages: [page]
}

function renderPresenter(overrides: Partial<Parameters<typeof MobileTeleprompter>[0]> = {}) {
  const callbacks = {
    onToggleReading: vi.fn(),
    onPreviousPage: vi.fn(),
    onNextPage: vi.fn(),
    onMoveReadingPoint: vi.fn(),
    onFontSize: vi.fn(),
    onSpeed: vi.fn(),
    onScrollPosition: vi.fn(),
    onStartLiveTranscription: vi.fn(),
    onPauseLiveTranscription: vi.fn(),
    onResumeLiveTranscription: vi.fn(),
    onStopLiveTranscription: vi.fn(),
    onResumeAiFollow: vi.fn()
  }
  const view = render(<MobileTeleprompter
    revision={1}
    story={story}
    page={page}
    pageIndex={0}
    globalPage={1}
    totalPages={1}
    progressPercent={35}
    scrollPosition={0.2}
    fontSize={36}
    speed={1}
    paused={true}
    operatorOverride={false}
    speechMetrics={null}
    speechAssessment={{ message: 'Correspondência confiável com o roteiro.', kind: 'match' }}
    liveTranscript="A prefeitura anunciou novidades."
    liveFollowLabel="Acompanhamento ativo · ouvindo"
    {...callbacks}
    {...overrides}
  />)
  return { ...view, ...callbacks }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('teleprompter mobile do apresentador', () => {
  it('mostra classificação editorial, fala reconhecida e texto formatado', () => {
    renderPresenter()

    expect(screen.getByTestId('mobile-teleprompter')).toBeTruthy()
    expect(screen.getByLabelText('Dicta')).toBeTruthy()
    expect(screen.getByText('Primeira matéria')).toBeTruthy()
    expect(screen.getByText(/Bloco A · página 1\/1/)).toBeTruthy()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('35')
    expect(screen.getByText('nota coberta')).toBeTruthy()
    expect(document.querySelector('u[data-kind="covered"]')).not.toBeNull()
    expect(document.querySelector('mark')).not.toBeNull()
    expect(screen.getByLabelText('Classificação editorial').textContent).toContain('Economia')
    expect(screen.getByLabelText('Classificação editorial').textContent).toContain('Tom: Objetivo')
    expect(screen.getByLabelText('Classificação editorial').textContent).toContain('Atenção editorial')
    expect(screen.getByText('Manter ritmo estável.')).toBeTruthy()
    expect(screen.getByLabelText('Acompanhamento de fala').textContent).toContain('A prefeitura anunciou novidades.')
    expect(screen.getByText('Correspondência confiável com o roteiro.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Iniciar acompanhamento' })).toBeTruthy()

    expect(screen.queryByLabelText('Seleção do roteiro')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByText(/sessão/i)).toBeNull()
    expect(screen.queryByText('Sincronizado')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Abrir painel do operador' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Página anterior' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Navegação principal' })).toBeNull()
  })

  it('expõe retomada da IA sob controle manual e encaminha controles do microfone', () => {
    const handlers = renderPresenter({
      operatorOverride: true,
      livePaused: true,
      resumeAiStatus: 'Retomada confirmada.'
    })

    fireEvent.click(screen.getByRole('button', { name: 'Retomar acompanhamento da IA' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retomar microfone' }))

    expect(handlers.onResumeAiFollow).toHaveBeenCalledTimes(1)
    expect(handlers.onResumeLiveTranscription).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('Retomada confirmada.')
  })

  it('mostra a próxima página e matéria no fluxo de leitura', () => {
    const nextPage = { ...page, id: 'p2', title: 'Expansão', label: 'Bloco B' }
    const nextStory = { ...story, id: 's2', headline: 'Mobilidade Urbana' }
    renderPresenter({ nextPage, nextStory })

    expect(screen.getByLabelText('Próxima página preparada').textContent).toContain('Expansão')
    expect(screen.getByLabelText('Próxima matéria').textContent).toContain('Mobilidade Urbana')
  })
  it('destaca a fala até a palavra alinhada no texto do teleprompter', () => {
    renderPresenter({ spokenCursorWord: 5 })

    expect(
      Array.from(document.querySelectorAll('mark[data-kind="spoken-progress"]'), marker => marker.textContent)
    ).toEqual(['Primeira', 'matéria', 'Abertura', 'Boa', 'noite'])
  })

  it('publica a posição exata da última palavra marcada quando a fala avança', () => {
    const handlers = renderPresenter({ spokenCursorWord: 5 })
    const reading = screen.getByLabelText('Texto do teleprompter')
    const lastWord = document.querySelectorAll('mark[data-kind="spoken-progress"]')[4]
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })
    vi.spyOn(reading, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 300, bottom: 400, width: 300, height: 400, x: 0, y: 0, toJSON: () => ({})
    })
    vi.spyOn(lastWord, 'getBoundingClientRect').mockReturnValue({
      top: 500, left: 0, right: 60, bottom: 530, width: 60, height: 30, x: 0, y: 500, toJSON: () => ({})
    })

    handlers.rerender(<MobileTeleprompter
      revision={1}
      story={story}
      page={page}
      pageIndex={0}
      globalPage={1}
      totalPages={1}
      progressPercent={35}
      scrollPosition={0}
      spokenCursorWord={5}
      spokenProgressRevision={1}
      fontSize={36}
      speed={1}
      paused={false}
      operatorOverride={false}
      speechMetrics={null}
      onToggleReading={vi.fn()}
      onPreviousPage={vi.fn()}
      onNextPage={vi.fn()}
      onMoveReadingPoint={vi.fn()}
      onFontSize={vi.fn()}
      onSpeed={vi.fn()}
      onScrollPosition={handlers.onScrollPosition}
    />)

    expect(handlers.onScrollPosition).toHaveBeenLastCalledWith(0.6)
  })

  it('revela controles de leitura apenas por toque e os encaminha', () => {
    const handlers = renderPresenter()
    fireEvent.pointerDown(screen.getByLabelText('Texto do teleprompter'))

    fireEvent.click(screen.getByRole('button', { name: '▶ Retomar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Página anterior' }))
    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }))
    fireEvent.click(screen.getByRole('button', { name: 'Recuar texto' }))
    fireEvent.click(screen.getByRole('button', { name: 'Avançar texto' }))
    fireEvent.click(screen.getByRole('button', { name: 'Diminuir velocidade' }))
    fireEvent.click(screen.getByRole('button', { name: 'Aumentar fonte' }))

    expect(handlers.onToggleReading).toHaveBeenCalledTimes(1)
    expect(handlers.onPreviousPage).toHaveBeenCalledTimes(1)
    expect(handlers.onNextPage).toHaveBeenCalledTimes(1)
    expect(handlers.onMoveReadingPoint).toHaveBeenCalledWith(-180)
    expect(handlers.onMoveReadingPoint).toHaveBeenCalledWith(180)
    expect(handlers.onSpeed).toHaveBeenCalledWith(-0.1)
    expect(handlers.onFontSize).toHaveBeenCalledWith(2)
  })

  it('mostra aviso discreto quando o roteiro recebe uma nova revisão', () => {
    const view = renderPresenter()
    expect(screen.queryByText(/Roteiro atualizado/)).toBeNull()

    view.rerender(<MobileTeleprompter
      revision={2}
      story={story}
      page={page}
      pageIndex={0}
      globalPage={1}
      totalPages={1}
      progressPercent={35}
      scrollPosition={0.2}
      fontSize={36}
      speed={1}
      paused={true}
      operatorOverride={false}
      speechMetrics={null}
      onToggleReading={vi.fn()}
      onPreviousPage={vi.fn()}
      onNextPage={vi.fn()}
      onMoveReadingPoint={vi.fn()}
      onFontSize={vi.fn()}
      onSpeed={vi.fn()}
      onScrollPosition={vi.fn()}
    />)

    expect(screen.getByText('Roteiro atualizado pelo operador')).toBeTruthy()
  })

  it('publica a posição de leitura de forma estabilizada após a rolagem', () => {
    vi.useFakeTimers()
    const handlers = renderPresenter()
    const reading = screen.getByLabelText('Texto do teleprompter')

    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })
    reading.scrollTop = 300
    fireEvent.scroll(reading)

    expect(handlers.onScrollPosition).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(260) })
    expect(handlers.onScrollPosition).toHaveBeenCalledWith(0.5)
  })

  it('oculta automaticamente os controles após o toque, inclusive com a leitura pausada', () => {
    vi.useFakeTimers()
    renderPresenter()
    expect(screen.queryByRole('button', { name: 'Página anterior' })).toBeNull()

    fireEvent.pointerDown(screen.getByLabelText('Texto do teleprompter'))
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeTruthy()

    act(() => { vi.advanceTimersByTime(6100) })
    expect(screen.queryByRole('button', { name: 'Página anterior' })).toBeNull()

    fireEvent.pointerDown(screen.getByLabelText('Texto do teleprompter'))
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeTruthy()
  })

  it('solicita a Wake Lock real durante a leitura', async () => {
    const request = vi.fn(async () => ({ released: false, release: vi.fn(async () => {}), addEventListener: vi.fn() }))
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request }
    })

    renderPresenter({ paused: false })
    await act(async () => { await Promise.resolve() })

    expect(request).toHaveBeenCalledWith('screen')
  })

  it('rola o texto automaticamente quando há fala ativa, seguindo o PPM', () => {
    vi.useFakeTimers()
    const handlers = renderPresenter({
      paused: false,
      speed: 2,
      speechMetrics: { ppm: 160, articulationPpm: 180, pauseMs: 0, active: true, source: 'ai' }
    })
    const reading = screen.getByLabelText('Texto do teleprompter')
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })

    act(() => { vi.advanceTimersByTime(300) })

    expect(reading.scrollTop).toBeGreaterThan(0)
    expect(handlers.onScrollPosition).toHaveBeenCalled()
  })

  it('não rola sem fala ativa ou quando o operador está no controle manual', () => {
    vi.useFakeTimers()
    const view = renderPresenter({ paused: false, speechMetrics: null })
    const reading = screen.getByLabelText('Texto do teleprompter')
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })

    act(() => { vi.advanceTimersByTime(300) })
    expect(reading.scrollTop).toBe(0)

    view.rerender(<MobileTeleprompter
      revision={1}
      story={story}
      page={page}
      pageIndex={0}
      globalPage={1}
      totalPages={1}
      progressPercent={35}
      scrollPosition={0.2}
      fontSize={36}
      speed={1}
      paused={false}
      operatorOverride
      speechMetrics={{ ppm: 160, articulationPpm: 180, pauseMs: 0, active: true, source: 'ai' }}
      onToggleReading={vi.fn()}
      onPreviousPage={vi.fn()}
      onNextPage={vi.fn()}
      onMoveReadingPoint={vi.fn()}
      onFontSize={vi.fn()}
      onSpeed={vi.fn()}
      onScrollPosition={vi.fn()}
    />)
    act(() => { vi.advanceTimersByTime(300) })
    expect(reading.scrollTop).toBe(0)
  })

  it('aplica alto contraste e alterna a leitura vertical/horizontal nos ajustes transitórios', () => {
    const view = renderPresenter()
    const presenter = screen.getByTestId('mobile-teleprompter')
    expect(presenter.getAttribute('data-contrast')).toBe('high')
    expect(presenter.getAttribute('data-orientation')).toBe('vertical')

    fireEvent.pointerDown(screen.getByLabelText('Texto do teleprompter'))
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes de leitura' }))
    fireEvent.click(screen.getByLabelText('Alto contraste'))
    fireEvent.change(screen.getByLabelText('Direção da leitura'), { target: { value: 'horizontal' } })

    expect(presenter.getAttribute('data-contrast')).toBe('normal')
    expect(presenter.getAttribute('data-orientation')).toBe('horizontal')
    expect(view.onScrollPosition).not.toHaveBeenCalled()
  })

  it('move o ponto de leitura também no elemento mobile', () => {
    const handlers = renderPresenter()
    const reading = screen.getByLabelText('Texto do teleprompter')
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })
    reading.scrollTop = 300

    fireEvent.pointerDown(reading)
    fireEvent.click(screen.getByRole('button', { name: 'Avançar texto' }))

    expect(reading.scrollTop).toBeGreaterThan(300)
    expect(handlers.onMoveReadingPoint).toHaveBeenCalledWith(180)
  })

  it('oferece tela cheia e ajustes visuais apenas no painel transitório', () => {
    const requestFullscreen = vi.fn(async () => {})
    Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: requestFullscreen })
    renderPresenter()

    fireEvent.pointerDown(screen.getByLabelText('Texto do teleprompter'))
    fireEvent.click(screen.getByRole('button', { name: 'Ativar tela cheia' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes de leitura' }))

    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/Espaçamento entre linhas/)).toBeTruthy()
    expect(screen.getByText(/Margem lateral/)).toBeTruthy()
    expect(screen.getByText(/Largura da leitura/)).toBeTruthy()
  })

  it('acompanha atualizações remotas de scrollPosition e zera ao trocar de página', () => {
    const view = renderPresenter({ scrollPosition: 0.25 })
    const reading = screen.getByLabelText('Texto do teleprompter')
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })

    view.rerender(<MobileTeleprompter
      revision={2}
      story={story}
      page={page}
      pageIndex={0}
      globalPage={1}
      totalPages={2}
      progressPercent={50}
      scrollPosition={0.5}
      fontSize={36}
      speed={1}
      paused={true}
      operatorOverride={false}
      speechMetrics={null}
      onToggleReading={vi.fn()}
      onPreviousPage={vi.fn()}
      onNextPage={vi.fn()}
      onMoveReadingPoint={vi.fn()}
      onFontSize={vi.fn()}
      onSpeed={vi.fn()}
      onScrollPosition={vi.fn()}
    />)
    expect(reading.scrollTop).toBe(300)

    const secondPage: Page = { ...page, id: 'p2', title: 'Continuação', label: 'Bloco B' }
    view.rerender(<MobileTeleprompter
      revision={3}
      story={{ ...story, pages: [page, secondPage] }}
      page={secondPage}
      pageIndex={1}
      globalPage={2}
      totalPages={2}
      progressPercent={50}
      scrollPosition={0}
      fontSize={36}
      speed={1}
      paused={true}
      operatorOverride={false}
      speechMetrics={null}
      onToggleReading={vi.fn()}
      onPreviousPage={vi.fn()}
      onNextPage={vi.fn()}
      onMoveReadingPoint={vi.fn()}
      onFontSize={vi.fn()}
      onSpeed={vi.fn()}
      onScrollPosition={vi.fn()}
    />)
    expect(reading.scrollTop).toBe(0)
  })
})
