import { useEffect, useMemo, useRef, useState } from 'react'
import { normalizeSpeechMetrics, type SpeechMetrics } from '../lib/adaptiveScroll'

export type RealtimeCommand =
  | 'pause'
  | 'resume'
  | 'next'
  | 'previous'
  | 'select_story'
  | 'select_page'
  | 'take_control'
  | 'resume_ai'

export type SharedTeleprompterState = {
  selectedStory: number
  pageIndex: number
  scrollPosition: number
  paused: boolean
  speed: number
  fontSize: number
  editorialStories: unknown[]
  operatorOverride: boolean
  readingPreferences?: unknown
  revision?: number
}

export type AlignmentEvent = {
  intent: string
  confidence: number
  confidenceLevel?: string
  message: string
  transcript?: string
  applied?: boolean
  manualHold?: boolean
  storyIndex?: number
  pageIndex?: number
  storyId?: string
  pageId?: string
  cursorWord?: number
  totalWords?: number
  matchedWords?: number
  pageTitleMatch?: boolean
  positionPercent?: number
  eventId?: number
  originalText?: string
  spokenText?: string
  improvisedText?: string
  previousText?: string
  nextText?: string
  pageTitle?: string
  pageLabel?: string
  endOfPage?: boolean
}

type ServerMessage = {
  type?: string
  state?: SharedTeleprompterState | null
  alignment?: AlignmentEvent
  eventId?: number
  metrics?: unknown
  source?: string
  message?: string
  duplicate?: boolean
  messageId?: string
  seq?: number | string
}

type Options = {
  sessionId: string
  state: SharedTeleprompterState
  onRemoteState: (state: SharedTeleprompterState, source?: string) => void
  onAlignment?: (event: AlignmentEvent) => void
  onSpeechMetrics?: (metrics: SpeechMetrics) => void
  onSpeechEventDeleted?: (eventId: number) => void
}

const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'https://residencia-globo-back-production.up.railway.app'
const WS_URL = (import.meta.env.VITE_WS_URL as string | undefined)?.replace(/\/$/, '') ||
  'wss://residencia-globo-back-production.up.railway.app'
const SYNC_DEBOUNCE_MS = 250
const MAX_TRACKED_MESSAGE_IDS = 300

function reconnectDelay(baseDelay: number) {
  const jitter = 0.85 + Math.random() * 0.3
  return Math.min(10000, Math.round(baseDelay * jitter))
}

