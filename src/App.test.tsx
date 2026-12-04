import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import stories from './data/stories.json'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null

  constructor(_url?: string | URL) {
    this.readyState = FakeWebSocket.OPEN
    FakeWebSocket.instances.push(this)
  }

  send(payload: string) { this.sent.push(payload) }
  close() { this.readyState = 3 }

  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }
}

const speechEvent = {
  id: 17,
  intent: 'improvisation',
  confidence: 0.82,
  transcript: 'Fala improvisada capturada de verdade pelo alinhamento.',
  improvisedText: 'Fala improvisada capturada de verdade pelo alinhamento.',
  previousText: 'A prefeitura anunciou hoje uma nova linha de ônibus',
  nextText: 'que vai ligar a zona norte ao centro.',
  pageTitle: 'Anúncio da nova linha',
  pageLabel: 'ROTEIRO INICIAL',
  positionPercent: 45,
  cursorWord: 9,
  totalWords: 20,
  chronologicalIndex: 1,
  message: 'Fala sem correspondência forte com os roteiros carregados.',
  storyId: stories[0].id,
  pageId: stories[0].pages[0].id,
  createdAt: '2026-11-30T13:00:00Z'
}

function sharedState(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    selectedStory: 0,
    pageIndex: 0,
    scrollPosition: 0,
    paused: true,
    speed: 1,
    fontSize: 36,
    editorialStories: JSON.parse(JSON.stringify(stories)),
    operatorOverride: false,
    readingPreferences: {
      fontFamily: 'Arial, Helvetica, sans-serif',
      backgroundColor: '#0d1322',
      textColor: '#f4f6fd',
      highContrast: false
    },
    revision: 1,
    ...overrides
  }
}

