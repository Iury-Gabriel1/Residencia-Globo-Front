import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTeleprompterSync, type AlignmentEvent, type SharedTeleprompterState } from './useTeleprompterSync'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []

  url: string
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }

  send(payload: string) {
    this.sent.push(payload)
  }

  close() {
    this.readyState = 3
  }
}

const baseState: SharedTeleprompterState = {
  selectedStory: 0,
  pageIndex: 0,
  scrollPosition: 0,
  paused: true,
  speed: 1,
  fontSize: 36,
  editorialStories: [],
  operatorOverride: false,
  revision: 2
}

describe('useTeleprompterSync', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sincroniza o estado inicial, aplica estado remoto e envia comandos com baseRevision', () => {
    const remoteState: SharedTeleprompterState = { ...baseState, pageIndex: 3, revision: 7, paused: false }
    const onRemoteState = vi.fn()
    const { result, rerender } = renderHook(
      ({ state }) => useTeleprompterSync({ sessionId: 'producao', state, onRemoteState }),
      { initialProps: { state: baseState } }
    )
    const socket = FakeWebSocket.instances[0]
    expect(socket.url).toContain('/ws/producao')

    act(() => {
      socket.open()
      socket.emit({ type: 'welcome', state: null })
    })
    expect(JSON.parse(socket.sent[0])).toMatchObject({ type: 'sync', baseRevision: 2 })

    act(() => socket.emit({ type: 'state', state: remoteState }))
    expect(onRemoteState).toHaveBeenCalledWith(remoteState)

    rerender({ state: remoteState })
    act(() => {
      result.current.sendCommand('pause', { paused: true })
    })
    expect(JSON.parse(socket.sent.at(-1) ?? '{}')).toMatchObject({
      type: 'command',
      command: 'pause',
      baseRevision: 7,
      state: { paused: true, pageIndex: 3 }
    })
  })

  it('não sobrescreve o estado do servidor com o estado local antes do welcome', () => {
    const remoteState: SharedTeleprompterState = {
      ...baseState,
      revision: 9,
      editorialStories: [{ id: 'server-story', headline: 'Roteiro do servidor' }]
    }
    const onRemoteState = vi.fn()
    const { rerender } = renderHook(
      ({ state }) => useTeleprompterSync({ sessionId: 'producao', state, onRemoteState }),
      { initialProps: { state: baseState } }
    )
    const socket = FakeWebSocket.instances[0]

    // O socket abre antes da chegada do welcome: o efeito de envio não pode
    // publicar o estado local (dados de exemplo) por cima da sessão.
    act(() => socket.open())
    expect(socket.sent).toHaveLength(0)

    act(() => socket.emit({ type: 'welcome', state: remoteState }))
    expect(onRemoteState).toHaveBeenCalledWith(remoteState)
    act(() => rerender({ state: remoteState }))
    expect(socket.sent).toHaveLength(0)
  })

  it('entrega eventos de alinhamento recebidos pelo WebSocket', () => {
    const onAlignment = vi.fn()
    const alignment: AlignmentEvent = {
      intent: 'improvisation',
      confidence: 0.78,
      message: 'Fala fora dos roteiros carregados.',
      applied: false
    }
    renderHook(() => useTeleprompterSync({
      sessionId: 'producao',
      state: baseState,
      onRemoteState: () => undefined,
      onAlignment
    }))

    const socket = FakeWebSocket.instances[0]
    act(() => {
      socket.open()
      socket.emit({ type: 'alignment', alignment })
    })
    expect(onAlignment).toHaveBeenCalledWith(alignment)
  })

  it('entrega speech_metrics normalizado e descarta duplicatas por seq/messageId', () => {
    const onSpeechMetrics = vi.fn()
    renderHook(() => useTeleprompterSync({
      sessionId: 'producao',
      state: baseState,
      onRemoteState: () => undefined,
      onSpeechMetrics
    }))
    const socket = FakeWebSocket.instances[0]
    act(() => {
      socket.open()
      socket.emit({ type: 'welcome', state: baseState })
      socket.emit({
        type: 'speech_metrics',
        source: 'operator',
        seq: 41,
        metrics: { ppm: 132, articulationPpm: 148, pauseMs: 120, active: true }
      })
      socket.emit({
        type: 'speech_metrics',
        source: 'operator',
        seq: 41,
        metrics: { ppm: 132, articulationPpm: 148, pauseMs: 120, active: true }
      })
    })

    expect(onSpeechMetrics).toHaveBeenCalledTimes(1)
    expect(onSpeechMetrics).toHaveBeenCalledWith({
      ppm: 132,
      articulationPpm: 148,
      pauseMs: 120,
      active: true,
      source: 'operator'
    })
  })

  it('agrupa edições em um único sync com debounce e baseRevision atual', () => {
    vi.useFakeTimers()
    const { rerender } = renderHook(
      ({ state }) => useTeleprompterSync({ sessionId: 'producao', state, onRemoteState: () => undefined }),
      { initialProps: { state: baseState } }
    )
    const socket = FakeWebSocket.instances[0]
    act(() => {
      socket.open()
      socket.emit({ type: 'welcome', state: baseState })
    })
    expect(socket.sent).toHaveLength(0)

    act(() => rerender({ state: { ...baseState, speed: 1.1, revision: 8 } }))
    act(() => rerender({ state: { ...baseState, speed: 1.2, pageIndex: 1, revision: 9 } }))
    expect(socket.sent).toHaveLength(0)

    act(() => { vi.advanceTimersByTime(260) })
    const syncs = socket.sent.map(payload => JSON.parse(payload)).filter(message => message.type === 'sync')
    expect(syncs).toHaveLength(1)
    expect(syncs[0]).toMatchObject({
      baseRevision: 9,
      state: { speed: 1.2, pageIndex: 1 }
    })
    vi.useRealTimers()
  })
})