function websocketUrl(sessionId: string) {
  if (WS_URL) return `${WS_URL}/ws/${encodeURIComponent(sessionId)}`
  if (API_URL) {
    const url = new URL(API_URL)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${url.toString().replace(/\/$/, '')}/ws/${encodeURIComponent(sessionId)}`
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.hostname}:8000/ws/${encodeURIComponent(sessionId)}`
}

function createClientId() {
  return `client-${Math.random().toString(36).slice(2, 10)}`
}

export function useTeleprompterSync({ sessionId, state, onRemoteState, onAlignment, onSpeechMetrics, onSpeechEventDeleted }: Options) {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'offline'>('connecting')
  const socketRef = useRef<WebSocket | null>(null)
  const callbackRef = useRef(onRemoteState)
  const alignmentCallbackRef = useRef(onAlignment)
  const metricsCallbackRef = useRef(onSpeechMetrics)
  const deletedCallbackRef = useRef(onSpeechEventDeleted)
  const stateRef = useRef(state)
  const lastReceivedSignature = useRef('')
  const lastSentSignature = useRef('')
  // O servidor é a fonte de verdade: nenhum cliente pode enviar o seu estado
  // local antes de receber o `welcome` da sessão, senão um cliente recém-aberto
  // sobrescreveria o roteiro compartilhado com os dados iniciais/de exemplo.
  const welcomeReceivedRef = useRef(false)
  const syncTimerRef = useRef<number | null>(null)
  const seenMessagesRef = useRef(new Set<string>())
  const clientId = useMemo(createClientId, [])
  const stateSignature = JSON.stringify(state)

  useEffect(() => { callbackRef.current = onRemoteState }, [onRemoteState])
  useEffect(() => { alignmentCallbackRef.current = onAlignment }, [onAlignment])
  useEffect(() => { metricsCallbackRef.current = onSpeechMetrics }, [onSpeechMetrics])
  useEffect(() => { deletedCallbackRef.current = onSpeechEventDeleted }, [onSpeechEventDeleted])
  useEffect(() => { stateRef.current = state }, [stateSignature])

  useEffect(() => {
    let disposed = false
    let retryTimer: number | undefined
    let retryDelay = 800

    function clearSyncTimer() {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current)
        syncTimerRef.current = null
      }
    }

    const alreadyProcessed = (message: ServerMessage) => {
      if (message.duplicate) return true
      const key = typeof message.messageId === 'string' && message.messageId
        ? `id:${message.messageId}`
        : message.seq !== undefined
          ? `seq:${message.seq}`
          : ''
      if (!key) return false
      if (seenMessagesRef.current.has(key)) return true
      seenMessagesRef.current.add(key)
      if (seenMessagesRef.current.size > MAX_TRACKED_MESSAGE_IDS) {
        const oldest = seenMessagesRef.current.values().next().value
        if (oldest) seenMessagesRef.current.delete(oldest)
      }
      return false
    }

    const connect = () => {
      if (disposed) return
      setStatus(socketRef.current ? 'reconnecting' : 'connecting')
      let socket: WebSocket
      try {
        socket = new WebSocket(websocketUrl(sessionId))
      } catch {
        setStatus('offline')
        retryTimer = window.setTimeout(connect, reconnectDelay(retryDelay))
        retryDelay = Math.min(retryDelay * 1.7, 10000)
        return
      }
      socketRef.current = socket

      socket.onopen = () => {
        retryDelay = 800
        setStatus('connected')
      }

      socket.onmessage = event => {
        let message: ServerMessage
        try { message = JSON.parse(String(event.data)) as ServerMessage } catch { return }
        if (message.type !== 'welcome' && alreadyProcessed(message)) return
        if (message.type === 'welcome') {
          welcomeReceivedRef.current = true
          if (message.state) {
            lastReceivedSignature.current = JSON.stringify(message.state)
            callbackRef.current(message.state)
          } else {
            const current = stateRef.current
            const signature = JSON.stringify(current)
            lastSentSignature.current = signature
            socket.send(JSON.stringify({ type: 'sync', clientId, baseRevision: current.revision, state: current }))
          }
          return
        }
        if ((message.type === 'state' || message.type === 'command' || message.type === 'conflict') && message.state) {
          const signature = JSON.stringify(message.state)
          lastReceivedSignature.current = signature
          if (signature !== JSON.stringify(stateRef.current)) {
            if (message.source !== undefined) callbackRef.current(message.state, message.source)
            else callbackRef.current(message.state)
          }
        }
        if (message.type === 'alignment' && message.alignment) {
          alignmentCallbackRef.current?.(message.alignment)
        }
        if (message.type === 'speech_event_deleted' && typeof message.eventId === 'number') {
          deletedCallbackRef.current?.(message.eventId)
        }
        if (message.type === 'speech_metrics') {
          const rawMetrics = message.metrics && typeof message.metrics === 'object'
            ? { ...(message.metrics as Record<string, unknown>), source: message.source }
            : { source: message.source }
          const metrics = normalizeSpeechMetrics(rawMetrics)
          if (metrics) metricsCallbackRef.current?.(metrics)
        }
      }

      socket.onerror = () => setStatus('reconnecting')
      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null
        welcomeReceivedRef.current = false
        clearSyncTimer()
        if (disposed) return
        setStatus('reconnecting')
        retryTimer = window.setTimeout(connect, reconnectDelay(retryDelay))
        retryDelay = Math.min(retryDelay * 1.7, 10000)
      }
    }

    connect()
    return () => {
      disposed = true
      clearSyncTimer()
      if (retryTimer !== undefined) window.clearTimeout(retryTimer)
      const socket = socketRef.current
      socketRef.current = null
      if (socket) {
        socket.onclose = null
        socket.close()
      }
    }
  }, [sessionId, clientId])

  useEffect(() => {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    if (!welcomeReceivedRef.current) return
    if (stateSignature === lastReceivedSignature.current || stateSignature === lastSentSignature.current) return

    // Edições do roteiro e rolagem podem chegar em rajada; um único sync
    // pendente evita reenviar o roteiro inteiro a cada tecla digitada.
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current)
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null
      const activeSocket = socketRef.current
      if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN || !welcomeReceivedRef.current) return
      const currentSignature = JSON.stringify(stateRef.current)
      if (currentSignature === lastReceivedSignature.current || currentSignature === lastSentSignature.current) return
      lastSentSignature.current = currentSignature
      activeSocket.send(JSON.stringify({
        type: 'sync',
        clientId,
        baseRevision: stateRef.current.revision,
        state: stateRef.current
      }))
    }, SYNC_DEBOUNCE_MS)
    return () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current)
        syncTimerRef.current = null
      }
    }
  }, [stateSignature, clientId])

  function sendCommand(command: RealtimeCommand, patch: Partial<SharedTeleprompterState> = {}) {
    const socket = socketRef.current
    const nextState = { ...stateRef.current, ...patch }
    stateRef.current = nextState
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current)
      syncTimerRef.current = null
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    const signature = JSON.stringify(nextState)
    lastSentSignature.current = signature
    socket.send(JSON.stringify({
      type: 'command',
      clientId,
      command,
      baseRevision: stateRef.current.revision,
      state: nextState,
    }))
    return true
  }

  return { status, sendCommand, sessionId }
}