describe('App com eventos reais do backend', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear()
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/api/asr/status')) {
        return {
          ok: true,
          json: async () => ({
            configured: 'gemini',
            active: 'gemini',
            activeState: 'ready',
            engines: [{
              name: 'gemini',
              model: 'gemini-4-live',
              state: 'ready',
              available: true,
              detail: '',
              sampleRate: 16000,
              supportsTokenStreaming: true
            }],
            activeStreams: []
          })
        }
      }
      if (url.includes('/events')) {
        return { ok: true, json: async () => ({ sessionId: 'demo', events: [speechEvent] }) }
      }
      return { ok: true, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('identifica o produto discretamente como Dicta', () => {
    render(<App />)

    expect(screen.getAllByLabelText('Dicta').length).toBeGreaterThan(0)
    expect(screen.getByText('Você dita. O Dicta acompanha.')).toBeTruthy()
    expect(document.querySelector('.brand-mark')).toBeNull()
  })

  it('oferece o acompanhamento de fala como controle central único', () => {
    render(<App />)

    expect(screen.getAllByRole('button', { name: 'Acompanhamento de fala' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Microfone desligado/i).length).toBeGreaterThan(0)
  })

  it('abre diretamente o teleprompter mobile somente leitura quando solicitado pela URL', () => {
    window.history.replaceState(null, '', '/?view=presenter')

    render(<App />)

    expect(screen.getByTestId('mobile-teleprompter')).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Navegação principal' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Abrir painel do operador' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Assumir controle manual' })).toBeNull()
    expect(screen.queryByText(/sessão/i)).toBeNull()
  })

  it('mostra Improvisos na navegação e exibe o evento carregado da API', async () => {
    render(<App />)

    expect(screen.getAllByText('Operação ao vivo').length).toBeGreaterThan(0)
    expect(screen.queryByText('Jornal da Noite')).toBeNull()
    expect(screen.queryByText('Mariana Costa')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Improvisos/ }))

    expect(await screen.findByText(/Fala improvisada capturada de verdade/)).toBeTruthy()
    expect(screen.getAllByText(/confiança 82%/).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Exportar registro/ })).toBeTruthy()
  })

  it('mantém o apresentador sincronizado e a posição por âncora após edição ao vivo', () => {
    window.history.replaceState(null, '', '/?view=presenter')
    const baseStories = JSON.parse(JSON.stringify(stories)) as typeof stories
    const sharedState = {
      selectedStory: 0,
      pageIndex: 0,
      scrollPosition: 0,
      paused: true,
      speed: 1,
      fontSize: 36,
      editorialStories: baseStories,
      operatorOverride: false,
      readingPreferences: {
        fontFamily: 'Arial, Helvetica, sans-serif',
        backgroundColor: '#0d1322',
        textColor: '#f4f6fd',
        highContrast: false
      },
      revision: 1
    }

    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState }) })

    const reading = screen.getByLabelText('Texto do teleprompter')
    Object.defineProperty(reading, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(reading, 'clientHeight', { configurable: true, value: 400 })
    const bodyBlock = reading.querySelector('[data-read-block="body"]') as HTMLElement
    Object.defineProperty(bodyBlock, 'offsetTop', { configurable: true, value: 100 })
    Object.defineProperty(bodyBlock, 'offsetHeight', { configurable: true, value: 800 })
    reading.scrollTop = 300
    fireEvent.scroll(reading)

    const editedStories = JSON.parse(JSON.stringify(stories)) as typeof stories
    editedStories[0].headline = 'Chamada editada ao vivo'
    act(() => {
      socket.emit({
        type: 'state',
        state: { ...sharedState, editorialStories: editedStories, revision: 2 }
      })
    })

    expect(screen.getByTestId('mobile-teleprompter')).toBeTruthy()
    expect(screen.getByText('Chamada editada ao vivo')).toBeTruthy()
    expect(reading.scrollTop).toBeGreaterThan(0)
  })

  it('mostra ao operador o aviso de retomada da IA e chama resume-ai somente após o clique', async () => {
    window.history.replaceState(null, '', '/?desktop=1')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState({ revision: 5, operatorOverride: true }) }) })

    act(() => {
      socket.emit({
        type: 'speech_metrics',
        source: 'operator',
        metrics: { ppm: 0, articulationPpm: 0, pauseMs: 1500, active: false }
      })
    })

    const resumeButton = screen.getByRole('button', { name: 'Retomar acompanhamento da IA' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/resume-ai'))).toBe(false)
    expect(screen.getByText(/Acompanhamento da IA suspenso/)).toBeTruthy()

    fireEvent.click(resumeButton)

    const resumeCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/resume-ai'))
    expect(resumeCall).toBeTruthy()
    expect(String(resumeCall![0])).toContain('/api/sessions/demo/resume-ai')
    expect(JSON.parse(String((resumeCall![1] as RequestInit).body))).toEqual({ baseRevision: 5 })
    const command = socket.sent
      .map(payload => JSON.parse(payload))
      .find(message => message.command === 'resume_ai')
    expect(command).toBeTruthy()
    expect(command.state.operatorOverride).toBe(false)
  })

  it('não mostra o painel de retomada da IA na tela do apresentador', () => {
    window.history.replaceState(null, '', '/?view=presenter')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState() }) })
    act(() => {
      socket.emit({
        type: 'speech_metrics',
        source: 'operator',
        metrics: { ppm: 0, articulationPpm: 0, pauseMs: 1500, active: false }
      })
    })
    expect(screen.queryByRole('button', { name: 'Retomar acompanhamento da IA' })).toBeNull()
  })

  it('mostra o aviso de IA pendente quando o controle manual está ativo', () => {
    window.history.replaceState(null, '', '/?desktop=1')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState({ operatorOverride: true, revision: 6 }) }) })
    act(() => {
      socket.emit({
        type: 'alignment',
        alignment: { intent: 'omission', confidence: 0.8, message: 'Trecho omitido', applied: false }
      })
    })
    expect(screen.getByRole('button', { name: 'Retomar acompanhamento da IA' })).toBeTruthy()
  })

  it('marca o trecho reconhecido mesmo quando o operador mantém o controle manual', () => {
    window.history.replaceState(null, '', '/?view=presenter')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState({ operatorOverride: true }) }) })

    act(() => {
      socket.emit({
        type: 'alignment',
        alignment: {
          intent: 'continuation',
          confidence: 0.93,
          confidenceLevel: 'high',
          message: 'Trecho reconhecido',
          transcript: 'A prefeitura',
          applied: false,
          manualHold: true,
          storyIndex: 0,
          pageIndex: 0,
          cursorWord: 10,
          totalWords: 30,
          matchedWords: 2
        }
      })
    })

    expect(
      Array.from(document.querySelectorAll('mark[data-kind="spoken-progress"]'), marker => marker.textContent).slice(-2)
    ).toEqual(['A', 'prefeitura'])
  })

  it('marca uma palavra de título confiável após trocar automaticamente de página', () => {
    window.history.replaceState(null, '', '/?view=presenter')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState() }) })
    const targetPage = stories[0].pages[1]

    act(() => {
      socket.emit({
        type: 'alignment',
        alignment: {
          intent: 'page_change',
          confidence: 0.99,
          confidenceLevel: 'high',
          message: `Título reconhecido: ${targetPage.title}.`,
          applied: true,
          storyIndex: 0,
          pageIndex: 1,
          storyId: stories[0].id,
          pageId: targetPage.id,
          cursorWord: 1,
          totalWords: 30,
          matchedWords: 1,
          pageTitleMatch: true
        }
      })
      socket.emit({
        type: 'state',
        source: 'speech',
        state: sharedState({ pageIndex: 1, revision: 2 })
      })
    })

    expect(screen.getByLabelText('Texto do teleprompter').textContent).toContain(targetPage.title)
    expect(
      Array.from(document.querySelectorAll('mark[data-kind="spoken-progress"]'), marker => marker.textContent)
    ).toEqual([stories[0].headline.split(' ')[0]])
  })

  it('reordena páginas preservando a página ancorada e publica sync com a baseRevision atual', async () => {
    window.history.replaceState(null, '', '/?desktop=1')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState({ revision: 3 }) }) })

    fireEvent.click(screen.getByRole('button', { name: 'Editor de roteiro' }))
    expect((screen.getByLabelText('Retranca da página') as HTMLInputElement).value).toBe('Anúncio da nova linha')

    fireEvent.click(screen.getByRole('button', { name: 'Mover Anúncio da nova linha para baixo' }))

    const rows = Array.from(document.querySelectorAll('.editor-page-row'))
    expect(rows[0].getAttribute('data-page-id')).toBe('p2')
    expect(rows[1].getAttribute('data-page-id')).toBe('p1')
    expect(rows[1].className).toContain('selected')
    expect((screen.getByLabelText('Retranca da página') as HTMLInputElement).value).toBe('Anúncio da nova linha')

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })

    const syncs = socket.sent
      .map(payload => JSON.parse(payload))
      .filter(message => message.type === 'sync')
    expect(syncs.length).toBeGreaterThan(0)
    const lastSync = syncs.at(-1)
    expect(lastSync.baseRevision).toBe(3)
    expect(lastSync.state.editorialStories[0].pages.map((item: { id: string }) => item.id)).toEqual(['p2', 'p1'])
  })

  it('pausar/retomar não assume o controle manual; assumir controle define operatorOverride', () => {
    window.history.replaceState(null, '', '/?desktop=1')
    render(<App />)
    const socket = FakeWebSocket.instances[0]
    act(() => { socket.onopen?.() })
    act(() => { socket.emit({ type: 'welcome', state: sharedState({ paused: true }) }) })

    fireEvent.click(screen.getByRole('button', { name: '▶ Retomar' }))
    const resume = socket.sent.map(payload => JSON.parse(payload)).at(-1)
    expect(resume.command).toBe('resume')
    expect(resume.state.operatorOverride).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Assumir controle manual' }))
    const takeControl = socket.sent.map(payload => JSON.parse(payload)).at(-1)
    expect(takeControl.command).toBe('take_control')
    expect(takeControl.state.operatorOverride).toBe(true)
    expect(takeControl.state.paused).toBe(true)
  })

  it('exibe metadados completos e ordem cronológica na aba Improvisos e persiste revisão local', async () => {
    window.history.replaceState(null, '', '/?desktop=1')
    const view = render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /Improvisos/ }))
    expect(await screen.findByText(/TRECHO ANTERIOR/)).toBeTruthy()
    expect(screen.getByText(/TRECHO POSTERIOR/)).toBeTruthy()
    expect(screen.getByText(/45% \(palavra 9\/20\)/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Marcar como revisado/ }))
    expect(screen.getByRole('button', { name: 'Reabrir revisão' })).toBeTruthy()

    view.unmount()
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Improvisos/ }))
    expect(await screen.findByRole('button', { name: 'Reabrir revisão' })).toBeTruthy()
  })

  it('mostra indicadores discretos de status e próxima página preparada no modo Teleprompter', () => {
    window.history.replaceState(null, '', '/?desktop=1')
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Teleprompter' }))
    expect(screen.getByText('Microfone inativo')).toBeTruthy()
    expect(screen.getByText('Rolagem pausada')).toBeTruthy()
    expect(screen.getByLabelText('Próxima página preparada')).toBeTruthy()
  })
})
