import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import storyData from './data/stories.json'
import { useTeleprompterSync, type AlignmentEvent, type SharedTeleprompterState } from './realtime/useTeleprompterSync'
import type { RealtimeState, Story } from './types/script'
import { clearScriptMarkings, countScriptWords, ScriptEditor, scriptTextFromHtml, ScriptText } from './components/ScriptText'
import { MobileTeleprompter } from './components/MobileTeleprompter'
import { parseRundownJson } from './lib/rundown'
import { computeSmoothScrollNext, isSpeechAdvancing, smoothPpm, type SpeechMetrics } from './lib/adaptiveScroll'
import { anchorMatches, captureReadingAnchor, restoreReadingScroll, type ReadingAnchor } from './lib/readingAnchor'
import { spokenProgressPosition } from './lib/spokenProgress'
import { moveStory as moveStoryInList, reorderStoriesPages } from './lib/pageOrder'
import './components/ScriptText.css'

const initialStories = storyData as Story[]
type Tab = 'Preparar roteiro' | 'Editor de roteiro' | 'Operação ao vivo' | 'Improvisos' | 'Leitura ampliada' | 'Apresentador'
type ReadingPreferences = { fontFamily: string; backgroundColor: string; textColor: string; highContrast: boolean }
const DEFAULT_PREFERENCES: ReadingPreferences = { fontFamily: 'Arial, Helvetica, sans-serif', backgroundColor: '#0d1322', textColor: '#f4f6fd', highContrast: false }
const PREFERENCES_KEY = 'teleprompter-reading-preferences-v1'
const API_URL = (import.meta.env.VITE_API_URL || 'https://residencia-globo-back-production.up.railway.app').replace(/\/$/, '')
const LIVE_AUDIO_SAMPLE_RATE = 24000
const LIVE_AUDIO_MAX_SEGMENT_SECONDS = 3
const LIVE_AUDIO_SILENCE_COMMIT_SECONDS = 0.45
const LIVE_AUDIO_PAUSE_STOP_MS = 700
const LIVE_AUDIO_QUEUE_KEY = 'dicta-live-audio-queue-v1'
const LIVE_AUDIO_QUEUE_TTL_MS = 30_000

type LiveSpeechAssessment = {
  message: string
  kind: 'waiting' | 'match' | 'omission' | 'repetition' | 'resumption' | 'improviso'
}
type LiveFollowState =
  | 'DESATIVADO'
  | 'PERMISSAO'
  | 'INICIALIZANDO'
  | 'AGUARDANDO_FALA'
  | 'OUVINDO'
  | 'RECONHECENDO'
  | 'ACOMPANHANDO'
  | 'PAUSADO'
  | 'RECONEXAO'
  | 'NEGADO'
  | 'INDISPONIVEL'
  | 'ERRO'

type SpeechEvent = {
  id: number
  intent: string
  confidence: number
  transcript: string
  message: string
  storyId?: string
  pageId?: string
  storyIndex?: number | null
  pageIndex?: number | null
  pageTitle?: string
  pageLabel?: string
  cursorWord?: number | null
  totalWords?: number | null
  positionPercent?: number | null
  chronologicalIndex?: number
  originalText?: string
  spokenText?: string
  improvisedText?: string
  previousText?: string
  nextText?: string
  status?: string
  createdAt?: string | null
}

type SpokenProgress = {
  storyIndex: number
  pageIndex: number
  storyId: string
  pageId: string
  cursorWord: number
  revision: number
}

type AsrEngineStatus = {
  name: string
  model: string
  state: string
  available: boolean
  detail: string
  sampleRate: number
  chunkMs?: number | null
  supportsTokenStreaming: boolean
}

type AsrStatus = {
  configured: string
  active: string
  activeState: string
  engines: AsrEngineStatus[]
  activeStreams: string[]
}

function shouldStartAsPresenter() {
  if (typeof window === 'undefined') return false
  const params = new URLSearchParams(window.location.search)
  if (params.get('view') === 'presenter') return true
  if (params.has('desktop')) return false
  return typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 760px), (pointer: coarse)').matches
}

function alignmentKind(intent: string, confidenceLevel?: string): LiveSpeechAssessment['kind'] {
  if (intent === 'omission') return 'omission'
  if (intent === 'repetition') return 'repetition'
  if (intent === 'resumption' || intent === 'page_change' || intent === 'story_change') return 'resumption'
  if (intent === 'improvisation') return 'improviso'
  if (intent === 'continuation') return 'match'
  if (confidenceLevel === 'ambiguous' || confidenceLevel === 'out_of_script') return 'resumption'
  return 'waiting'
}

const ASR_INTENT_LABELS: Record<string, string> = {
  waiting: 'Aguardando fala',
  continuation: 'Leitura acompanhada',
  omission: 'Possível omissão',
  repetition: 'Possível repetição',
  resumption: 'Retomada de trecho',
  improvisation: 'Improviso',
  page_change: 'Mudança de página',
  story_change: 'Mudança de matéria'
}

// Kept for reference; replaced by AudioWorklet-based encoding in live capture.
// @ts-expect-error: intentionally unused, kept for reference
function _encodePcm16Base64(input: Float32Array, inputSampleRate: number) {
  const ratio = inputSampleRate / LIVE_AUDIO_SAMPLE_RATE
  const outputLength = Math.floor(input.length / ratio)
  if (outputLength === 0) return { audio: '', samples: 0 }

  const bytes = new Uint8Array(outputLength * 2)
  const data = new DataView(bytes.buffer)
  for (let index = 0; index < outputLength; index++) {
    const sourceIndex = index * ratio
    const lowerIndex = Math.floor(sourceIndex)
    const upperIndex = Math.min(lowerIndex + 1, input.length - 1)
    const fraction = sourceIndex - lowerIndex
    const sample = input[lowerIndex] * (1 - fraction) + input[upperIndex] * fraction
    const pcm = Math.max(-1, Math.min(1, sample))
    data.setInt16(index * 2, pcm < 0 ? pcm * 0x8000 : pcm * 0x7fff, true)
  }

  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return { audio: btoa(binary), samples: outputLength }
}

function liveFollowStateLabel(state: LiveFollowState) {
  const labels: Record<LiveFollowState, string> = {
    DESATIVADO: 'Microfone desligado',
    PERMISSAO: 'Solicitando permissão do microfone',
    INICIALIZANDO: 'Inicializando captura',
    AGUARDANDO_FALA: 'Microfone conectado · aguardando fala',
    OUVINDO: 'Acompanhamento ativo · ouvindo',
    RECONHECENDO: 'Processando fala',
    ACOMPANHANDO: 'Acompanhando o roteiro',
    PAUSADO: 'Acompanhamento pausado',
    RECONEXAO: 'Reconectando microfone',
    NEGADO: 'Permissão do microfone negada',
    INDISPONIVEL: 'Microfone indisponível',
    ERRO: 'Erro no acompanhamento'
  }
  return labels[state]
}

function contrastRatio(foreground: string, background: string) {
  const luminance = (hex: string) => {
    const value = hex.replace('#', '')
    const rgb = value.length === 3 ? value.split('').map(char => parseInt(char + char, 16)) : [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)]
    const channels = rgb.map(channel => { const normalized = channel / 255; return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  }
  const a = luminance(foreground); const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function App() {
  const [mobilePresenter, setMobilePresenter] = useState(shouldStartAsPresenter)
  const [tab, setTab] = useState<Tab>(() => shouldStartAsPresenter() ? 'Apresentador' : 'Operação ao vivo')
  const [editorialStories, setEditorialStories] = useState<Story[]>(() => { try { const saved = localStorage.getItem('teleprompter-editorial-stories-v1'); return saved ? JSON.parse(saved) as Story[] : initialStories } catch { return initialStories } })
  const [selectedStory, setSelectedStory] = useState(0)
  const [pageIndex, setPageIndex] = useState(0)
  const [scrollPosition, setScrollPosition] = useState(0)
  const [paused, setPaused] = useState(true)
  const [importStories, setImportStories] = useState<Story[] | null>(null)
  const [importFileName, setImportFileName] = useState('')
  const [importStatus, setImportStatus] = useState('')
  const [importing, setImporting] = useState(false)
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [recording, setRecording] = useState(false)
  const [audioTranscript, setAudioTranscript] = useState('')
  const [transcriptionStatus, setTranscriptionStatus] = useState('')
  const [transcribing, setTranscribing] = useState(false)
  const [liveTranscribing, setLiveTranscribing] = useState(false)
  const [liveFinalizing, setLiveFinalizing] = useState(false)
  const [liveFollowState, setLiveFollowState] = useState<LiveFollowState>('DESATIVADO')
  const [liveTranscriptionStatus, setLiveTranscriptionStatus] = useState('')
  const [liveTranscript, setLiveTranscript] = useState('')
  const [liveInputLevel, setLiveInputLevel] = useState(0)
  const [liveSpeechAssessment, setLiveSpeechAssessment] = useState<LiveSpeechAssessment>({
    message: 'A fala reconhecida aparecerá aqui quando você iniciar o microfone.',
    kind: 'waiting'
  })
  const [speechEvents, setSpeechEvents] = useState<SpeechEvent[]>([])
  const [eventsStatus, setEventsStatus] = useState('')
  const [asrStatus, setAsrStatus] = useState<AsrStatus | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const recordingChunksRef = useRef<Blob[]>([])
  const liveTranscriptionSocketRef = useRef<WebSocket | null>(null)
  const liveAudioContextRef = useRef<AudioContext | null>(null)
  const liveAudioStreamRef = useRef<MediaStream | null>(null)
  const liveAudioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const liveAudioProcessorRef = useRef<ScriptProcessorNode | AudioWorkletNode | null>(null)
  const liveAudioGainRef = useRef<GainNode | null>(null)
  const liveTranscriptionReadyRef = useRef(false)
  const liveTranscribingRef = useRef(false)
  const liveFinalizingRef = useRef(false)
  const liveAudioFlushResolverRef = useRef<(() => void) | null>(null)
  const liveAudioFlushPromiseRef = useRef<Promise<boolean> | null>(null)
  const liveStopTimerRef = useRef<number | null>(null)
  const liveReconnectTimerRef = useRef<number | null>(null)
  const liveReconnectAttemptsRef = useRef(0)
  const liveHeartbeatRef = useRef<number | null>(null)
  const livePausedRef = useRef(false)
  const markingUndoRef = useRef<Story[][]>([])
  const markingRedoRef = useRef<Story[][]>([])
  const liveSamplesInTurnRef = useRef(0)
  const liveSilenceSamplesRef = useRef(0)
  const liveTurnHasSpeechRef = useRef(false)
  const livePreRollChunksRef = useRef<Array<{ audio: string; samples: number }>>([])
  const livePreRollSamplesRef = useRef(0)
  const liveAudioLevelUpdateAtRef = useRef(0)
  const liveVadSpeakingRef = useRef(false)
  const liveVadSilenceSinceRef = useRef(0)
  const liveLastVadSentStateRef = useRef<boolean | null>(null)
  const liveItemOrderRef = useRef<string[]>([])
  const liveItemTranscriptsRef = useRef<Record<string, string>>({})
  const livePendingItemIdsRef = useRef<Set<string>>(new Set())
  const liveCompletedItemIdsRef = useRef<Set<string>>(new Set())
  const liveFailedItemIdsRef = useRef<Set<string>>(new Set())
  const liveStopWaitingForCommitRef = useRef(false)
  const liveLastEvaluatedSpeechRef = useRef('')
  const livePendingAudioRef = useRef<Array<{ type: 'append' | 'commit'; audio?: string; segmentId?: string; sequence: number }>>([])
  const sessionId = useMemo(() => new URLSearchParams(window.location.search).get('session') || 'demo', [])
  if (livePendingAudioRef.current.length === 0) {
    try {
      const rawSaved = localStorage.getItem(LIVE_AUDIO_QUEUE_KEY)
      if (rawSaved) {
        const parsed = JSON.parse(rawSaved) as { sessionId?: string; createdAt?: number; items?: Array<{ type: 'append' | 'commit'; audio?: string; segmentId?: string; sequence: number }> } | Array<{ type: 'append' | 'commit'; audio?: string; segmentId?: string; sequence: number }>
        if (!Array.isArray(parsed) && parsed.sessionId === sessionId && typeof parsed.createdAt === 'number' && Date.now() - parsed.createdAt <= LIVE_AUDIO_QUEUE_TTL_MS && Array.isArray(parsed.items)) {
          livePendingAudioRef.current = parsed.items.slice(-250)
        } else {
          localStorage.removeItem(LIVE_AUDIO_QUEUE_KEY)
        }
      }
    } catch {
      livePendingAudioRef.current = []
    }
  }
  const liveSegmentSequenceRef = useRef(0)
  const liveCurrentSegmentIdRef = useRef('')
  const [speed, setSpeed] = useState(() => { try { const saved = localStorage.getItem(PREFERENCES_KEY); return saved ? Number(JSON.parse(saved).speed) || 1 : 1 } catch { return 1 } })
  const [fontSize, setFontSize] = useState(() => { try { const saved = localStorage.getItem(PREFERENCES_KEY); return saved ? Number(JSON.parse(saved).fontSize) || 36 : 36 } catch { return 36 } })
  const [preferences, setPreferences] = useState<ReadingPreferences>(() => { try { const saved = localStorage.getItem(PREFERENCES_KEY); if (saved) { const parsed = JSON.parse(saved); return { ...DEFAULT_PREFERENCES, ...parsed.preferences } } } catch { /* usa os padrões */ } return DEFAULT_PREFERENCES })
  const [showReadingSettings, setShowReadingSettings] = useState(false)
  const [draggedStoryId, setDraggedStoryId] = useState<string | null>(null)
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null)
  const improvReviewStorageKey = `teleprompter-improv-review-v1-${sessionId}`
  const [reviewedEventIds, setReviewedEventIds] = useState<number[]>(() => {
    try {
      const saved = localStorage.getItem(`teleprompter-improv-review-v1-${new URLSearchParams(window.location.search).get('session') || 'demo'}`)
      const parsed = saved ? JSON.parse(saved) as { reviewedEventIds?: number[] } : null
      return Array.isArray(parsed?.reviewedEventIds) ? parsed.reviewedEventIds : []
    } catch { return [] }
  })
  const [operatorNote, setOperatorNote] = useState(() => {
    try {
      const saved = localStorage.getItem(`teleprompter-improv-review-v1-${new URLSearchParams(window.location.search).get('session') || 'demo'}`)
      const parsed = saved ? JSON.parse(saved) as { operatorNote?: string } : null
      return typeof parsed?.operatorNote === 'string' ? parsed.operatorNote : ''
    } catch { return '' }
  })
  const [improvOrder, setImprovOrder] = useState<'asc' | 'desc'>('asc')
  const [showExpanded, setShowExpanded] = useState(false)
  const [filter, setFilter] = useState('Todas as matérias')
  const [classificationSaved, setClassificationSaved] = useState(true)
  const [operatorOverride, setOperatorOverride] = useState(false)
  const [speechMetrics, setSpeechMetrics] = useState<SpeechMetrics | null>(null)
  const [spokenProgress, setSpokenProgress] = useState<SpokenProgress | null>(null)
  const [pendingAiSuggestion, setPendingAiSuggestion] = useState(false)
  const [resumeAiStatus, setResumeAiStatus] = useState('')
  const presenterTextRef = useRef<HTMLDivElement>(null)
  const scrollSyncTimer = useRef<number | null>(null)
  const speechMetricsRef = useRef<SpeechMetrics | null>(null)
  const smoothedPresenterPpmRef = useRef<number | null>(null)
  const presenterAnchorRef = useRef<ReadingAnchor | null>(null)
  const targetScrollPosRef = useRef(scrollPosition)
  const lastManualScrollAtRef = useRef(0)
  const prevPresenterPageKeyRef = useRef('')
  const lastPresenterAutoPublishRef = useRef(0)
  const latestStateRef = useRef<RealtimeState>({
    selectedStory,
    pageIndex,
    scrollPosition,
    paused,
    speed,
    fontSize,
    editorialStories,
    operatorOverride,
    readingPreferences: preferences
  })

  useEffect(() => () => {
    const recorder = mediaRecorderRef.current
    if (recorder) {
      recorder.ondataavailable = null
      recorder.onstop = null
      recorder.onerror = null
      if (recorder.state !== 'inactive') recorder.stop()
    }
    mediaStreamRef.current?.getTracks().forEach(track => track.stop())
    liveTranscribingRef.current = false
    if (liveStopTimerRef.current !== null) window.clearTimeout(liveStopTimerRef.current)
    if (liveReconnectTimerRef.current !== null) window.clearTimeout(liveReconnectTimerRef.current)
    if (liveHeartbeatRef.current !== null) window.clearInterval(liveHeartbeatRef.current)
    if (scrollSyncTimer.current !== null) window.clearTimeout(scrollSyncTimer.current)
    const processor = liveAudioProcessorRef.current
    if (processor) {
      if ('port' in processor) {
        processor.port.onmessage = null
      }
      processor.disconnect()
    }
    liveAudioProcessorRef.current = null
    liveAudioSourceRef.current?.disconnect()
    liveAudioSourceRef.current = null
    liveAudioGainRef.current?.disconnect()
    liveAudioGainRef.current = null
    liveAudioStreamRef.current?.getTracks().forEach(track => track.stop())
    liveAudioStreamRef.current = null
    const liveAudioContext = liveAudioContextRef.current
    liveAudioContextRef.current = null
    if (liveAudioContext && liveAudioContext.state !== 'closed') {
      void liveAudioContext.close().catch(error => console.error('Falha ao encerrar o áudio em tempo real.', error))
    }
    liveTranscriptionSocketRef.current?.close()
  }, [])

  function applyServerState(state: RealtimeState) {
    if (!Array.isArray(state.editorialStories) || state.editorialStories.length === 0) return
    const safeStoryIndex = Math.min(Math.max(state.selectedStory, 0), state.editorialStories.length - 1)
    const storyPages = state.editorialStories[safeStoryIndex]?.pages ?? []
    const safePageIndex = storyPages.length ? Math.min(Math.max(state.pageIndex, 0), storyPages.length - 1) : 0
    const nextState: RealtimeState = {
      ...state,
      selectedStory: safeStoryIndex,
      pageIndex: safePageIndex,
      scrollPosition: Math.min(1, Math.max(0, state.scrollPosition ?? 0)),
      readingPreferences: { ...DEFAULT_PREFERENCES, ...state.readingPreferences }
    }
    latestStateRef.current = nextState
    setEditorialStories(nextState.editorialStories)
    setSelectedStory(safeStoryIndex)
    setPageIndex(safePageIndex)
    setScrollPosition(nextState.scrollPosition)
    setPaused(nextState.paused)
    setSpeed(nextState.speed)
    setFontSize(nextState.fontSize)
    setOperatorOverride(nextState.operatorOverride)
    if (!nextState.operatorOverride) setPendingAiSuggestion(false)
    setPreferences({ ...DEFAULT_PREFERENCES, ...nextState.readingPreferences })
    setClassificationSaved(true)
  }

  function annotateImprovisationInScript(event: AlignmentEvent) {
    if (event.intent !== 'improvisation' || !event.eventId) return
    setEditorialStories(current => current.map((itemStory, storyIdx) =>
      storyIdx !== (event.storyIndex ?? selectedStory)
        ? itemStory
        : {
            ...itemStory,
            pages: itemStory.pages.map((currentPage, pageIdx) => {
              if (pageIdx !== (event.pageIndex ?? pageIdx)) return currentPage
              const marker = `<span class="improvisation-annotation" data-kind="improvisation" data-event-id="${event.eventId}" aria-label="Improviso: ${(event.spokenText ?? '').replace(/[<>&"]/g, '')}"></span>`
              const bodyHtml = currentPage.bodyHtml ?? ''
              if (bodyHtml.includes(`data-event-id="${event.eventId}"`)) return currentPage
              return { ...currentPage, bodyHtml: `${bodyHtml}${marker}` }
            })
          }))
  }

  const realtime = useTeleprompterSync({
    sessionId,
    state: {
      selectedStory,
      pageIndex,
      scrollPosition,
      paused,
      speed,
      fontSize,
      editorialStories,
      operatorOverride,
      readingPreferences: preferences,
      revision: latestStateRef.current.revision
    },
    onRemoteState: (remote: SharedTeleprompterState, source?: string) => {
      if (source === 'speech') {
        targetScrollPosRef.current = Math.min(1, Math.max(0, remote.scrollPosition ?? 0))
        setSpokenProgress(current => current
          ? { ...current, revision: current.revision + 1 }
          : current)
      }
      applyServerState({
        selectedStory: remote.selectedStory,
        pageIndex: remote.pageIndex,
        scrollPosition: remote.scrollPosition ?? 0,
        paused: remote.paused,
        speed: remote.speed,
        fontSize: remote.fontSize,
        editorialStories: remote.editorialStories as Story[],
        operatorOverride: remote.operatorOverride,
        readingPreferences: (remote.readingPreferences ?? DEFAULT_PREFERENCES) as ReadingPreferences,
        revision: remote.revision
      })
    },
    onAlignment: event => {
      const cursorWord = event.cursorWord
      const totalWords = event.totalWords
      const storyIndex = event.storyIndex ?? latestStateRef.current.selectedStory
      const pageIndex = event.pageIndex ?? latestStateRef.current.pageIndex
      const alignedStory = editorialStories[storyIndex]
      const alignedPage = alignedStory?.pages[pageIndex]
      annotateImprovisationInScript(event)
      const isRecovering = event.confidenceLevel === 'ambiguous' || event.confidenceLevel === 'out_of_script'
      const label = isRecovering
        ? 'Tentando recuperar a posição no roteiro'
        : `${event.message} · confiança ${Math.round(event.confidence * 100)}%`
      setLiveSpeechAssessment({
        message: label,
        kind: alignmentKind(event.intent, event.confidenceLevel)
      })
      if (
        typeof cursorWord === 'number' &&
        typeof totalWords === 'number' &&
        totalWords > 0 &&
        typeof event.matchedWords === 'number' &&
        (event.matchedWords >= 2 ||
          (event.pageTitleMatch === true && event.matchedWords >= 1 && event.confidence >= 0.9)) &&
        event.confidence >= 0.55 &&
        event.confidenceLevel !== 'ambiguous' &&
        event.confidenceLevel !== 'out_of_script' &&
        event.intent !== 'waiting' &&
        alignedStory &&
        alignedPage
      ) {
        setSpokenProgress(current => ({
          storyIndex,
          pageIndex,
          storyId: event.storyId ?? alignedStory.id,
          pageId: event.pageId ?? alignedPage.id,
          cursorWord,
          revision: (current?.revision ?? 0) + 1
        }))
        if (event.applied && !latestStateRef.current.operatorOverride) {
          targetScrollPosRef.current = Math.min(1, Math.max(0, cursorWord / totalWords))
        }
      }
      // Uma sugestão da IA que não foi aplicada enquanto o operador está no
      // controle manual alimenta o aviso de retomada explícita (DR).
      if (event.applied === false && ['omission', 'repetition', 'resumption', 'improvisation', 'page_change', 'story_change'].includes(event.intent)) {
        setPendingAiSuggestion(true)
      }
      if (event.eventId || event.intent === 'improvisation') {
        void refreshSpeechEvents()
      }
    },
    onSpeechMetrics: metrics => {
      speechMetricsRef.current = metrics
      setSpeechMetrics(metrics)
    },
    onSpeechEventDeleted: eventId => {
      setEditorialStories(current => current.map(itemStory => ({
        ...itemStory,
        pages: itemStory.pages.map(currentPage => ({
          ...currentPage,
          bodyHtml: currentPage.bodyHtml?.replace(
            new RegExp(`<span[^>]*data-event-id="${eventId}"[^>]*></span>`, 'g'),
            ''
          ) ?? currentPage.bodyHtml
        }))
      })))
      void refreshSpeechEvents()
    },
  })

  useEffect(() => {
    latestStateRef.current = {
      ...latestStateRef.current,
      selectedStory,
      pageIndex,
      scrollPosition,
      paused,
      speed,
      fontSize,
      editorialStories,
      operatorOverride,
      readingPreferences: preferences
    }
  }, [selectedStory, pageIndex, scrollPosition, paused, speed, fontSize, editorialStories, operatorOverride, preferences])

  async function refreshSpeechEvents() {
    try {
      const response = await fetch(`${API_URL}/api/sessions/${encodeURIComponent(sessionId)}/events?limit=100`)
      if (!response.ok) throw new Error(`Falha ao carregar eventos (HTTP ${response.status}).`)
      const result = await response.json() as { events?: SpeechEvent[] }
      setSpeechEvents(Array.isArray(result.events) ? result.events : [])
      setEventsStatus('')
    } catch (error) {
      setEventsStatus(error instanceof Error ? error.message : 'Não foi possível carregar os eventos de fala.')
    }
  }

  async function deleteSpeechEvent(eventId: number) {
    try {
      const response = await fetch(`${API_URL}/api/sessions/${encodeURIComponent(sessionId)}/events/${eventId}`, {
        method: 'DELETE'
      })
      if (!response.ok) throw new Error(`Falha ao excluir anotação (HTTP ${response.status}).`)
      setSpeechEvents(current => current.filter(event => event.id !== eventId))
      setEventsStatus('Anotação excluída e sincronizada.')
    } catch (error) {
      setEventsStatus(error instanceof Error ? error.message : 'Não foi possível excluir a anotação.')
    }
  }

  async function deleteCurrentPageEvents() {
    const pageId = page?.id
    if (!pageId) return
    const ids = speechEvents
      .filter(event => event.pageId === pageId)
      .map(event => event.id)
    for (const eventId of ids) await deleteSpeechEvent(eventId)
  }

  async function deleteCurrentStoryEvents() {
    const storyId = story?.id
    if (!storyId) return
    if (!window.confirm('Excluir todas as anotações de improviso desta matéria?')) return
    const ids = speechEvents
      .filter(event => event.storyId === storyId)
      .map(event => event.id)
    for (const eventId of ids) await deleteSpeechEvent(eventId)
  }

  async function refreshAsrStatus() {
    try {
      const response = await fetch(`${API_URL}/api/asr/status`)
      if (!response.ok) return
      setAsrStatus(await response.json() as AsrStatus)
    } catch {
      // O painel mostra "indisponível" quando a API não responde.
    }
  }

  useEffect(() => {
    void refreshAsrStatus()
    void refreshSpeechEvents()
    const timer = window.setInterval(() => void refreshAsrStatus(), 15000)
    return () => window.clearInterval(timer)
  }, [sessionId])

  useEffect(() => {
    if (tab === 'Improvisos') void refreshSpeechEvents()
  }, [tab, sessionId])

  function toggleReviewedEvent(id: number) {
    setReviewedEventIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  function exportImprovisations() {
    const payload = {
      sessionId,
      exportedAt: new Date().toISOString(),
      operatorNote,
      events: filteredImprovisations.map(event => ({
        ...event,
        reviewed: reviewedEventIds.includes(event.id),
        storyHeadline: editorialStories.find(item => item.id === event.storyId)?.headline ?? null
      }))
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `improvisos-${sessionId}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  useEffect(() => {
    try {
      localStorage.setItem(improvReviewStorageKey, JSON.stringify({ reviewedEventIds, operatorNote }))
    } catch { /* armazenamento indisponível */ }
  }, [improvReviewStorageKey, reviewedEventIds, operatorNote])

  useEffect(() => {
    try { localStorage.setItem('teleprompter-editorial-stories-v1', JSON.stringify(editorialStories)) } catch { /* classificação permanece nesta sessão */ }
  }, [editorialStories])

  useEffect(() => {
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ preferences, fontSize, speed })) } catch { /* armazenamento indisponível: preferências continuam nesta sessão */ }
  }, [preferences, fontSize, speed])

  useEffect(() => {
    if (tab !== 'Apresentador') return
    function handlePresenterKeys(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName))) return
      if (event.key === ' ') { event.preventDefault(); toggleReading() }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); previousPage() }
      else if (event.key === 'ArrowRight') { event.preventDefault(); nextPage() }
      else if (event.key === 'ArrowUp') { event.preventDefault(); moveReadingPoint(-220) }
      else if (event.key === 'ArrowDown') { event.preventDefault(); moveReadingPoint(220) }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); setFontSize(value => Math.min(72, value + 2)) }
      else if (event.key === '-') { event.preventDefault(); setFontSize(value => Math.max(18, value - 2)) }
      else if (event.key === 'Escape') setShowReadingSettings(false)
    }
    window.addEventListener('keydown', handlePresenterKeys)
    return () => window.removeEventListener('keydown', handlePresenterKeys)
  }, [tab, selectedStory, pageIndex, paused, editorialStories])

  function restoreReadingDefaults() {
    setPreferences(DEFAULT_PREFERENCES)
    setFontSize(36)
    setSpeed(1)
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ preferences: DEFAULT_PREFERENCES, fontSize: 36, speed: 1 })) } catch { /* armazenamento indisponível */ }
  }

  const story = editorialStories[selectedStory]
  const page = story.pages[Math.min(pageIndex, story.pages.length - 1)]
  const nextPageInStory = story.pages[pageIndex + 1] ?? null
  const spokenCursorWord =
    spokenProgress?.storyId === story.id && spokenProgress.pageId === page.id
      ? spokenProgress.cursorWord
      : 0
  const presenterTitleWords = countScriptWords(`${story.headline} ${page.title}`)
  const presenterBodyWords = countScriptWords(page.text)
  const presenterSecondaryWords = countScriptWords(page.secondary ?? '')

  useEffect(() => {
    if (!isSpeechAdvancing(speechMetrics)) smoothedPresenterPpmRef.current = null
  }, [speechMetrics])

  useEffect(() => {
    if (
      (tab !== 'Apresentador' && tab !== 'Leitura ampliada') ||
      paused ||
      operatorOverride ||
      spokenCursorWord === 0
    ) return
    const element = presenterTextRef.current
    if (!element) return
    const position = spokenProgressPosition(element, 'vertical')
    if (position === null) return
    targetScrollPosRef.current = position
    setScrollPosition(position)
  }, [spokenProgress, spokenCursorWord, tab, paused, operatorOverride])

  useEffect(() => {
    if ((tab !== 'Apresentador' && tab !== 'Leitura ampliada') || paused || operatorOverride) return
    const timer = window.setInterval(() => {
      const element = presenterTextRef.current
      const metrics = speechMetricsRef.current
      if (!element) return
      const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
      if (maxScroll <= 0) return

      const targetPx = targetScrollPosRef.current * maxScroll
      const advancing = isSpeechAdvancing(metrics)
      if (!advancing && targetPx - element.scrollTop <= 1.5) return

      if (advancing) smoothedPresenterPpmRef.current = smoothPpm(smoothedPresenterPpmRef.current, metrics.ppm)
      const next = computeSmoothScrollNext({
        current: element.scrollTop,
        target: targetPx,
        maximum: maxScroll,
        viewport: element.clientHeight,
        metrics,
        smoothedPpm: smoothedPresenterPpmRef.current,
        speed,
        fontSize,
        lineHeight: 1.45,
        elapsedMs: 50
      })
      if (Math.abs(next - element.scrollTop) < 0.25) return
      element.scrollTop = next
      presenterAnchorRef.current = captureReadingAnchor(element, story.id, page.id, 'vertical')

      const now = performance.now()
      if (now - lastPresenterAutoPublishRef.current >= 250) {
        lastPresenterAutoPublishRef.current = now
        setScrollPosition(maxScroll ? element.scrollTop / maxScroll : 0)
      }
    }, 50)
    return () => window.clearInterval(timer)
  }, [tab, paused, operatorOverride, speed, fontSize, selectedStory, pageIndex, story.id, page.id])

  useEffect(() => {
    targetScrollPosRef.current = scrollPosition
    if (tab !== 'Apresentador' && tab !== 'Leitura ampliada') return
    const element = presenterTextRef.current
    if (!element) return
    const pageKey = `${story.id}:${page.id}`
    const pageChanged = prevPresenterPageKeyRef.current !== pageKey
    if (pageChanged) {
      prevPresenterPageKeyRef.current = pageKey
      const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
      element.scrollTop = scrollPosition * maxScroll
      return
    }
    if (!paused && !operatorOverride) return
    if (performance.now() - lastManualScrollAtRef.current < 450) return
    const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
    element.scrollTop = scrollPosition * maxScroll
  }, [tab, selectedStory, pageIndex, scrollPosition, editorialStories, story.id, page.id, paused, operatorOverride])

  // Depois de uma edição editorial, o bloco/palavra sob a linha de leitura
  // vale mais do que a fração antiga de scroll. A restauração usa o eixo atual.
  useEffect(() => {
    if (tab !== 'Apresentador' && tab !== 'Leitura ampliada') return
    const element = presenterTextRef.current
    if (!element) return
    const anchor = presenterAnchorRef.current
    if (!anchorMatches(anchor, story.id, page.id)) return
    restoreReadingScroll(element, anchor, story.id, page.id, 'vertical')
  }, [tab, story.id, page.id, page.text, page.secondary, page.bodyHtml, page.secondaryHtml, story.headline])

  const nextStory = editorialStories[selectedStory + 1]
  const totalPages = useMemo(() => editorialStories.reduce((sum, item) => sum + item.pages.length, 0), [editorialStories])
  const previewStories = importStories ?? editorialStories
  const previewPageCount = previewStories.reduce((sum, item) => sum + item.pages.length, 0)
  const improvisationEvents = speechEvents.filter(event => event.intent === 'improvisation')
  const filteredImprovisations = improvisationEvents
    .filter(event =>
      filter === 'Todas as matérias' || editorialStories.some(item => item.id === event.storyId && item.headline === filter)
    )
    .slice()
    .sort((left, right) => {
      const leftOrder = left.chronologicalIndex ?? left.id
      const rightOrder = right.chronologicalIndex ?? right.id
      return improvOrder === 'asc' ? leftOrder - rightOrder : rightOrder - leftOrder
    })
  const globalPage = editorialStories.slice(0, selectedStory).reduce((sum, item) => sum + item.pages.length, 0) + pageIndex + 1
  const progressPercent = totalPages
    ? Math.min(100, ((globalPage - 1 + scrollPosition) / totalPages) * 100)
    : 0
  const aiFollowingSuspended = speechMetrics?.source === 'operator' || (operatorOverride && pendingAiSuggestion)

  function takeManualControl() {
    if (liveTranscribingRef.current) stopLiveTranscription()
    setOperatorOverride(true)
    setPaused(true)
    realtime.sendCommand('take_control', { operatorOverride: true, paused: true })
  }
  function handlePresenterScroll() {
    lastManualScrollAtRef.current = performance.now()
    const element = presenterTextRef.current
    if (element) {
      presenterAnchorRef.current = captureReadingAnchor(element, story.id, page.id, 'vertical')
    }
    if (scrollSyncTimer.current !== null) return
    scrollSyncTimer.current = window.setTimeout(() => {
      scrollSyncTimer.current = null
      const current = presenterTextRef.current
      if (!current) return
      const maxScroll = Math.max(0, current.scrollHeight - current.clientHeight)
      setScrollPosition(maxScroll ? current.scrollTop / maxScroll : 0)
    }, 250)
  }
  function moveReadingPoint(amount: number) {
    setOperatorOverride(true)
    setPaused(true)
    const element = presenterTextRef.current
    if (!element) return
    element.scrollTop += amount
    presenterAnchorRef.current = captureReadingAnchor(element, story.id, page.id, 'vertical')
  }
  function toggleReading() {
    // Pausar/retomar é um controle de fluxo de leitura, não uma tomada de
    // controle manual. A soberania do operador só é ativada em "Assumir
    // controle" ou em mudanças manuais explícitas de página/texto.
    const nextPaused = !paused
    setPaused(nextPaused)
    realtime.sendCommand(nextPaused ? 'pause' : 'resume', { paused: nextPaused })
  }
  function setPresenterUrl(mode: 'mobile' | 'desktop') {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (mode === 'mobile') {
      url.searchParams.set('view', 'presenter')
      url.searchParams.delete('desktop')
    } else {
      url.searchParams.set('desktop', '1')
      url.searchParams.delete('view')
    }
    window.history.replaceState(null, '', url)
  }
  function openMobilePresenter() {
    setMobilePresenter(true)
    setTab('Apresentador')
    setPresenterUrl('mobile')
  }
  function changeMobileFontSize(delta: number) {
    setFontSize(value => Math.min(72, Math.max(18, value + delta)))
  }
  function changeMobileSpeed(delta: number) {
    setSpeed(value => Math.min(2, Math.max(0.5, Number((value + delta).toFixed(1)))))
  }

  function chooseStory(index: number) {
    if (!editorialStories[index]) return
    setSelectedStory(index)
    setPageIndex(0)
    setScrollPosition(0)
    setOperatorOverride(true)
    setPaused(true)
    realtime.sendCommand('select_story', { selectedStory: index, pageIndex: 0, scrollPosition: 0, operatorOverride: true, paused: true })
  }
  function choosePage(index: number) {
    if (!story.pages[index]) return
    setPageIndex(index)
    setScrollPosition(0)
    setOperatorOverride(true)
    setPaused(true)
    realtime.sendCommand('select_page', { selectedStory, pageIndex: index, scrollPosition: 0, operatorOverride: true, paused: true })
  }
  function updateCurrentStory(patch: Partial<Story>) {
    setEditorialStories(current => current.map((item, index) => index === selectedStory ? { ...item, ...patch } : item))
    setClassificationSaved(false)
  }
  function updateCurrentPage(patch: Partial<Story['pages'][number]>) {
    setEditorialStories(current => current.map((item, index) => index === selectedStory
      ? { ...item, pages: item.pages.map((itemPage, page) => page === pageIndex ? { ...itemPage, ...patch } : itemPage) }
      : item))
    setClassificationSaved(false)
  }
  function snapshotForMarkingUndo() {
    markingUndoRef.current.push(JSON.parse(JSON.stringify(editorialStories)) as Story[])
    if (markingUndoRef.current.length > 50) markingUndoRef.current.shift()
    markingRedoRef.current = []
  }
  function undoMarkingCleanup() {
    const previous = markingUndoRef.current.pop()
    if (!previous) return
    markingRedoRef.current.push(JSON.parse(JSON.stringify(editorialStories)) as Story[])
    setEditorialStories(previous)
    setClassificationSaved(false)
  }
  function redoMarkingCleanup() {
    const next = markingRedoRef.current.pop()
    if (!next) return
    markingUndoRef.current.push(JSON.parse(JSON.stringify(editorialStories)) as Story[])
    setEditorialStories(next)
    setClassificationSaved(false)
  }

  function clearMarkingsInPage(pageToClean: Story['pages'][number]) {
    const bodyHtml = pageToClean.bodyHtml
      ? clearScriptMarkings(pageToClean.bodyHtml)
      : undefined
    const secondaryHtml = pageToClean.secondaryHtml
      ? clearScriptMarkings(pageToClean.secondaryHtml)
      : undefined
    return {
      ...pageToClean,
      ...(bodyHtml !== undefined ? { bodyHtml, text: scriptTextFromHtml(bodyHtml) } : {}),
      ...(secondaryHtml !== undefined ? { secondaryHtml, secondary: scriptTextFromHtml(secondaryHtml) } : {})
    }
  }
  function clearCurrentPageMarkings() {
    snapshotForMarkingUndo()
    setEditorialStories(current => current.map((story, storyIndex) => storyIndex !== selectedStory
      ? story
      : {
          ...story,
          pages: story.pages.map((pageItem, pageIndexItem) =>
            pageIndexItem === pageIndex ? clearMarkingsInPage(pageItem) : pageItem)
        }))
    setClassificationSaved(false)
  }
  function clearSelectedStoryMarkings() {
    snapshotForMarkingUndo()
    setEditorialStories(current => current.map((story, storyIndex) => storyIndex !== selectedStory
      ? story
      : { ...story, pages: story.pages.map(clearMarkingsInPage) }))
    setClassificationSaved(false)
  }
  function clearRundownMarkings() {
    if (!window.confirm('Limpar todas as marcações de todas as matérias e páginas do roteiro?')) return
    snapshotForMarkingUndo()
    setEditorialStories(current => current.map(story => ({
      ...story,
      pages: story.pages.map(clearMarkingsInPage)
    })))
    setClassificationSaved(false)
  }
  function moveStoryPage(from: number, to: number) {
    if (from === to) return
    const anchoredPageId = page?.id
    const result = reorderStoriesPages(editorialStories, selectedStory, from, to, anchoredPageId)
    if (result.stories === editorialStories) return
    setEditorialStories(result.stories)
    // A apresentação continua na mesma página (pelo id estável), mesmo que
    // a reordenação mude o índice dela no espelho.
    if (result.pageIndex !== pageIndex) setPageIndex(result.pageIndex)
    setClassificationSaved(false)
  }
  function movePageUp(index: number) {
    moveStoryPage(index, index - 1)
  }
  function movePageDown(index: number) {
    moveStoryPage(index, index + 1)
  }
  function moveStory(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= editorialStories.length || to >= editorialStories.length) return
    const anchoredStoryId = editorialStories[selectedStory]?.id
    const anchoredPageId = page?.id
    const next = moveStoryInList(editorialStories, from, to)
    setEditorialStories(next)
    if (anchoredStoryId) {
      const nextStoryIndex = next.findIndex(item => item.id === anchoredStoryId)
      if (nextStoryIndex >= 0) {
        setSelectedStory(nextStoryIndex)
        if (anchoredPageId) {
          const nextPageIndex = next[nextStoryIndex].pages.findIndex(item => item.id === anchoredPageId)
          if (nextPageIndex >= 0) setPageIndex(nextPageIndex)
        }
      }
    }
    setClassificationSaved(false)
  }
  function moveStoryUp(index: number) {
    moveStory(index, index - 1)
  }
  function moveStoryDown(index: number) {
    moveStory(index, index + 1)
  }
  function moveStoryById(storyId: string, targetIndex: number) {
    const from = editorialStories.findIndex(item => item.id === storyId)
    moveStory(from, targetIndex)
  }
  async function resumeAiFollow() {
    const baseRevision = latestStateRef.current.revision ?? 0
    setResumeAiStatus('Retomando acompanhamento da IA…')
    setOperatorOverride(false)
    setPendingAiSuggestion(false)
    setSpeechMetrics(current => current ? { ...current, source: 'ai' } : current)
    speechMetricsRef.current = speechMetricsRef.current ? { ...speechMetricsRef.current, source: 'ai' } : speechMetricsRef.current
    // O comando e a API são enviados somente após o clique explícito do
    // operador; a retomada nunca acontece automaticamente.
    realtime.sendCommand('resume_ai', { operatorOverride: false })
    try {
      const response = await fetch(`${API_URL}/api/sessions/${encodeURIComponent(sessionId)}/resume-ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision })
      })
      if (!response.ok) throw new Error(`Falha ao retomar a IA (HTTP ${response.status}).`)
      setResumeAiStatus('Acompanhamento da IA retomado pelo operador.')
    } catch (error) {
      setResumeAiStatus(error instanceof Error ? error.message : 'Não foi possível retomar o acompanhamento da IA.')
    }
  }
  function saveClassification() {
    try { localStorage.setItem('teleprompter-editorial-stories-v1', JSON.stringify(editorialStories)) } catch { /* classificação permanece nesta sessão */ }
    setClassificationSaved(true)
  }
  function previousPage() {
    setOperatorOverride(true)
    setPaused(true)
    if (pageIndex > 0) {
      setPageIndex(pageIndex - 1)
      realtime.sendCommand('previous', { selectedStory, pageIndex: pageIndex - 1, paused: true, operatorOverride: true })
    } else if (selectedStory > 0) {
      const previousStory = editorialStories[selectedStory - 1]
      if (previousStory.pages.length > 0) {
        const targetStory = selectedStory - 1
        const targetPage = previousStory.pages.length - 1
        setSelectedStory(targetStory)
        setPageIndex(targetPage)
        realtime.sendCommand('previous', { selectedStory: targetStory, pageIndex: targetPage, paused: true, operatorOverride: true })
      }
    }
    setScrollPosition(0)
  }
  function nextPage() {
    setOperatorOverride(true)
    setPaused(true)
    if (pageIndex < story.pages.length - 1) {
      setPageIndex(pageIndex + 1)
      realtime.sendCommand('next', { selectedStory, pageIndex: pageIndex + 1, paused: true, operatorOverride: true })
    } else if (selectedStory < editorialStories.length - 1) {
      const followingStory = editorialStories[selectedStory + 1]
      if (followingStory.pages.length > 0) {
        const targetStory = selectedStory + 1
        setSelectedStory(targetStory)
        setPageIndex(0)
        realtime.sendCommand('next', { selectedStory: targetStory, pageIndex: 0, paused: true, operatorOverride: true })
      }
    }
    setScrollPosition(0)
  }

  async function handleRundownFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const parsed: unknown = JSON.parse(await file.text())
      setImportStories(parseRundownJson(parsed))
      setImportFileName(file.name)
      setImportStatus('Prévia pronta. Confira a ordem e os títulos antes de importar.')
    } catch (error) {
      setImportStories(null)
      setImportFileName('')
      setImportStatus(error instanceof Error ? error.message : 'Não foi possível ler o arquivo JSON.')
    }
  }

  async function importRundown() {
    setImporting(true)
    setImportStatus('')
    try {
      const response = await fetch(`${API_URL}/api/sessions/${encodeURIComponent(sessionId)}/rundown`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stories: importStories ?? editorialStories })
      })
      const result = await response.json() as {
        detail?: string | Array<{ msg?: string }>
        state?: RealtimeState
        storiesImported?: number
        pagesImported?: number
      }
      if (!response.ok) {
        const detail = Array.isArray(result.detail) ? result.detail.map(issue => issue.msg).filter(Boolean).join('; ') : result.detail
        throw new Error(detail || `Falha na importação (HTTP ${response.status}).`)
      }
      if (result.state) applyServerState(result.state)
      setImportStatus(`${result.storiesImported} matérias e ${result.pagesImported} páginas importadas e compartilhadas.`)
      setTab('Operação ao vivo')
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : 'Falha ao importar o espelho.')
    } finally {
      setImporting(false)
    }
  }

  async function transcribeAudio() {
    if (!audioFile) return
    setTranscribing(true)
    setTranscriptionStatus('')
    try {
      const formData = new FormData()
      formData.append('audio', audioFile)
      const response = await fetch(`${API_URL}/api/transcriptions`, {
        method: 'POST',
        body: formData
      })
      const result = await response.json() as { detail?: string; text?: string }
      if (!response.ok) throw new Error(result.detail || `Falha na transcrição (HTTP ${response.status}).`)
      if (typeof result.text !== 'string') throw new Error('A API retornou uma transcrição inválida.')
      setAudioTranscript(result.text)
      setTranscriptionStatus('Transcrição concluída. Revise o texto antes de aplicá-lo ao roteiro.')
    } catch (error) {
      setTranscriptionStatus(error instanceof Error ? error.message : 'Falha ao transcrever o áudio.')
    } finally {
      setTranscribing(false)
    }
  }

  function updateLiveTranscriptAlignment() {
    const itemIds = [...new Set([...liveItemOrderRef.current, ...Object.keys(liveItemTranscriptsRef.current)])]
    const transcript = itemIds.map(id => liveItemTranscriptsRef.current[id] ?? '').join(' ').trim()
    setLiveTranscript(transcript.slice(-1800))

    if (latestStateRef.current.operatorOverride) return
    const spoken = liveItemTranscriptsRef.current[itemIds.at(-1) ?? '']?.trim()
    if (!spoken) return
    const speechKey = `${itemIds.at(-1)}:${spoken}`
    if (liveLastEvaluatedSpeechRef.current === speechKey) return
    liveLastEvaluatedSpeechRef.current = speechKey

    // O backend é a fonte única de verdade para posição, mudança de página e
    // consolidação de improvisos; aqui apenas sinalizamos reconhecimento ativo.
    const wordCount = spoken.split(/\s+/).filter(Boolean).length
    if (wordCount < 4) {
      setLiveSpeechAssessment({
        message: 'Fala reconhecida; aguardando mais palavras para confirmar o trecho.',
        kind: 'waiting'
      })
    }
  }

  function closeLiveSocketAfterFinalTranscription() {
    if (
      liveTranscribingRef.current ||
      !liveFinalizingRef.current ||
      liveStopWaitingForCommitRef.current ||
      livePendingItemIdsRef.current.size > 0
    ) return
    if (liveStopTimerRef.current !== null) {
      window.clearTimeout(liveStopTimerRef.current)
      liveStopTimerRef.current = null
    }
    liveTranscriptionSocketRef.current?.close()
  }

  function createLiveSegmentId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    return `seg-${Date.now().toString(36)}-${(++liveSegmentSequenceRef.current).toString(36)}`
  }

  function sendOrQueueLiveMessage(socket: WebSocket | null, payload: {
    type: 'append' | 'commit'
    audio?: string
    segmentId?: string
  }) {
    liveSegmentSequenceRef.current += 1
    const queued = { ...payload, sequence: liveSegmentSequenceRef.current }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      livePendingAudioRef.current.push(queued)
      if (livePendingAudioRef.current.length > 250) livePendingAudioRef.current.shift()
      try {
        localStorage.setItem(LIVE_AUDIO_QUEUE_KEY, JSON.stringify({
          sessionId,
          createdAt: Date.now(),
          items: livePendingAudioRef.current
        }))
      } catch {
        // A fila em memória continua ativa mesmo sem storage persistente.
      }
      setLiveFollowState('RECONEXAO')
      return false
    }
    if (queued.type === 'append') {
      socket.send(JSON.stringify({
        type: 'input_audio_buffer.append',
        audio: queued.audio,
        segment_id: queued.segmentId,
        sequence: queued.sequence,
      }))
    } else {
      socket.send(JSON.stringify({
        type: 'input_audio_buffer.commit',
        segment_id: queued.segmentId,
        sequence: queued.sequence,
      }))
    }
    return true
  }

  function flushPendingLiveAudio(socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return
    const pending = livePendingAudioRef.current.splice(0)
    for (const queued of pending) {
      if (queued.type === 'append') {
        socket.send(JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: queued.audio,
          segment_id: queued.segmentId,
          sequence: queued.sequence,
        }))
      } else {
        socket.send(JSON.stringify({
          type: 'input_audio_buffer.commit',
          segment_id: queued.segmentId,
          sequence: queued.sequence,
        }))
      }
    }
    try {
      localStorage.removeItem(LIVE_AUDIO_QUEUE_KEY)
    } catch {
      // Storage é opcional para recuperação.
    }
  }

  function emitLiveVadState(socket: WebSocket | null, active: boolean, pauseMs: number) {
    if (liveLastVadSentStateRef.current === active && active) return
    liveLastVadSentStateRef.current = active
    const current = speechMetricsRef.current
    if (!active) {
      const nextMetrics: SpeechMetrics = {
        ppm: 0,
        articulationPpm: 0,
        pauseMs,
        active: false,
        source: 'vad'
      }
      speechMetricsRef.current = nextMetrics
      setSpeechMetrics(nextMetrics)
    } else if (current && current.ppm > 0 && current.source !== 'operator') {
      const nextMetrics: SpeechMetrics = {
        ...current,
        pauseMs: 0,
        active: true,
        source: 'vad'
      }
      speechMetricsRef.current = nextMetrics
      setSpeechMetrics(nextMetrics)
    }
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'vad_state', active, pauseMs }))
    }
  }

  function setupLiveAudioCapture() {
    const stream = liveAudioStreamRef.current
    const audioContext = liveAudioContextRef.current
    const socket = liveTranscriptionSocketRef.current
    if (!stream || !audioContext || !socket || liveAudioProcessorRef.current) return
    if (!liveCurrentSegmentIdRef.current) liveCurrentSegmentIdRef.current = createLiveSegmentId()

    const source = audioContext.createMediaStreamSource(stream)
    const silentGain = audioContext.createGain()
    silentGain.gain.value = 0
    liveVadSpeakingRef.current = false
    liveVadSilenceSinceRef.current = performance.now()
    liveLastVadSentStateRef.current = null

    const initAudioWorklet = async () => {
      try {
        await audioContext.audioWorklet.addModule('/audio-processor.js')
        const processor = new AudioWorkletNode(audioContext, 'audio-processor')
        
        processor.port.onmessage = (event) => {
          if (event.data?.type === 'flush-complete') {
            liveAudioFlushResolverRef.current?.()
            return
          }
          if (!liveTranscribingRef.current || !liveTranscriptionReadyRef.current) return
          const pcm16Buffer = event.data
          if (!pcm16Buffer || pcm16Buffer.byteLength === 0) return
          
          const audio = btoa(String.fromCharCode(...new Uint8Array(pcm16Buffer)))
          const samples = pcm16Buffer.byteLength / 2
          
          // Calculate input level for VAD and UI
          const int16Array = new Int16Array(pcm16Buffer)
          let sumSquares = 0
          for (let i = 0; i < int16Array.length; i++) {
            const sample = int16Array[i] / 32768.0
            sumSquares += sample * sample
          }
          const inputLevel = Math.sqrt(sumSquares / int16Array.length)
          const hasVoice = inputLevel >= 0.012
          const now = performance.now()
          
          if (now - liveAudioLevelUpdateAtRef.current >= 200) {
            liveAudioLevelUpdateAtRef.current = now
            setLiveInputLevel(Math.min(100, Math.round(inputLevel * 500)))
          }

          if (hasVoice) {
            liveVadSpeakingRef.current = true
            liveVadSilenceSinceRef.current = now
            emitLiveVadState(socket, true, 0)
            setLiveFollowState('OUVINDO')
            if (!liveTurnHasSpeechRef.current) {
              for (const chunk of livePreRollChunksRef.current) {
                sendOrQueueLiveMessage(socket, {
                  type: 'append',
                  audio: chunk.audio,
                  segmentId: liveCurrentSegmentIdRef.current,
                })
                liveSamplesInTurnRef.current += chunk.samples
              }
              livePreRollChunksRef.current = []
              livePreRollSamplesRef.current = 0
            }
            liveTurnHasSpeechRef.current = true
            liveSilenceSamplesRef.current = 0
            sendOrQueueLiveMessage(socket, {
              type: 'append',
              audio,
              segmentId: liveCurrentSegmentIdRef.current,
            })
            liveSamplesInTurnRef.current += samples
          } else if (liveTurnHasSpeechRef.current) {
            sendOrQueueLiveMessage(socket, {
              type: 'append',
              audio,
              segmentId: liveCurrentSegmentIdRef.current,
            })
            liveSamplesInTurnRef.current += samples
            liveSilenceSamplesRef.current += samples
            const silenceMs = now - liveVadSilenceSinceRef.current
            if (silenceMs >= LIVE_AUDIO_PAUSE_STOP_MS && liveVadSpeakingRef.current) {
              liveVadSpeakingRef.current = false
              emitLiveVadState(socket, false, Math.round(silenceMs))
            }
          } else {
            const silenceMs = now - liveVadSilenceSinceRef.current
            if (silenceMs >= LIVE_AUDIO_PAUSE_STOP_MS && (liveVadSpeakingRef.current || speechMetricsRef.current?.active)) {
              liveVadSpeakingRef.current = false
              emitLiveVadState(socket, false, Math.round(silenceMs))
            }
            livePreRollChunksRef.current.push({ audio, samples })
            livePreRollSamplesRef.current += samples
            while (livePreRollSamplesRef.current > LIVE_AUDIO_SAMPLE_RATE * 0.3) {
              const removed = livePreRollChunksRef.current.shift()
              if (!removed) break
              livePreRollSamplesRef.current -= removed.samples
            }
          }

          const reachedSpeechPause = liveTurnHasSpeechRef.current &&
            liveSilenceSamplesRef.current >= LIVE_AUDIO_SAMPLE_RATE * LIVE_AUDIO_SILENCE_COMMIT_SECONDS
          const reachedProgressInterval = liveSamplesInTurnRef.current >=
            LIVE_AUDIO_SAMPLE_RATE * LIVE_AUDIO_MAX_SEGMENT_SECONDS
          if (reachedSpeechPause || reachedProgressInterval) {
            sendOrQueueLiveMessage(socket, {
              type: 'commit',
              segmentId: liveCurrentSegmentIdRef.current,
            })
            liveCurrentSegmentIdRef.current = createLiveSegmentId()
            liveSamplesInTurnRef.current = 0
            liveSilenceSamplesRef.current = 0
            liveTurnHasSpeechRef.current = false
            livePreRollChunksRef.current = []
            livePreRollSamplesRef.current = 0
          }
        }

        source.connect(processor)
        processor.connect(silentGain)
        silentGain.connect(audioContext.destination)
        liveAudioSourceRef.current = source
        liveAudioProcessorRef.current = processor
        liveAudioGainRef.current = silentGain
        liveTranscriptionReadyRef.current = true
        liveReconnectAttemptsRef.current = 0
        setLiveFollowState('AGUARDANDO_FALA')
        setLiveTranscriptionStatus(`Microfone ativo. Captura contínua com commits rápidos de até ${LIVE_AUDIO_MAX_SEGMENT_SECONDS}s.`)
      } catch (error) {
        console.error('Falha ao inicializar AudioWorklet:', error)
        stopLiveTranscription()
        let nextState: LiveFollowState = 'ERRO'
        let message = 'Não foi possível iniciar o processamento de áudio. Tente um navegador mais recente.'
        if (error instanceof DOMException) {
          if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
            nextState = 'NEGADO'
            message = 'Acesso ao microfone negado. Permita o uso do microfone nas configurações do navegador.'
          } else if (error.name === 'NotFoundError' || error.name === 'NotReadableError' || error.name === 'OverconstrainedError') {
            nextState = 'INDISPONIVEL'
            message = 'Nenhum microfone disponível ou o dispositivo está em uso por outro aplicativo.'
          }
        }
        setLiveFollowState(nextState)
        setLiveTranscriptionStatus(message)
      }
    }

    void initAudioWorklet()
  }

  function releaseLiveAudio(keepMediaStream = false) {
    liveTranscriptionReadyRef.current = false
    const processor = liveAudioProcessorRef.current
    if (processor) {
      if ('port' in processor) {
        processor.port.onmessage = null
      }
      processor.disconnect()
      liveAudioProcessorRef.current = null
    }
    liveAudioSourceRef.current?.disconnect()
    liveAudioSourceRef.current = null
    liveAudioGainRef.current?.disconnect()
    liveAudioGainRef.current = null
    if (!keepMediaStream) {
      liveAudioStreamRef.current?.getTracks().forEach(track => track.stop())
      liveAudioStreamRef.current = null
      setLiveInputLevel(0)
      const audioContext = liveAudioContextRef.current
      liveAudioContextRef.current = null
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(error => console.error('Falha ao encerrar o áudio em tempo real.', error))
      }
    }
  }

  function flushLiveAudioCapture(): Promise<boolean> {
    const processor = liveAudioProcessorRef.current
    if (!processor || !('port' in processor)) return Promise.resolve(true)
    if (liveAudioFlushPromiseRef.current) return liveAudioFlushPromiseRef.current

    const flushPromise = new Promise<boolean>(resolve => {
      const timeout = window.setTimeout(() => {
        liveAudioFlushResolverRef.current = null
        resolve(false)
      }, 1000)
      liveAudioFlushResolverRef.current = () => {
        window.clearTimeout(timeout)
        liveAudioFlushResolverRef.current = null
        resolve(true)
      }
      processor.port.postMessage('flush')
    })
    liveAudioFlushPromiseRef.current = flushPromise
    void flushPromise.finally(() => {
      if (liveAudioFlushPromiseRef.current === flushPromise) {
        liveAudioFlushPromiseRef.current = null
      }
    })
    return flushPromise
  }

  async function startLiveTranscription(preserveContext = false) {
    if (liveTranscribingRef.current) return
    if (liveFinalizing) {
      setLiveTranscriptionStatus('Aguardando a última transcrição ser concluída.')
      return
    }
    if (recording || transcribing) {
      setLiveTranscriptionStatus('Encerre a gravação ou transcrição de arquivo antes de iniciar o acompanhamento ao vivo.')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
      setLiveFollowState('INDISPONIVEL')
      setLiveTranscriptionStatus('Este navegador não oferece captura de áudio. Tente uma versão atualizada em HTTPS ou localhost.')
      return
    }

    liveTranscribingRef.current = true
    setLiveTranscribing(true)
    setLiveFollowState('PERMISSAO')
    setLiveTranscript(preserveContext ? liveTranscript : '')
    setLiveInputLevel(0)
    setLiveTranscriptionStatus('Solicitando permissão do microfone…')
    if (!preserveContext) {
      liveItemOrderRef.current = []
      liveItemTranscriptsRef.current = {}
      liveLastEvaluatedSpeechRef.current = ''
    }
    setLiveSpeechAssessment({
      message: 'Microfone conectado. Aguardando a primeira fala…',
      kind: 'waiting'
    })
    livePendingItemIdsRef.current.clear()
    liveCompletedItemIdsRef.current.clear()
    liveFailedItemIdsRef.current.clear()
    if (!preserveContext) livePendingAudioRef.current = []
    liveCurrentSegmentIdRef.current = createLiveSegmentId()
    liveStopWaitingForCommitRef.current = false
    liveFinalizingRef.current = false
    setLiveFinalizing(false)
    liveSamplesInTurnRef.current = 0
    liveSilenceSamplesRef.current = 0
    liveTurnHasSpeechRef.current = false
    livePreRollChunksRef.current = []
    livePreRollSamplesRef.current = 0
    if (liveStopTimerRef.current !== null) {
      window.clearTimeout(liveStopTimerRef.current)
      liveStopTimerRef.current = null
    }

    try {
      let audioContext = liveAudioContextRef.current
      if (!audioContext || audioContext.state === 'closed') {
        try {
          audioContext = new AudioContext({ sampleRate: LIVE_AUDIO_SAMPLE_RATE })
        } catch {
          audioContext = new AudioContext()
        }
        liveAudioContextRef.current = audioContext
      }
      void audioContext.resume().catch(error => console.error('Não foi possível iniciar o áudio do microfone.', error))
      const existingTracks = liveAudioStreamRef.current?.getAudioTracks().filter(track => track.readyState === 'live') ?? []
      const stream = existingTracks.length > 0
        ? liveAudioStreamRef.current!
        : await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            sampleRate: { ideal: LIVE_AUDIO_SAMPLE_RATE },
            sampleSize: { ideal: 16 }
          }
        })
      if (!liveTranscribingRef.current) {
        if (existingTracks.length === 0) stream.getTracks().forEach(track => track.stop())
        return
      }
      liveAudioStreamRef.current = stream
      if (existingTracks.length === 0) {
        stream.getAudioTracks().forEach(track => {
          track.addEventListener('ended', () => {
            if (liveTranscribingRef.current) {
              stopLiveTranscription()
              setLiveFollowState('INDISPONIVEL')
              setLiveTranscriptionStatus('O microfone foi desconectado pelo navegador ou pelo sistema.')
            }
          }, { once: true })
        })
      }
      livePausedRef.current = false
      if (audioContext.state !== 'running') await audioContext.resume()
      if (!liveTranscribingRef.current) {
        releaseLiveAudio()
        return
      }
      if (preserveContext && liveTranscriptionSocketRef.current?.readyState === WebSocket.OPEN) {
        setupLiveAudioCapture()
        setLiveFollowState('AGUARDANDO_FALA')
        setLiveTranscriptionStatus('Acompanhamento retomado. Microfone ativo e aguardando fala.')
        return
      }

      const socketUrl = new URL(`/ws/${encodeURIComponent(sessionId)}/transcription`, API_URL)
      socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(socketUrl)
      liveTranscriptionSocketRef.current = socket
      socket.onopen = () => {
        setLiveFollowState(preserveContext ? 'RECONEXAO' : 'INICIALIZANDO')
        setLiveTranscriptionStatus('Conectado. Preparando a transcrição em tempo real…')
        flushPendingLiveAudio(socket)
        if (liveHeartbeatRef.current !== null) window.clearInterval(liveHeartbeatRef.current)
        liveHeartbeatRef.current = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
              type: 'ping',
              timestamp: new Date().toISOString(),
            }))
          }
        }, 15000)
      }
      socket.onmessage = event => {
        if (liveTranscriptionSocketRef.current !== socket) return
        let message: {
          type?: string
          item_id?: string
          delta?: string
          transcript?: string
          message?: string
          code?: string
          fatal?: boolean
          error?: { message?: string }
        }
        try {
          message = JSON.parse(event.data) as typeof message
        } catch {
          setLiveTranscriptionStatus('O backend enviou um evento de transcrição inválido.')
          return
        }

        if (message.type === 'pong') {
          setLiveFollowState(current => current === 'RECONEXAO' ? (liveTranscribingRef.current ? 'AGUARDANDO_FALA' : 'PAUSADO') : current)
        } else if (message.type === 'session.updated' || message.type === 'transcription_session.updated') {
          if (liveTranscriptionReadyRef.current) return
          try {
            // A captura começa independentemente da transcrição. A rolagem só é
            // liberada depois que o backend confirmar um alinhamento confiável.
            setLiveFollowState('AGUARDANDO_FALA')
            setLiveTranscriptionStatus('Microfone ativo. Aguardando fala para alinhar ao roteiro…')
            setupLiveAudioCapture()
          } catch (error) {
            setLiveTranscriptionStatus(error instanceof Error ? error.message : 'Não foi possível iniciar a captura de áudio.')
            stopLiveTranscription()
          }
        } else if (message.type === 'input_audio_buffer.committed' && message.item_id) {
          setLiveFollowState('RECONHECENDO')
          setLiveTranscriptionStatus('Trecho enviado para transcrição; o microfone continua ativo.')
          if (!liveItemOrderRef.current.includes(message.item_id)) liveItemOrderRef.current.push(message.item_id)
          if (!liveCompletedItemIdsRef.current.has(message.item_id)) livePendingItemIdsRef.current.add(message.item_id)
          if (liveStopWaitingForCommitRef.current) liveStopWaitingForCommitRef.current = false
          closeLiveSocketAfterFinalTranscription()
        } else if (message.type === 'transcription.started') {
          setLiveTranscriptionStatus(
            message.message || 'Trecho recebido. Transcrevendo localmente; aguarde o resultado…'
          )
        } else if (message.type === 'transcription.partial' && message.delta) {
          const activeId = liveItemOrderRef.current.at(-1) ?? liveCurrentSegmentIdRef.current
          if (activeId) {
            liveItemTranscriptsRef.current[activeId] =
              (liveItemTranscriptsRef.current[activeId] ?? '') + message.delta
            updateLiveTranscriptAlignment()
          }
        } else if (message.type === 'conversation.item.input_audio_transcription.delta' && message.item_id && message.delta) {
          liveItemTranscriptsRef.current[message.item_id] =
            (liveItemTranscriptsRef.current[message.item_id] ?? '') + message.delta
          updateLiveTranscriptAlignment()
        } else if (message.type === 'conversation.item.input_audio_transcription.completed' && message.item_id && typeof message.transcript === 'string') {
          const transcriptionFailed = liveFailedItemIdsRef.current.delete(message.item_id)
          liveItemTranscriptsRef.current[message.item_id] = message.transcript
          setLiveFollowState(
            message.transcript.trim() && !transcriptionFailed ? 'ACOMPANHANDO' : 'AGUARDANDO_FALA'
          )
          setLiveTranscriptionStatus(
            transcriptionFailed
              ? 'O Gemini não retornou uma transcrição para este trecho. Verifique a configuração do serviço e tente novamente.'
              : message.transcript.trim()
              ? 'Transcrição recebida; acompanhando o ponto do roteiro.'
              : 'Trecho processado sem fala reconhecível. Confira o nível do microfone e tente falar mais perto.'
          )
          liveCompletedItemIdsRef.current.add(message.item_id)
          livePendingItemIdsRef.current.delete(message.item_id)
          if (!liveItemOrderRef.current.includes(message.item_id)) liveItemOrderRef.current.push(message.item_id)
          while (liveItemOrderRef.current.length > 20) {
            const oldestId = liveItemOrderRef.current.shift()
            if (oldestId) {
              delete liveItemTranscriptsRef.current[oldestId]
              liveCompletedItemIdsRef.current.delete(oldestId)
            }
          }
          updateLiveTranscriptAlignment()
          closeLiveSocketAfterFinalTranscription()
        } else if (message.type === 'error') {
          if (message.item_id) liveFailedItemIdsRef.current.add(message.item_id)
          const errorMessage = message.error?.message ?? message.message
          if (message.fatal === true) {
            setLiveFollowState('ERRO')
            setLiveTranscriptionStatus(errorMessage || 'O serviço de transcrição retornou um erro fatal.')
            liveTranscribingRef.current = false
            liveFinalizingRef.current = false
            setLiveTranscribing(false)
            setLiveFinalizing(false)
            releaseLiveAudio()
            socket.close()
          } else {
            // Falha isolada de um trecho: microfone e WebSocket continuam ativos.
            setLiveTranscriptionStatus(errorMessage || 'Falha temporária ao transcrever o trecho; a captura continua.')
            setLiveFollowState(current => (current === 'DESATIVADO' || current === 'PAUSADO' ? current : 'RECONHECENDO'))
          }
        }
      }
      socket.onerror = () => setLiveTranscriptionStatus('Falha na conexão com o serviço de transcrição.')
      socket.onclose = () => {
        if (liveTranscriptionSocketRef.current !== socket) return
        if (liveHeartbeatRef.current !== null) {
          window.clearInterval(liveHeartbeatRef.current)
          liveHeartbeatRef.current = null
        }
        const wasActive = liveTranscribingRef.current
        liveTranscriptionSocketRef.current = null
        const willReconnect = wasActive && !livePausedRef.current
        releaseLiveAudio(willReconnect)
        liveTranscribingRef.current = false
        liveFinalizingRef.current = false
        setLiveTranscribing(false)
        setLiveFinalizing(false)
        if (willReconnect) {
          setLiveFollowState('RECONEXAO')
          setLiveTranscriptionStatus('Conexão encerrada. Reconectando o acompanhamento automaticamente…')
          liveReconnectAttemptsRef.current = Math.min(liveReconnectAttemptsRef.current + 1, 5)
          if (liveReconnectTimerRef.current !== null) window.clearTimeout(liveReconnectTimerRef.current)
          const delay = Math.min(800 * 1.7 ** liveReconnectAttemptsRef.current, 8000)
          liveReconnectTimerRef.current = window.setTimeout(() => {
            liveReconnectTimerRef.current = null
            void startLiveTranscription(true)
          }, delay)
        } else if (livePausedRef.current) {
          setLiveFollowState('PAUSADO')
        }
      }
    } catch (error) {
      liveTranscribingRef.current = false
      liveFinalizingRef.current = false
      setLiveTranscribing(false)
      setLiveFinalizing(false)
      releaseLiveAudio()
      liveTranscriptionSocketRef.current?.close()
      liveTranscriptionSocketRef.current = null
      let nextState: LiveFollowState = 'ERRO'
      let message = error instanceof Error ? error.message : 'Não foi possível iniciar a transcrição em tempo real.'
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
          nextState = 'NEGADO'
          message = 'Acesso ao microfone negado. Permita o uso do microfone nas configurações do navegador.'
        } else if (error.name === 'NotFoundError' || error.name === 'NotReadableError' || error.name === 'OverconstrainedError') {
          nextState = 'INDISPONIVEL'
          message = 'Nenhum microfone disponível ou o dispositivo está em uso por outro aplicativo.'
        }
      }
      setLiveFollowState(nextState)
      setLiveTranscriptionStatus(message)
    }
  }

  async function stopLiveTranscription() {
    if (!liveTranscribingRef.current && !livePausedRef.current) return
    if (liveFinalizingRef.current) return
    if (liveTranscribingRef.current && liveAudioProcessorRef.current) {
      const flushed = await flushLiveAudioCapture()
      if (!flushed) {
        setLiveTranscriptionStatus('Não foi possível descarregar o último bloco de áudio; encerrando a captura.')
      }
    }
    if (!liveTranscribingRef.current && !livePausedRef.current) return
    livePausedRef.current = false
    liveReconnectAttemptsRef.current = 0
    if (liveReconnectTimerRef.current !== null) {
      window.clearTimeout(liveReconnectTimerRef.current)
      liveReconnectTimerRef.current = null
    }
    if (liveHeartbeatRef.current !== null) {
      window.clearInterval(liveHeartbeatRef.current)
      liveHeartbeatRef.current = null
    }
    liveTranscribingRef.current = false
    setLiveTranscribing(false)
    setLiveFollowState('DESATIVADO')
    const socket = liveTranscriptionSocketRef.current
    const hasAudioToCommit = liveTurnHasSpeechRef.current && liveSamplesInTurnRef.current > 0
    const shouldWaitForFinalTranscription = hasAudioToCommit || livePendingItemIdsRef.current.size > 0
    liveFinalizingRef.current = shouldWaitForFinalTranscription
    liveStopWaitingForCommitRef.current = hasAudioToCommit
    setLiveFinalizing(shouldWaitForFinalTranscription)
    if (hasAudioToCommit && socket?.readyState === WebSocket.OPEN) {
      sendOrQueueLiveMessage(socket, {
        type: 'commit',
        segmentId: liveCurrentSegmentIdRef.current,
      })
      liveCurrentSegmentIdRef.current = createLiveSegmentId()
    }
    liveSamplesInTurnRef.current = 0
    liveTurnHasSpeechRef.current = false
    livePreRollChunksRef.current = []
    livePreRollSamplesRef.current = 0
    releaseLiveAudio()
    setLiveTranscriptionStatus(shouldWaitForFinalTranscription
      ? 'Microfone encerrado. Aguardando a transcrição local; o primeiro trecho pode demorar…'
      : 'Acompanhamento encerrado.')
    if (liveStopTimerRef.current !== null) window.clearTimeout(liveStopTimerRef.current)
    liveStopTimerRef.current = window.setTimeout(() => {
      liveTranscriptionSocketRef.current?.close()
      liveStopTimerRef.current = null
    }, shouldWaitForFinalTranscription ? 180_000 : 0)
  }

  async function pauseLiveTranscription() {
    if (!liveTranscribingRef.current) return
    if (liveFinalizingRef.current) return
    if (liveAudioProcessorRef.current) {
      const flushed = await flushLiveAudioCapture()
      if (!flushed) {
        setLiveTranscriptionStatus('Não foi possível descarregar o último bloco de áudio; encerrando a captura.')
      }
    }
    if (!liveTranscribingRef.current) return
    const socket = liveTranscriptionSocketRef.current
    if (liveTurnHasSpeechRef.current && liveSamplesInTurnRef.current > 0 && socket?.readyState === WebSocket.OPEN) {
      sendOrQueueLiveMessage(socket, {
        type: 'commit',
        segmentId: liveCurrentSegmentIdRef.current,
      })
      liveCurrentSegmentIdRef.current = createLiveSegmentId()
    }
    livePausedRef.current = true
    liveTranscribingRef.current = false
    setLiveTranscribing(false)
    setLiveFollowState('PAUSADO')
    liveSamplesInTurnRef.current = 0
    liveSilenceSamplesRef.current = 0
    liveTurnHasSpeechRef.current = false
    livePreRollChunksRef.current = []
    livePreRollSamplesRef.current = 0
    releaseLiveAudio()
    setLiveTranscriptionStatus('Acompanhamento pausado. Posição, transcrição e histórico foram preservados.')
  }

  function resumeLiveTranscription() {
    if (!livePausedRef.current) return
    void startLiveTranscription(true)
  }

  async function startAudioRecording() {
    if (liveTranscribingRef.current) {
      setTranscriptionStatus('Encerre o acompanhamento ao vivo antes de gravar um arquivo.')
      return
    }
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setTranscriptionStatus('Este navegador não oferece gravação de áudio. Tente uma versão atualizada em HTTPS ou localhost.')
      return
    }

    let stream: MediaStream | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          sampleRate: { ideal: LIVE_AUDIO_SAMPLE_RATE }
        }
      })
      const supportedMimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
        .find(mimeType => MediaRecorder.isTypeSupported(mimeType))
      const recorder = supportedMimeType
        ? new MediaRecorder(stream, { mimeType: supportedMimeType })
        : new MediaRecorder(stream)
      const recordingMimeType = recorder.mimeType.toLowerCase()
      if (!recordingMimeType.startsWith('audio/webm') && !recordingMimeType.startsWith('audio/mp4')) {
        stream.getTracks().forEach(track => track.stop())
        setTranscriptionStatus('Este navegador grava em um formato não compatível. Use Chrome, Edge ou Safari atualizado.')
        return
      }

      mediaStreamRef.current = stream
      mediaRecorderRef.current = recorder
      recordingChunksRef.current = []
      setAudioFile(null)
      setAudioTranscript('')
      setTranscriptionStatus('Gravando pelo microfone…')

      recorder.ondataavailable = event => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data)
      }
      recorder.onerror = () => {
        recorder.onstop = null
        mediaStreamRef.current?.getTracks().forEach(track => track.stop())
        mediaStreamRef.current = null
        mediaRecorderRef.current = null
        setRecording(false)
        setTranscriptionStatus('Não foi possível gravar o áudio. Verifique o microfone e tente novamente.')
      }
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || recordingChunksRef.current[0]?.type || 'audio/webm'
        const extension = mimeType.includes('mp4') ? 'mp4' : 'webm'
        const recordingFile = new File(
          recordingChunksRef.current,
          `gravacao-microfone.${extension}`,
          { type: mimeType }
        )
        mediaStreamRef.current?.getTracks().forEach(track => track.stop())
        mediaStreamRef.current = null
        mediaRecorderRef.current = null
        setRecording(false)
        if (recordingFile.size === 0) {
          setTranscriptionStatus('Nenhum áudio foi capturado. Grave novamente e fale próximo ao microfone.')
          return
        }
        if (recordingFile.size > 25 * 1024 * 1024) {
          setTranscriptionStatus('A gravação excede o limite de 25 MB. Faça uma gravação mais curta.')
          return
        }
        setAudioFile(recordingFile)
        setTranscriptionStatus('Gravação concluída. Envie-a para transcrição.')
      }
      recorder.start()
      setRecording(true)
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop())
      mediaStreamRef.current = null
      mediaRecorderRef.current = null
      const message = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Acesso ao microfone negado. Permita o uso do microfone nas configurações do navegador.'
        : error instanceof Error ? error.message : 'Não foi possível acessar o microfone.'
      setTranscriptionStatus(message)
    }
  }

  function stopAudioRecording() {
    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
      setTranscriptionStatus('Finalizando a gravação…')
    }
  }

  if (mobilePresenter) return <MobileTeleprompter
    revision={latestStateRef.current.revision}
    story={story}
    page={page}
    pageIndex={pageIndex}
    nextPage={nextPageInStory}
    nextStory={nextStory}
    globalPage={globalPage}
    totalPages={totalPages}
    progressPercent={progressPercent}
    scrollPosition={scrollPosition}
    spokenCursorWord={spokenCursorWord}
    spokenProgressRevision={spokenProgress?.revision ?? 0}
    fontSize={fontSize}
    speed={speed}
    paused={paused}
    operatorOverride={operatorOverride}
    speechMetrics={speechMetrics}
    speechAssessment={liveSpeechAssessment}
    liveTranscript={liveTranscript}
    liveFollowLabel={liveFollowStateLabel(liveFollowState)}
    liveTranscribing={liveTranscribing}
    livePaused={liveFollowState === 'PAUSADO'}
    liveFinalizing={liveFinalizing}
    liveInputLevel={liveInputLevel}
    liveTranscriptionStatus={liveTranscriptionStatus}
    resumeAiStatus={resumeAiStatus}
    onStartLiveTranscription={() => void startLiveTranscription()}
    onPauseLiveTranscription={() => void pauseLiveTranscription()}
    onResumeLiveTranscription={resumeLiveTranscription}
    onStopLiveTranscription={() => void stopLiveTranscription()}
    onResumeAiFollow={() => void resumeAiFollow()}
    onToggleReading={toggleReading}
    onPreviousPage={previousPage}
    onNextPage={nextPage}
    onMoveReadingPoint={moveReadingPoint}
    onFontSize={changeMobileFontSize}
    onSpeed={changeMobileSpeed}
    onScrollPosition={setScrollPosition}
  />

  return <div className="app">
    <header className="topbar">
      <div className="brand" aria-label="Dicta">
        <div className="brand-lockup">
          <div className="brand-title-row">
            <strong>Dicta</strong>
            <span>Console do operador</span>
          </div>
          <p className="brand-signature">Você dita. O Dicta acompanha.</p>
        </div>
      </div>
      <div className="top-meta"><span className="environment">SESSÃO {sessionId}</span><span className={`connection ${realtime.status === 'connected' ? 'online' : ''}`}>● {realtime.status === 'connected' ? 'Tempo real · conectado' : realtime.status === 'reconnecting' ? 'Reconectando…' : realtime.status === 'offline' ? 'Servidor indisponível' : 'Conectando…'}</span><button className="secondary small" onClick={openMobilePresenter}>Abrir teleprompter mobile</button></div>
    </header>

    <nav className="tabs" aria-label="Navegação principal">
      {(['Preparar roteiro', 'Editor de roteiro', 'Operação ao vivo', 'Improvisos', 'Leitura ampliada', 'Apresentador'] as Tab[]).map(item =>
        <button key={item} className={`tab ${tab === item ? 'active' : ''}`} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)}>
          {item === 'Apresentador' ? 'Teleprompter' : item}
          {item === 'Improvisos' && improvisationEvents.length > 0 && <span className="tab-count">{improvisationEvents.length}</span>}
        </button>)}
      <div className="station">Sessão {sessionId}</div>
    </nav>

    {tab === 'Preparar roteiro' && <main className="page-wrap">
      <div className="page-title"><div><p className="eyebrow">CONFIGURAÇÃO E IMPORTAÇÃO</p><h1>Preparar a operação</h1><p>Revise o arquivo do espelho antes de compartilhá-lo com as telas conectadas à sessão.</p></div><span className="date-label">Sessão · {sessionId}</span></div>
      <div className="setup-grid">
        <section className="panel connection-panel"><h3>Preparar roteiro</h3>
          <div className="notice">Importação por arquivo<p>Este produto não se conecta a sistemas editoriais externos. Use um arquivo JSON para carregar o espelho e revisar a prévia antes de compartilhar o roteiro com a sessão.</p></div>
          <label>Carregar arquivo do espelho (.json)<input type="file" accept=".json,application/json" onChange={event => void handleRundownFileChange(event)} /></label>
          <p className="tiny muted">Aceita um array de matérias ou um objeto com a propriedade <code>stories</code>. Títulos, sequência, páginas e campos editoriais são preservados.</p>
          {importFileName && <p className="tiny muted">Arquivo: {importFileName}</p>}
          {importStatus && <div className={`notice ${importStatus.includes('importadas') || importStatus.includes('Prévia pronta') ? 'success' : 'warning'}`} role="status">{importStatus}</div>}
        </section>
        <section className="panel import-panel"><div className="panel-heading"><h3>Prévia do espelho</h3><span className="tiny muted">{importStories ? 'ARQUIVO SELECIONADO' : 'ROTEIRO ATUAL'}</span></div>
          <div className="table-heading"><div><h3>Matérias e ordem de leitura</h3><p className="muted">{previewStories.length} matérias · {previewPageCount} páginas</p></div></div>
          <div className="data-table"><div className="table-row table-head"><span>ID</span><span>MATÉRIA</span><span>CATEGORIA</span><span>PÁGINAS</span></div>{previewStories.map(s => <div className="table-row" key={s.id}><span>{s.code}</span><span>{s.headline}</span><span>{s.category}</span><span>{s.pages.length}</span></div>)}</div>
          <div className="import-bottom"><span className="success-text">✓ {previewPageCount} páginas na prévia</span><button className="primary" disabled={importing} onClick={() => void importRundown()}>{importing ? 'Importando…' : '↓ Importar espelho e abrir operação'}</button></div>
        </section>
      </div>
    </main>}

    {tab === 'Editor de roteiro' && <main className="page-wrap">
      <div className="page-title"><div><p className="eyebrow">EDIÇÃO DO ROTEIRO</p><h1>Editor de roteiro</h1><p>As alterações são salvas e sincronizadas com as telas da sessão em tempo real.</p></div><span className="date-label">{realtime.status === 'connected' ? 'Sincronização ativa' : 'Modo manual · aguardando conexão'}</span></div>
      <div className="script-editor-layout">
        <section className="panel script-editor-main">
          <div className="script-editor-title">
            <label>Retranca / título da matéria<input aria-label="Título da matéria" value={story.headline} onChange={event => updateCurrentStory({ headline: event.target.value })} /></label>
            <label>Código<input aria-label="Código da matéria" value={story.code} onChange={event => updateCurrentStory({ code: event.target.value })} /></label>
          </div>
          <div className="script-editor-title">
            <label>Retranca da página<input aria-label="Retranca da página" value={page.title} onChange={event => updateCurrentPage({ title: event.target.value })} /></label>
            <label>Identificação editorial<input aria-label="Identificação editorial da página" value={page.label} onChange={event => updateCurrentPage({ label: event.target.value })} /></label>
          </div>
          <ScriptEditor
            label="Texto do roteiro"
            html={page.bodyHtml}
            text={page.text}
            onChange={(html, text) => updateCurrentPage({ bodyHtml: html, text })}
            onClearPage={clearCurrentPageMarkings}
            onClearStory={clearSelectedStoryMarkings}
            onClearRundown={clearRundownMarkings}
            onBeforeClearSelection={snapshotForMarkingUndo}
            onUndo={undoMarkingCleanup}
            onRedo={redoMarkingCleanup}
          />
          <ScriptEditor
            label="Texto complementar"
            html={page.secondaryHtml}
            text={page.secondary ?? ''}
            onChange={(html, text) => updateCurrentPage({ secondaryHtml: html, secondary: text })}
            onClearPage={clearCurrentPageMarkings}
            onClearStory={clearSelectedStoryMarkings}
            onClearRundown={clearRundownMarkings}
            onBeforeClearSelection={snapshotForMarkingUndo}
            onUndo={undoMarkingCleanup}
            onRedo={redoMarkingCleanup}
          />
          <div className="script-editor-toolbar">
            <button className="secondary" onClick={() => setTab('Apresentador')}>Abrir tela do TP</button>
            <span className="muted">{realtime.status === 'connected' ? '● Alterações sincronizadas' : '● Alterações mantidas localmente até reconectar'}</span>
          </div>
        </section>
        <aside className="panel script-editor-sidebar">
          <div className="panel-heading"><h3>Matérias</h3><span className="tiny muted">{editorialStories.length}</span></div>
          <div className="rundown-list">{editorialStories.map((item, index) =>
            <div
              key={item.id}
              className={`rundown-item reorder-story-row ${selectedStory === index ? 'selected' : ''}`}
              draggable
              onDragStart={() => setDraggedStoryId(item.id)}
              onDragOver={event => event.preventDefault()}
              onDrop={() => {
                if (draggedStoryId) moveStoryById(draggedStoryId, index)
                setDraggedStoryId(null)
              }}
              onDragEnd={() => setDraggedStoryId(null)}
            >
              <button type="button" className="reorder-story-select" aria-pressed={selectedStory === index} onClick={() => chooseStory(index)}>
                <span className="rundown-code">{item.code}</span><span className="rundown-copy"><strong>{item.headline}</strong><small>{item.pages.length} página(s)</small></span>
              </button>
              <button type="button" className="reorder-control" aria-label={`Mover ${item.headline} para cima`} disabled={index === 0} onClick={() => moveStoryUp(index)}>↑</button>
              <button type="button" className="reorder-control" aria-label={`Mover ${item.headline} para baixo`} disabled={index === editorialStories.length - 1} onClick={() => moveStoryDown(index)}>↓</button>
            </div>)}
          </div>
          <div className="panel-heading"><h3>Páginas</h3><span className="tiny muted">{story.pages.length}</span></div>
          <div className="editor-page-list">{story.pages.map((item, index) =>
            <div
              key={item.id}
              className={`editor-page-row ${pageIndex === index ? 'selected' : ''}`}
              data-page-id={item.id}
              draggable
              onDragStart={() => setDraggedPageId(item.id)}
              onDragOver={event => event.preventDefault()}
              onDrop={() => {
                if (!draggedPageId) return
                const from = story.pages.findIndex(pageItem => pageItem.id === draggedPageId)
                moveStoryPage(from, index)
                setDraggedPageId(null)
              }}
              onDragEnd={() => setDraggedPageId(null)}
            >
              <button type="button" className="editor-page-select" aria-pressed={pageIndex === index} onClick={() => choosePage(index)}>{index + 1}. {item.title}</button>
              <button type="button" className="editor-page-move" aria-label={`Mover ${item.title} para cima`} title="Mover para cima" disabled={index === 0} onClick={() => movePageUp(index)}>↑</button>
              <button type="button" className="editor-page-move" aria-label={`Mover ${item.title} para baixo`} title="Mover para baixo" disabled={index === story.pages.length - 1} onClick={() => movePageDown(index)}>↓</button>
            </div>)}
          </div>
          <p className="tiny muted">A ordem das páginas pode ser alterada sem trocar de página: a leitura permanece presa à página atual. Marca-texto indica ênfase. Sublinhado azul identifica nota coberta.</p>
        </aside>
      </div>
    </main>}

    {tab === 'Operação ao vivo' && <main className="page-wrap">
      <div className="page-title"><div><p className="eyebrow">ACOMPANHAMENTO DA LEITURA</p><h1>Operação ao vivo</h1><p>Edite o roteiro, escolha a matéria e controle manualmente a leitura.</p></div><div className="edition"><strong>{story.headline}</strong><span>Sessão {sessionId} · {totalPages} páginas no espelho</span></div></div>
      {aiFollowingSuspended && (
        <section className="dr-resume-panel" role="alert" aria-live="polite">
          <div>
            <strong>{speechMetrics?.source === 'operator' ? 'Acompanhamento da IA suspenso' : 'A IA tem uma sugestão pendente'}</strong>
            <p>O controle manual está ativo e a voz não move mais página, matéria ou posição. Revise o ponto atual e retome a IA quando quiser; nada é aplicado automaticamente.</p>
            {resumeAiStatus && <small role="status">{resumeAiStatus}</small>}
          </div>
          <button className="primary" onClick={() => void resumeAiFollow()}>Retomar acompanhamento da IA</button>
        </section>
      )}
      <div className="live-grid">
        <aside className="panel rundown"><div className="panel-heading"><h3>Espelho do jornal</h3><span className={`pill ${realtime.status === 'connected' ? 'green' : 'yellow'}`}>● {realtime.status === 'connected' ? 'Sincronizado' : 'Sincronização local'}</span></div><p className="tiny muted">Bloco A · {editorialStories.length} matérias · {totalPages} páginas</p>
          <div className="rundown-list">{editorialStories.map((s, i) => <button key={s.id} className={`rundown-item ${selectedStory === i ? 'selected' : ''}`} aria-pressed={selectedStory === i} onClick={() => chooseStory(i)}><span className="rundown-code">{s.code}</span><span className="rundown-copy"><strong>{s.headline}</strong><small>{s.category} · {s.pages.length} pág.</small>{(s.alertLevel === 'critical' || s.alertLevel === 'attention') && <em className={`rundown-alert ${s.alertLevel}`}>{s.alertLevel === 'critical' ? 'Alerta importante' : 'Atenção editorial'}</em>}</span>{selectedStory === i && <span className="now">No ar</span>}</button>)}</div>
        </aside>
        <section className="panel prompter-panel">
          <div className="prompter-head"><div><span className="pill green">● No ar · {story.code}</span><span className="pill editorial-category">{story.category} · Tom {story.tone}</span><strong>{story.headline}</strong><small>{story.pages.length} página(s) · Revisão {latestStateRef.current.revision ?? 0}</small></div><div className="operator-page-picker"><label>Página atual<select aria-label="Selecionar página da matéria" value={pageIndex} onChange={e => choosePage(Number(e.target.value))}>{story.pages.map((item, index) => <option key={item.id} value={index}>{index + 1}. {item.title}</option>)}</select></label><div className="page-count">Página {pageIndex + 1} de {story.pages.length}<br/><span>Página geral {globalPage}/{totalPages}</span></div></div></div>
          <div className="script-area">
            <div className="script-label">{page.label} <span>· {story.category.toUpperCase()} · TOM {story.tone.toUpperCase()}</span></div>
            {(story.alertLevel === 'critical' || story.alertLevel === 'attention') && <div className={`editorial-alert compact ${story.alertLevel}`}><strong>{story.category} · {story.tone}</strong><p>{story.guidance}</p></div>}
            <div className="retranque" style={{ fontSize: `${fontSize}px` }}>{story.headline} · {page.title}</div>
            <div style={{ fontSize: `${fontSize}px` }}><ScriptText className="script-content" html={page.bodyHtml} text={page.text} /></div>
            {page.secondary && <div style={{ fontSize: `${fontSize}px` }}><ScriptText className="script-content" html={page.secondaryHtml} text={page.secondary} /></div>}
            <span className="script-keywords">Palavras-chave: {page.keywords.join(' · ')}</span>
          </div>
          <div className="prompter-footer"><span>Página {pageIndex + 1} de {story.pages.length}</span><div className="progress"><span style={{width: `${progressPercent}%`}} /></div><span>{globalPage}/{totalPages} · {Math.round(progressPercent)}%</span><button className="secondary small" onClick={() => setShowExpanded(true)}>↗ Ampliar</button></div>
        </section>
        <aside className="panel voice-panel">
          <h3>Transcrição de áudio</h3>
          <p className="muted">Compara os trechos reconhecidos ao roteiro e sinaliza possíveis omissões, repetições, retomadas e improvisos.</p>
          <p className="tiny muted">Reconhecimento de voz: Gemini Live (provedor único).</p>
          {asrStatus
            ? <div className="asr-status-list">{asrStatus.engines.map(engine =>
                <span key={engine.name} className={`pill ${engine.available ? 'green' : 'yellow'}`}>{engine.name}: {engine.state}</span>
              )}</div>
            : <p className="tiny muted">Status da ASR indisponível no momento.</p>}
          <div className="audio-record-controls">
            <button className="primary full" disabled={liveTranscribing || liveFinalizing || liveFollowState === 'PAUSADO'} onClick={() => void startLiveTranscription()}>{liveTranscribing ? liveFollowStateLabel(liveFollowState) : liveFinalizing ? 'Finalizando transcrição…' : 'Acompanhamento de fala'}</button>
            {liveFollowState === 'PAUSADO'
              ? <button className="secondary full" onClick={resumeLiveTranscription}>Retomar acompanhamento</button>
              : <button className="secondary full" disabled={!liveTranscribing} onClick={pauseLiveTranscription}>Pausar acompanhamento</button>}
            <button className="secondary full" disabled={!liveTranscribing && liveFollowState !== 'PAUSADO'} onClick={stopLiveTranscription}>Encerrar acompanhamento</button>
          </div>
          {liveTranscriptionStatus && <p className="transcription-status" role="status" aria-live="polite">{liveTranscriptionStatus}</p>}
          <p className="tiny muted">{liveFollowStateLabel(liveFollowState)} · PPM {speechMetrics?.ppm ? Math.round(speechMetrics.ppm) : '—'} · Improvisos {speechEvents.filter(event => event.intent === 'improvisation').length}</p>
          {liveTranscript && <div className="live-transcript-preview">{liveTranscript}</div>}
          <div className="audio-record-controls">
            <button className="primary full" disabled={recording || transcribing || liveTranscribing} onClick={() => void startAudioRecording()}>{recording ? 'Gravando pelo microfone…' : 'Gravar para transcrever depois'}</button>
            <button className="secondary full" disabled={!recording || transcribing} onClick={stopAudioRecording}>Encerrar gravação</button>
          </div>
          <label className="audio-upload">Arquivo de áudio<input type="file" accept=".mp3,.mp4,.mpeg,.mpga,.m4a,.wav,.webm" disabled={recording || transcribing || liveTranscribing} onChange={event => {
            const selectedFile = event.target.files?.[0] ?? null
            if (selectedFile && selectedFile.size > 25 * 1024 * 1024) {
              setAudioFile(null)
              setTranscriptionStatus('O arquivo de áudio excede o limite de 25 MB.')
              event.target.value = ''
              return
            }
            setAudioFile(selectedFile)
            setTranscriptionStatus('')
          }} /></label>
          <p className="tiny muted">MP3, MP4, MPEG, MPGA, M4A, WAV ou WEBM · máximo 25 MB</p>
          <button className="primary full" disabled={!audioFile || recording || transcribing || liveTranscribing} onClick={() => void transcribeAudio()}>{transcribing ? 'Transcrevendo…' : 'Enviar áudio e transcrever'}</button>
          {transcriptionStatus && <p className="transcription-status" role="status" aria-live="polite">{transcriptionStatus}</p>}
          {audioTranscript && <div className="audio-transcript">
            <label>Texto transcrito<textarea value={audioTranscript} onChange={event => setAudioTranscript(event.target.value)} rows={6} /></label>
            <button className="secondary full" onClick={() => updateCurrentPage({ text: audioTranscript, bodyHtml: undefined })}>Usar no texto da página atual</button>
          </div>}
          <button className="secondary full" onClick={() => setTab('Editor de roteiro')}>Abrir editor</button>
        </aside>
      </div>
      <section className="panel editorial-panel">
        <div className="panel-heading"><div><p className="eyebrow">IDENTIFICAÇÃO EDITORIAL</p><h3>Classificação da matéria selecionada</h3></div></div>
        <div className="editorial-current"><div className={`editorial-alert ${story.alertLevel || 'none'}`}><strong>{story.alertLevel === 'critical' ? 'ALERTA EDITORIAL IMPORTANTE' : story.alertLevel === 'attention' ? 'ATENÇÃO EDITORIAL' : 'ORIENTAÇÃO EDITORIAL'}</strong><p>{story.guidance || 'Revise a chamada e o tom antes de iniciar a leitura.'}</p></div><div className="next-story-preview"><span className="tiny muted">PRÓXIMA MATÉRIA · PRÉVIA</span>{nextStory ? <><strong>{nextStory.headline}</strong><span>{nextStory.category} · Tom: {nextStory.tone}</span><p>{nextStory.pages[0]?.text}</p></> : <strong className="next-story-empty">Fim do espelho</strong>}</div></div>
        <details className="editorial-review"><summary><span>Editar chamada e classificação</span><span className={`pill ${classificationSaved ? 'green' : 'yellow'}`}>{classificationSaved ? 'Classificação salva' : 'Alterações não salvas'}</span></summary><div className="editorial-form">
          <label>Chamada / título descritivo<input value={story.headline} onChange={e => updateCurrentStory({ headline: e.target.value })} /></label>
          <label>Categoria editorial<select value={story.category} onChange={e => { const category = e.target.value as Story['category']; const defaults: Record<string, {tone:string; guidance:string; alertLevel:'none'|'attention'|'critical'}> = { 'Notícia séria': {tone:'Sóbrio',guidance:'Manter expressão séria, ritmo estável e linguagem respeitosa.',alertLevel:'attention'}, 'Falecimento': {tone:'Sóbrio e respeitoso',guidance:'Notícia de falecimento: evitar sorriso e tom celebratório. Manter postura respeitosa.',alertLevel:'critical'}, 'Política': {tone:'Informativo e neutro',guidance:'Manter neutralidade e separar fatos de opiniões.',alertLevel:'attention'}, 'Previsão do tempo': {tone:'Natural e informativo',guidance:'Tom acessível, sem exagerar a expressividade.',alertLevel:'none'}, 'Conteúdo leve': {tone:'Leve',guidance:'Tom natural e acolhedor, adequado ao conteúdo.',alertLevel:'none'}, 'Cidade': {tone:'Informativo',guidance:'Destacar o impacto do assunto para a população.',alertLevel:'none'}, 'Economia': {tone:'Objetivo',guidance:'Dar atenção aos números e aos seus impactos.',alertLevel:'none'}, 'Cultura': {tone:'Informativo',guidance:'Apresentar contexto e relevância cultural.',alertLevel:'none'} }; updateCurrentStory({ category, ...(defaults[category] || {}) }) }}><option>Notícia séria</option><option>Falecimento</option><option>Política</option><option>Previsão do tempo</option><option>Conteúdo leve</option><option>Cidade</option><option>Economia</option><option>Cultura</option></select></label>
          <label>Tom editorial definido pelo operador<input value={story.tone} onChange={e => updateCurrentStory({ tone: e.target.value })} placeholder="Ex.: sóbrio, neutro, acolhedor" /></label>
          <label>Nível de alerta<select value={story.alertLevel || 'none'} onChange={e => updateCurrentStory({ alertLevel: e.target.value as Story['alertLevel'] })}><option value="none">Sem alerta</option><option value="attention">Atenção editorial</option><option value="critical">Alerta importante</option></select></label>
          <label className="editorial-guidance">Orientação para o apresentador<textarea value={story.guidance} onChange={e => updateCurrentStory({ guidance: e.target.value })} rows={2} /></label>
        </div>
        <div className="editorial-actions"><span className="tiny muted">A classificação é manual e fica salva neste navegador.</span><button className="primary" onClick={saveClassification}>Salvar classificação</button></div></details>
      </section>
      <div className="control-bar"><div className="transport"><button className="secondary" onClick={previousPage}>◁ Anterior</button><button className="primary" onClick={toggleReading}>{paused ? '▶ Retomar' : 'Ⅱ Pausar'}</button><button className="secondary" onClick={nextPage}>▷ Próxima</button></div><button className={`secondary ${operatorOverride ? 'manual-active' : ''}`} onClick={() => { takeManualControl(); setTab('Operação ao vivo') }}>Assumir controle manual</button><button className="secondary return" onClick={() => { chooseStory(0); setPaused(false); realtime.sendCommand('resume', { selectedStory: 0, pageIndex: 0, scrollPosition: 0, paused: false, operatorOverride: false }) }}>↶ Retomar roteiro</button><details className="control-options"><summary>Ajustes de leitura · {speed.toFixed(1)}x · {fontSize} px</summary><div className="control-options-content"><div className="setting"><span>VELOCIDADE</span><button className="mini" onClick={() => setSpeed(Math.max(.5, +(speed - .1).toFixed(1)))}>−</button><strong>{speed.toFixed(1)}x</strong><button className="mini" onClick={() => setSpeed(Math.min(2, +(speed + .1).toFixed(1)))}>+</button><div className="range"><span style={{width:`${(speed-.5)/1.5*100}%`}}/></div></div><div className="setting"><span>FONTE</span><button className="mini" onClick={() => setFontSize(Math.max(24, fontSize - 2))}>A−</button><strong>{fontSize} px</strong><button className="mini" onClick={() => setFontSize(Math.min(60, fontSize + 2))}>A+</button></div></div></details></div>
      {paused && <div className="pause-banner">Leitura pausada. O operador mantém o controle da página atual.</div>}
    </main>}

    {tab === 'Improvisos' && <main className="page-wrap">
      <div className="page-title"><div><p className="eyebrow">REVISÃO EDITORIAL</p><h1>Registro de improvisos</h1><p>Os eventos vêm do alinhamento entre fala e roteiro realizado no backend, com confiança e estabilização.</p></div><div className="edition"><strong>Sessão {sessionId}</strong><span>{speechEvents.length} evento(s) de fala registrado(s)</span></div></div>
      <div className="review-grid">
        <aside className="panel review-sidebar"><h3>Nesta sessão</h3>
          <label className="review-filter-label">Filtrar por matéria<select value={filter} onChange={e => setFilter(e.target.value)}><option>Todas as matérias</option>{editorialStories.map(s => <option key={s.id}>{s.headline}</option>)}</select></label>
          <label className="review-filter-label">Ordem<select value={improvOrder} onChange={e => setImprovOrder(e.target.value === 'desc' ? 'desc' : 'asc')}><option value="asc">Cronológica (1 → N)</option><option value="desc">Mais recentes primeiro</option></select></label>
          {filteredImprovisations.length > 0
            ? filteredImprovisations.map((event, idx) => {
              const eventStory = editorialStories.find(item => item.id === event.storyId)
              const eventPage = eventStory?.pages.find(item => item.id === event.pageId)
              const isReviewed = reviewedEventIds.includes(event.id)
              const orderLabel = event.chronologicalIndex ?? idx + 1
              return <div className="review-event" key={event.id}>
                <div className="event-top"><strong>#{orderLabel} · {event.createdAt ? new Date(event.createdAt).toLocaleTimeString('pt-BR') : '—'}</strong><span className={`pill ${isReviewed ? 'green' : 'yellow'}`}>{isReviewed ? 'Revisado' : 'Pendente'}</span></div>
                <strong>{eventStory?.headline ?? 'Matéria não identificada'}</strong>
                <p>Evento #{event.id} · {event.pageLabel || eventPage?.label || 'Página'} · confiança {Math.round(event.confidence * 100)}%</p>
                <small>{event.message}</small>
                <button className="secondary small" onClick={() => void deleteSpeechEvent(event.id)}>Excluir</button>
              </div>
            })
            : <p className="tiny muted">Nenhum improviso registrado para este filtro.</p>}
          <button className="secondary full" onClick={() => void refreshSpeechEvents()}>Atualizar eventos</button>
          {eventsStatus && <p className="transcription-status" role="status">{eventsStatus}</p>}
          <details className="review-stats-details"><summary>Resumo da sessão</summary><div className="review-stats">
            <span>IMPROVISOS <b>{improvisationEvents.length}</b></span>
            <span>Revisados <b>{improvisationEvents.filter(event => reviewedEventIds.includes(event.id)).length}</b></span>
            <span>Pendentes <b>{improvisationEvents.filter(event => !reviewedEventIds.includes(event.id)).length}</b></span>
          </div></details>
        </aside>
        <section className="review-main">
          <div className="panel import-bottom">
            <span className="tiny muted">Exclusões em massa</span>
            <div className="note-actions">
              <button className="secondary" onClick={() => void deleteCurrentPageEvents()}>Excluir desta página</button>
              <button className="secondary" onClick={() => void deleteCurrentStoryEvents()}>Excluir desta matéria</button>
            </div>
          </div>
          {filteredImprovisations.length > 0
            ? filteredImprovisations.map((event, idx) => {
              const eventStory = editorialStories.find(item => item.id === event.storyId)
              const eventPageIndex = eventStory?.pages.findIndex(item => item.id === event.pageId) ?? -1
              const eventPage = eventPageIndex >= 0 ? eventStory?.pages[eventPageIndex] : undefined
              const isReviewed = reviewedEventIds.includes(event.id)
              const orderLabel = event.chronologicalIndex ?? idx + 1
              const pageDisplay = event.pageLabel || eventPage?.label || (eventPageIndex >= 0 ? `Página ${eventPageIndex + 1}` : 'Página não identificada')
              const positionDisplay = typeof event.positionPercent === 'number'
                ? `${Math.round(event.positionPercent)}%${typeof event.cursorWord === 'number' && typeof event.totalWords === 'number' ? ` (palavra ${event.cursorWord}/${event.totalWords})` : ''}`
                : 'Posição aproximada indisponível'
              return <article className="panel" key={event.id}>
                <div className="review-title"><div><h2>#{orderLabel} · {eventStory?.code ? `${eventStory.code} · ` : ''}{eventStory?.headline ?? 'Matéria não identificada'}</h2><p className="muted">Evento #{event.id} · {pageDisplay} · {event.createdAt ? new Date(event.createdAt).toLocaleString('pt-BR') : 'horário indisponível'}</p></div><span className={`pill ${isReviewed ? 'green' : 'yellow'}`}>● {ASR_INTENT_LABELS[event.intent] ?? event.intent}</span></div>
                <div className="event-metadata">
                  <span>ROTEIRO<strong>{eventStory?.code ?? event.storyId ?? '—'}</strong></span>
                  <span>PÁGINA<strong>{event.pageTitle || eventPage?.title || pageDisplay}</strong></span>
                  <span>POSIÇÃO NO ROTEIRO<strong>{positionDisplay}</strong></span>
                  <span>ORDEM CRONOLÓGICA<strong>#{orderLabel}</strong></span>
                </div>
                {event.previousText ? <div className="review-quote"><span>TRECHO ANTERIOR</span><p>“{event.previousText}”</p></div> : (event.originalText && <div className="review-quote"><span>TRECHO ORIGINAL</span><p>“{event.originalText}”</p></div>)}
                <div className="transcript-box"><span>TRECHO TRANSCRITO · IMPROVISO</span><p>“{event.improvisedText || event.spokenText || event.transcript || event.message}”</p></div>
                {event.nextText && <div className="review-quote"><span>TRECHO POSTERIOR</span><p>“{event.nextText}”</p></div>}
                <p className="tiny muted">Confiança do alinhamento: {Math.round(event.confidence * 100)}% · {event.message}</p>
                <button className={isReviewed ? 'secondary' : 'primary'} onClick={() => toggleReviewedEvent(event.id)}>{isReviewed ? 'Reabrir revisão' : '✓ Marcar como revisado'}</button>
                <button className="secondary" onClick={() => void deleteSpeechEvent(event.id)}>Excluir anotação</button>
              </article>
            })
            : <div className="panel review-empty" role="status"><strong>Nenhum improviso registrado nesta sessão</strong><p>Os eventos aparecem aqui quando o alinhamento identificar fala fora dos roteiros carregados.</p></div>}
          <article className="panel note-panel"><h3>Anotação do operador</h3><textarea value={operatorNote} onChange={e => setOperatorNote(e.target.value)} rows={4} placeholder="Registre o contexto editorial dos improvisos desta sessão." /><div className="note-actions"><span className="success-text">● Exportação local em JSON</span><button className="secondary" disabled={filteredImprovisations.length === 0} onClick={exportImprovisations}>↓ Exportar registro</button></div></article>
        </section>
      </div>
    </main>}

    {tab === 'Leitura ampliada' && <main className="page-wrap expanded-wrap">
      <div className="page-title"><div><p className="eyebrow">MODO DO APRESENTADOR</p><h1>Leitura ampliada</h1><p>Modo de manipulador · Controles essenciais sempre visíveis.</p></div><span className={`pill ${realtime.status === 'connected' ? 'green' : 'yellow'}`}>● {realtime.status === 'connected' ? 'Sincronizado' : 'Leitura local'}</span></div>
      <div className="expanded-grid"><section className="panel expanded-script"><div className="prompter-head"><div><span className="pill green">● No ar · {story.code}</span><span className="pill editorial-category">{story.category} · Tom {story.tone}</span><strong>{story.headline}</strong></div><span className="page-count">Página {pageIndex + 1} de {story.pages.length}</span></div><div className="expanded-reading" ref={presenterTextRef} onScroll={handlePresenterScroll} aria-label="Texto do teleprompter ampliado" tabIndex={0}><span className="script-label">PONTO DE LEITURA · FONTE {fontSize} PX</span><div className={`editorial-alert compact ${story.alertLevel || 'none'}`}><strong>{story.alertLevel === 'critical' ? 'ALERTA EDITORIAL IMPORTANTE' : story.alertLevel === 'attention' ? 'ATENÇÃO EDITORIAL' : `${story.category} · TOM ${story.tone}`}</strong><p>{story.guidance}</p></div><div className="retranque" style={{fontSize:`${fontSize}px`}}><ScriptText text={`${story.headline} · ${page.title}`} spokenWords={Math.min(spokenCursorWord, presenterTitleWords)} /></div><div style={{fontSize:`${fontSize}px`}}><ScriptText className="script-content" html={page.bodyHtml} text={page.text} spokenWords={Math.max(0, Math.min(presenterBodyWords, spokenCursorWord - presenterTitleWords))} /></div>{page.secondary && <div style={{fontSize:`${fontSize}px`}}><ScriptText className="script-content" html={page.secondaryHtml} text={page.secondary} spokenWords={Math.max(0, Math.min(presenterSecondaryWords, spokenCursorWord - presenterTitleWords - presenterBodyWords))} /></div>}{nextPageInStory && <div className="presenter-next-page-prep"><span>PRÓXIMA PÁGINA · {nextPageInStory.label}</span><strong>{nextPageInStory.title}</strong></div>}</div><div className="expanded-bottom"><span>À SEGUIR</span>{nextStory ? <><strong>{nextStory.headline}</strong><span>{nextStory.category} · {nextStory.tone}</span></> : <strong>Fim do espelho</strong>}<span>{globalPage}/{totalPages}</span></div></section><aside className="panel expanded-monitor"><div className="notice"><strong>Acompanhamento pela fala</strong><p>A fala reconhecida é comparada ao roteiro. Ao identificar com confiança o título de outra página ou matéria, a leitura muda automaticamente.</p><p>{liveTranscript || 'A transcrição aparecerá aqui quando o microfone estiver ativo.'}</p><small>{liveSpeechAssessment.message}</small></div>{operatorOverride && <button className="primary full expanded-exit" onClick={() => void resumeAiFollow()}>Retomar acompanhamento da IA</button>}<button className="secondary full expanded-exit" onClick={() => setTab('Apresentador')}>Abrir controles do apresentador</button></aside></div>
    </main>}

    {tab === 'Apresentador' && <main className="presenter-mode" style={{ backgroundColor: preferences.highContrast ? '#000000' : preferences.backgroundColor, color: preferences.highContrast ? '#ffffff' : preferences.textColor, fontFamily: preferences.fontFamily }}>
      <header className="presenter-header">
        <div className="brand" aria-label="Dicta">
          <div className="brand-lockup">
            <div className="brand-title-row">
              <strong>Dicta</strong>
              <span>Modo do apresentador</span>
            </div>
            <p className="brand-signature">Você dita. O Dicta acompanha.</p>
          </div>
        </div>
        <div className="presenter-status"><span className={`pill ${realtime.status === 'connected' ? 'green' : 'yellow'}`}>● {realtime.status === 'connected' ? 'Sincronizado em tempo real' : realtime.status === 'reconnecting' ? 'Reconectando ao servidor' : realtime.status === 'offline' ? 'Servidor indisponível' : 'Conectando ao servidor'}</span><span>Sessão {sessionId} · {story.code} · {story.headline}</span></div>
        <div className="presenter-header-actions"><label className="presenter-story-picker">Matéria<select aria-label="Selecionar matéria do roteiro" value={selectedStory} onChange={e => chooseStory(Number(e.target.value))}>{editorialStories.map((item, index) => <option key={item.id} value={index}>{item.code} · {item.headline}</option>)}</select></label><button className="secondary" onClick={() => setShowReadingSettings(value => !value)} aria-expanded={showReadingSettings} aria-controls="reading-settings">{showReadingSettings ? 'Fechar personalização' : 'Personalizar leitura'}</button><button className="secondary manual-control-button" onClick={takeManualControl}>Assumir controle</button><button className="secondary" onClick={() => setTab('Operação ao vivo')}>Voltar ao operador</button></div>
      </header>
      {showReadingSettings && <section className="reading-settings" id="reading-settings" aria-labelledby="reading-settings-title">
        <div className="reading-settings-heading"><div><h2 id="reading-settings-title">Personalização e acessibilidade</h2><p>As preferências são salvas neste navegador e aplicadas à leitura.</p></div><button className="secondary" onClick={restoreReadingDefaults}>Restaurar padrão</button></div>
        <div className="reading-settings-grid">
          <label>Família tipográfica<select value={preferences.fontFamily} onChange={e => setPreferences(value => ({ ...value, fontFamily: e.target.value }))}><option value="Arial, Helvetica, sans-serif">Arial</option><option value="Inter, system-ui, sans-serif">Inter</option><option value="Georgia, 'Times New Roman', serif">Georgia (serifada)</option><option value="'Trebuchet MS', Arial, sans-serif">Trebuchet MS</option><option value="Verdana, Geneva, sans-serif">Verdana</option><option value="system-ui, sans-serif">Fonte do sistema</option></select></label>
          <label>Tamanho do texto <span className="setting-value">{fontSize}px</span><input type="range" min="18" max="72" step="2" value={fontSize} onChange={e => setFontSize(Number(e.target.value))} aria-label="Tamanho do texto em pixels" /></label>
          <label>Cor de fundo<input type="color" value={preferences.backgroundColor} disabled={preferences.highContrast} onChange={e => setPreferences(value => ({ ...value, backgroundColor: e.target.value }))} /></label>
          <label>Cor do texto<input type="color" value={preferences.textColor} disabled={preferences.highContrast} onChange={e => setPreferences(value => ({ ...value, textColor: e.target.value }))} /></label>
          <label className="contrast-toggle"><input type="checkbox" checked={preferences.highContrast} onChange={e => setPreferences(value => ({ ...value, highContrast: e.target.checked }))} /> Alto contraste (fundo preto e texto branco)</label>
          <label>Velocidade de rolagem <span className="setting-value">{speed.toFixed(1)}x</span><input type="range" min="0.5" max="2" step="0.1" value={speed} onChange={e => setSpeed(Number(e.target.value))} aria-label="Velocidade de rolagem" /></label>
        </div>
        <p className={`contrast-feedback ${preferences.highContrast || contrastRatio(preferences.textColor, preferences.backgroundColor) >= 4.5 ? 'contrast-good' : 'contrast-warning'}`} role="status">{preferences.highContrast ? 'Alto contraste ativo.' : `Contraste entre texto e fundo: ${contrastRatio(preferences.textColor, preferences.backgroundColor).toFixed(2)}:1. ${contrastRatio(preferences.textColor, preferences.backgroundColor) >= 4.5 ? 'Adequado para texto normal.' : 'Considere escolher cores com razão mínima de 4,5:1.'}`}</p>
        <div className="theme-presets"><span>Temas rápidos</span><button className="secondary" onClick={() => setPreferences({ ...DEFAULT_PREFERENCES })}>Noturno</button><button className="secondary" onClick={() => setPreferences({ ...DEFAULT_PREFERENCES, backgroundColor: '#ffffff', textColor: '#172033' })}>Claro</button><button className="secondary" onClick={() => setPreferences({ ...DEFAULT_PREFERENCES, backgroundColor: '#000000', textColor: '#ffffff', highContrast: true })}>Alto contraste</button></div>
      </section>}
      <section className="presenter-stage">
        <div className="presenter-meta">
          <span>{story.category.toUpperCase()} · TOM: {story.tone.toUpperCase()} · {page.label}</span>
          <span className="presenter-live-pills">
            <em className={`presenter-status-chip ${liveTranscribing ? 'active' : ''}`}>{liveTranscribing ? 'Microfone ativo' : liveFollowState === 'PAUSADO' ? 'Microfone pausado' : 'Microfone inativo'}</em>
            <em className={`presenter-status-chip ${!paused && !operatorOverride && isSpeechAdvancing(speechMetrics) ? 'active' : ''}`}>
              {operatorOverride ? 'Controle manual' : paused ? 'Rolagem pausada' : isSpeechAdvancing(speechMetrics) ? 'Rolagem ativa' : 'Aguardando voz'}
            </em>
            <span>Página {pageIndex + 1} de {story.pages.length}</span>
          </span>
        </div>
        <div className={`presenter-editorial-alert ${story.alertLevel || 'none'}`} role="status">
          <strong>{story.category}: {story.tone}{story.alertLevel === 'critical' ? ' · ALERTA IMPORTANTE' : story.alertLevel === 'attention' ? ' · ATENÇÃO EDITORIAL' : ''}</strong>
          <span>{story.guidance || 'Sem orientação editorial adicional.'}</span>
        </div>
        <section className={`presenter-speech-caption ${liveSpeechAssessment.kind}`} aria-label="Fala reconhecida ao vivo" aria-live="polite">
          <div className="presenter-speech-caption-heading"><strong>FALA RECONHECIDA</strong><span>{liveFollowStateLabel(liveFollowState)}</span></div>
          <p>{liveTranscript || 'O que você falar aparecerá aqui quando iniciar o microfone.'}</p>
          <small>{liveSpeechAssessment.message}</small>
          <div className="presenter-mic-meter" role="meter" aria-label="Nível de entrada do microfone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={liveInputLevel}>
            <span><i style={{ width: `${liveInputLevel}%` }} /></span>
            <small>{liveTranscribing ? liveInputLevel >= 6 ? 'Som chegando pelo microfone' : 'Microfone ligado · fale para testar a entrada' : 'Entrada de áudio inativa'}</small>
          </div>
        </section>
        <div className={`presenter-reading ${preferences.highContrast ? 'high-contrast-reading' : ''}`} ref={presenterTextRef} onScroll={handlePresenterScroll} aria-label="Texto do teleprompter" tabIndex={0} style={{ backgroundColor: preferences.highContrast ? '#000000' : preferences.backgroundColor, color: preferences.highContrast ? '#ffffff' : preferences.textColor, fontFamily: preferences.fontFamily, borderColor: preferences.highContrast ? '#ffffff' : undefined }}>
          <div className="presenter-reading-inner">
            <div className="presenter-rundown-title" style={{ fontSize: `${fontSize}px` }}><ScriptText text={`${story.headline} · ${page.title}`} spokenWords={Math.min(spokenCursorWord, presenterTitleWords)} /></div>
            <div className="presenter-copy" style={{ fontSize: `${fontSize}px` }}><ScriptText className="script-content" html={page.bodyHtml} text={page.text} spokenWords={Math.max(0, Math.min(presenterBodyWords, spokenCursorWord - presenterTitleWords))} /></div>
            {page.secondary && <div className="presenter-copy" style={{ fontSize: `${fontSize}px` }}><ScriptText className="script-content" html={page.secondaryHtml} text={page.secondary} spokenWords={Math.max(0, Math.min(presenterSecondaryWords, spokenCursorWord - presenterTitleWords - presenterBodyWords))} /></div>}
            {page.keywords.length > 0 && <p className="presenter-cue">Próximas referências: {page.keywords.join(' · ')}</p>}
            {nextPageInStory && (
              <div className={`presenter-next-page-prep ${scrollPosition >= 0.68 ? 'ready' : ''}`} aria-label="Próxima página preparada">
                <span>PRÓXIMA PÁGINA PREPARADA · {nextPageInStory.label}</span>
                <strong>{nextPageInStory.title}</strong>
                <p>{nextPageInStory.text}</p>
              </div>
            )}
          </div>
        </div>
        <div className="presenter-progress-label"><span>Progresso do roteiro</span><span>{globalPage} / {totalPages} páginas</span></div>
        <div className="presenter-progress"><span style={{width: `${progressPercent}%`}} /></div>
      </section>
      <section className="presenter-next-story" aria-label="Prévia da próxima matéria">
        <span className="tiny muted">A SEGUIR · PRÉVIA DA PRÓXIMA MATÉRIA</span>
        {nextStory ? <><strong>{nextStory.headline}</strong><span>{nextStory.category} · Tom {nextStory.tone}</span><p>{nextStory.pages[0]?.text}</p></> : <strong>Fim do espelho</strong>}
      </section>
      <section className="presenter-controls" aria-label="Controles do teleprompter">
        <div className="presenter-live-follow">
          <div><strong>Acompanhamento pela fala</strong><p className="tiny muted">A fala é comparada aos roteiros carregados; outro roteiro pode ser selecionado automaticamente quando identificado.</p></div>
          {operatorOverride && <button className="primary" onClick={() => void resumeAiFollow()}>Retomar acompanhamento da IA</button>}
          {liveFollowState === 'PAUSADO'
            ? <button className="secondary" onClick={resumeLiveTranscription}>Retomar acompanhamento</button>
            : liveTranscribing
              ? <><button className="secondary" onClick={pauseLiveTranscription}>Pausar</button><button className="secondary" onClick={stopLiveTranscription}>Encerrar</button></>
              : <button className="secondary" disabled={liveFinalizing} onClick={() => void startLiveTranscription()}>{liveFinalizing ? 'Finalizando transcrição…' : 'Acompanhamento de fala'}</button>}
          {liveTranscriptionStatus && <p className="transcription-status" role="status" aria-live="polite">{liveTranscriptionStatus}</p>}
        </div>
        <div className="presenter-transport">
          <button className="secondary" onClick={previousPage}>← Anterior</button>
          <div className="manual-scroll-controls"><button className="secondary" onClick={() => moveReadingPoint(-220)} aria-label="Rolar o texto para cima">↑ Texto</button><button className="secondary" onClick={() => moveReadingPoint(220)} aria-label="Rolar o texto para baixo">↓ Texto</button></div>
          <button className="primary presenter-pause" onClick={toggleReading}>{paused ? '▶ Retomar leitura' : 'Ⅱ Pausar leitura'}</button>
          <button className="secondary" onClick={nextPage}>Próxima →</button>
        </div>
        <div className="presenter-adjustment"><label htmlFor="presenter-speed">Velocidade <strong>{speed.toFixed(1)}x</strong></label><input id="presenter-speed" type="range" min="0.5" max="2" step="0.1" value={speed} onChange={e => setSpeed(Number(e.target.value))} /><div className="adjustment-ends"><span>Lenta</span><span>Rápida</span></div></div>
        <div className="presenter-adjustment font-adjustment"><label>Tamanho do texto <strong>{fontSize}px</strong></label><div className="font-buttons"><button className="secondary" onClick={() => setFontSize(Math.max(24, fontSize - 2))} aria-label="Diminuir tamanho do texto">A−</button><button className="secondary" onClick={() => setFontSize(Math.min(60, fontSize + 2))} aria-label="Aumentar tamanho do texto">A+</button></div></div>
      </section>
      {paused && <div className="presenter-paused" role="status">Leitura pausada. O texto permanece nesta página até a retomada.</div>}
      <p className="presenter-hint">Estado sincronizado pelo servidor com as telas da mesma sessão. A fala é comparada ao roteiro pelo alinhamento do backend. Atalhos: Espaço pausa/retoma · ← página anterior · → próxima página · +/− tamanho do texto · Esc fecha a personalização.</p>
    </main>}

    {tab !== 'Apresentador' && <footer className="app-footer"><span>WebSocket: {realtime.status} · Transcrição: {asrStatus?.active ?? 'indisponível'} ({asrStatus?.activeState ?? '—'})</span><span>Sessão {sessionId}</span></footer>}
    {showExpanded && <div className="modal-backdrop" role="presentation" onClick={()=>setShowExpanded(false)}><section className="modal panel" role="dialog" aria-modal="true" aria-label="Prévia de leitura ampliada" onClick={e=>e.stopPropagation()}><div className="panel-heading"><h2>Prévia da leitura ampliada</h2><button className="secondary" onClick={()=>setShowExpanded(false)}>Fechar ×</button></div><h3>{story.headline}</h3><p style={{fontSize:`${fontSize}px`,lineHeight:1.35}}>{page.text}</p><button className="primary" onClick={()=>{setTab('Leitura ampliada');setShowExpanded(false)}}>Abrir modo ampliado</button></section></div>}
  </div>
}
export default App
