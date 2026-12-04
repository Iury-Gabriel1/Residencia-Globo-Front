import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Page, Story } from '../types/script'
import { countScriptWords, ScriptText } from './ScriptText'
import {
  anchorMatches,
  captureReadingAnchor,
  restoreReadingScroll,
  type ReadingAnchor,
  type ReadingAxis
} from '../lib/readingAnchor'
import {
  computeSmoothScrollNext,
  isSpeechAdvancing,
  smoothPpm,
  type SpeechMetrics
} from '../lib/adaptiveScroll'
import { spokenProgressPosition } from '../lib/spokenProgress'
import './MobileTeleprompter.css'

type MobilePreferences = {
  lineHeight: number
  sideMargin: number
  readingWidth: number
  highContrast: boolean
  orientation: ReadingAxis
}

type Props = {
  revision?: number
  story: Story
  page: Page
  pageIndex: number
  nextPage?: Page | null
  nextStory?: Story | null
  globalPage: number
  totalPages: number
  progressPercent: number
  scrollPosition: number
  spokenCursorWord?: number
  spokenProgressRevision?: number
  fontSize: number
  speed: number
  paused: boolean
  operatorOverride: boolean
  speechMetrics?: SpeechMetrics | null
  speechAssessment?: { message: string; kind: string }
  liveTranscript?: string
  liveFollowLabel?: string
  liveTranscribing?: boolean
  livePaused?: boolean
  liveFinalizing?: boolean
  liveInputLevel?: number
  liveTranscriptionStatus?: string
  resumeAiStatus?: string
  onToggleReading: () => void
  onPreviousPage: () => void
  onNextPage: () => void
  onMoveReadingPoint: (amount: number) => void
  onFontSize: (delta: number) => void
  onSpeed: (delta: number) => void
  onScrollPosition: (position: number) => void
  onStartLiveTranscription?: () => void
  onPauseLiveTranscription?: () => void
  onResumeLiveTranscription?: () => void
  onStopLiveTranscription?: () => void
  onResumeAiFollow?: () => void
}

type WakeLockSentinelLike = {
  released: boolean
  release: () => Promise<void>
  addEventListener?: (type: string, listener: () => void) => void
}

const PREFERENCES_KEY = 'teleprompter-mobile-reading-v1'
const CONTROL_HIDE_MS = 6000
const DEFAULT_PREFERENCES: MobilePreferences = {
  lineHeight: 1.48,
  sideMargin: 18,
  readingWidth: 100,
  highContrast: true,
  orientation: 'vertical'
}

function loadPreferences(): MobilePreferences {
  try {
    const saved = localStorage.getItem(PREFERENCES_KEY)
    if (saved) {
      const parsed = JSON.parse(saved) as Partial<MobilePreferences>
      return {
        ...DEFAULT_PREFERENCES,
        ...parsed,
        orientation: parsed.orientation === 'horizontal' ? 'horizontal' : 'vertical'
      }
    }
  } catch {
    // Preferências permanecem apenas neste dispositivo quando o storage falha.
  }
  return DEFAULT_PREFERENCES
}

function wakeLock() {
  return (navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
  }).wakeLock
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}

function scrollState(element: HTMLElement, axis: ReadingAxis) {
  return axis === 'horizontal'
    ? {
        current: element.scrollLeft,
        maximum: Math.max(0, element.scrollWidth - element.clientWidth),
        viewport: element.clientWidth
      }
    : {
        current: element.scrollTop,
        maximum: Math.max(0, element.scrollHeight - element.clientHeight),
        viewport: element.clientHeight
      }
}

function scrollTo(element: HTMLElement, axis: ReadingAxis, position: number) {
  if (axis === 'horizontal') element.scrollLeft = position
  else element.scrollTop = position
}

export function MobileTeleprompter({
  revision,
  story,
  page,
  pageIndex,
  nextPage = null,
  nextStory = null,
  globalPage,
  totalPages,
  progressPercent,
  scrollPosition,
  spokenCursorWord = 0,
  spokenProgressRevision = 0,
  fontSize,
  speed,
  paused,
  operatorOverride,
  speechMetrics,
  speechAssessment,
  liveTranscript = '',
  liveFollowLabel = 'Microfone desligado',
  liveTranscribing = false,
  livePaused = false,
  liveFinalizing = false,
  liveInputLevel = 0,
  liveTranscriptionStatus = '',
  resumeAiStatus = '',
  onToggleReading,
  onPreviousPage,
  onNextPage,
  onMoveReadingPoint,
  onFontSize,
  onSpeed,
  onScrollPosition,
  onStartLiveTranscription,
  onPauseLiveTranscription,
  onResumeLiveTranscription,
  onStopLiveTranscription,
  onResumeAiFollow
}: Props) {
  const readingRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<ReadingAnchor | null>(null)
  const scrollTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const latestScrollRef = useRef(scrollPosition)
  const targetScrollPropRef = useRef(scrollPosition)
  const lastManualScrollAtRef = useRef(0)
  const lastAutoPublishRef = useRef(0)
  const smoothedPpmRef = useRef<number | null>(null)
  const prevPageKeyRef = useRef(`${story.id}:${page.id}`)
  const [preferences, setPreferences] = useState<MobilePreferences>(loadPreferences)
  // Os controles de leitura aparecem por toque e desaparecem sozinhos.
  const [controlsVisible, setControlsVisible] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [updateNotice, setUpdateNotice] = useState(false)
  const previousRevisionRef = useRef(revision)
  const axis = preferences.orientation

  useEffect(() => {
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)) } catch { /* armazenamento indisponível */ }
  }, [preferences])

  useEffect(() => () => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current)
  }, [])

  const revealControls = useCallback(() => {
    setControlsVisible(true)
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      setControlsVisible(false)
      setSettingsOpen(false)
    }, CONTROL_HIDE_MS)
  }, [])

  const publishScroll = useCallback((element: HTMLElement, immediate = false) => {
    const { current, maximum } = scrollState(element, axis)
    latestScrollRef.current = maximum ? clamp(current / maximum, 0, 1) : 0
    if (immediate) {
      // A rolagem automática publica em intervalo próprio para não reiniciar
      // o debounce de uma rolagem feita pelo dedo do apresentador.
      onScrollPosition(latestScrollRef.current)
      return
    }
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current)
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = null
      onScrollPosition(latestScrollRef.current)
    }, 250)
  }, [axis, onScrollPosition])

  // Sincroniza o ponto alvo recebido do servidor/operador sem sobrescrever
  // uma rolagem manual em andamento no dedo do apresentador.
  useEffect(() => {
    targetScrollPropRef.current = scrollPosition
    const pageKey = `${story.id}:${page.id}`
    const pageChanged = prevPageKeyRef.current !== pageKey
    if (pageChanged) {
      prevPageKeyRef.current = pageKey
      latestScrollRef.current = scrollPosition
      anchorRef.current = null
      const element = readingRef.current
      if (element) {
        const { maximum } = scrollState(element, axis)
        scrollTo(element, axis, scrollPosition * maximum)
      }
      return
    }
    latestScrollRef.current = scrollPosition
    const element = readingRef.current
    if (!element) return
    if (performance.now() - lastManualScrollAtRef.current < 450) return
    // Quando a rolagem automática ativa está rodando, o loop de 50ms converge
    // suavemente para targetScrollPropRef.current sem saltos.
    if (!paused && !operatorOverride && isSpeechAdvancing(speechMetrics)) return
    const { maximum } = scrollState(element, axis)
    scrollTo(element, axis, scrollPosition * maximum)
  }, [scrollPosition, story.id, page.id, axis, paused, operatorOverride, speechMetrics])

  useEffect(() => {
    if (!spokenCursorWord || paused || operatorOverride) return
    const element = readingRef.current
    if (!element) return
    const position = spokenProgressPosition(element, axis)
    if (position === null) return
    latestScrollRef.current = position
    targetScrollPropRef.current = position
    onScrollPosition(position)
  }, [spokenCursorWord, spokenProgressRevision, paused, operatorOverride, axis, onScrollPosition])

  // A referência muda somente quando conteúdo, página ou eixo mudam; rolagens não reiniciam a leitura.
  useEffect(() => {
    const element = readingRef.current
    if (!element) return
    const anchor = anchorRef.current
    if (
      anchorMatches(anchor, story.id, page.id) &&
      restoreReadingScroll(element, anchor, story.id, page.id, axis)
    ) return
    const { maximum } = scrollState(element, axis)
    scrollTo(element, axis, latestScrollRef.current * maximum)
  }, [revision, story.id, page.id, page.text, page.secondary, axis])

  useEffect(() => {
    if (previousRevisionRef.current === revision) return
    previousRevisionRef.current = revision
    setUpdateNotice(true)
    const timer = window.setTimeout(() => setUpdateNotice(false), 2600)
    return () => window.clearTimeout(timer)
  }, [revision])

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  useEffect(() => {
    if (paused || !wakeLock()) return
    let disposed = false
    let sentinel: WakeLockSentinelLike | null = null
    const request = async () => {
      try {
        const lock = wakeLock()
        if (!lock || disposed || document.visibilityState !== 'visible') return
        const acquired = await lock.request('screen')
        if (disposed) {
          await acquired.release().catch(() => undefined)
          return
        }
        sentinel = acquired
      } catch {
        // Sem Wake Lock o aparelho apenas segue a política de suspensão do sistema.
      }
    }
    void request()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void request()
      else {
        void sentinel?.release().catch(() => undefined)
        sentinel = null
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', onVisibility)
      void sentinel?.release().catch(() => undefined)
    }
  }, [paused])

  // O painel do operador não renderiza o elemento de leitura no modo mobile;
  // a rolagem automática precisa acontecer aqui, no próprio dispositivo.
  // Ela só existe com fala ativa e nunca sobrescreve o controle manual.
  useEffect(() => {
    if (paused || operatorOverride || !isSpeechAdvancing(speechMetrics)) {
      smoothedPpmRef.current = null
      return
    }
    const metrics = speechMetrics
    const timer = window.setInterval(() => {
      const element = readingRef.current
      if (!element) return
      const { current, maximum, viewport } = scrollState(element, axis)
      if (maximum <= 0 || current >= maximum - 1) return

      smoothedPpmRef.current = smoothPpm(smoothedPpmRef.current, metrics.ppm)
      const targetPx = targetScrollPropRef.current * maximum
      const next = computeSmoothScrollNext({
        current,
        target: targetPx,
        maximum,
        viewport,
        metrics,
        smoothedPpm: smoothedPpmRef.current,
        speed,
        fontSize,
        lineHeight: preferences.lineHeight,
        elapsedMs: 50
      })
      if (Math.abs(next - current) < 0.25) return
      scrollTo(element, axis, next)
      anchorRef.current = captureReadingAnchor(element, story.id, page.id, axis)
      const now = performance.now()
      if (now - lastAutoPublishRef.current >= 250) {
        lastAutoPublishRef.current = now
        publishScroll(element, true)
      }
    }, 50)
    return () => window.clearInterval(timer)
  }, [paused, operatorOverride, speechMetrics, speed, fontSize, axis, story.id, page.id, preferences.lineHeight, publishScroll])

  function handleScroll() {
    const element = readingRef.current
    if (!element) return
    lastManualScrollAtRef.current = performance.now()
    anchorRef.current = captureReadingAnchor(element, story.id, page.id, axis)
    publishScroll(element)
    revealControls()
  }

  function moveReading(amount: number) {
    const element = readingRef.current
    if (element) {
      const { current, maximum } = scrollState(element, axis)
      scrollTo(element, axis, clamp(current + amount, 0, maximum))
      anchorRef.current = captureReadingAnchor(element, story.id, page.id, axis)
      publishScroll(element)
    }
    onMoveReadingPoint(amount)
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      setFullscreen(Boolean(document.fullscreenElement))
    }
  }

  function changePreference<K extends keyof MobilePreferences>(key: K, value: MobilePreferences[K]) {
    setPreferences(current => ({ ...current, [key]: value }))
    revealControls()
  }

  const readingStyle: CSSProperties & { '--tp-reading-width'?: string } = {
    fontSize: `${fontSize}px`,
    lineHeight: preferences.lineHeight,
    paddingLeft: axis === 'horizontal' ? '28vw' : `${preferences.sideMargin}px`,
    paddingRight: axis === 'horizontal' ? '12vw' : `${preferences.sideMargin}px`,
    maxWidth: axis === 'horizontal' ? 'none' : `${preferences.readingWidth}%`,
    '--tp-reading-width': `${preferences.readingWidth}vw`
  }
  const titleWords = countScriptWords(`${story.headline} ${page.title}`)
  const bodyWords = countScriptWords(page.text)
  const secondaryWords = countScriptWords(page.secondary ?? '')
  const spokenTitleWords = clamp(spokenCursorWord, 0, titleWords)
  const spokenBodyWords = clamp(spokenCursorWord - titleWords, 0, bodyWords)
  const spokenSecondaryWords = clamp(spokenCursorWord - titleWords - bodyWords, 0, secondaryWords)

  return (
    <main
      className="mobile-tp"
      data-testid="mobile-teleprompter"
      data-contrast={preferences.highContrast ? 'high' : 'normal'}
      data-orientation={axis}
    >
      <header className="mobile-tp-header">
        <div className="mobile-tp-identity">
          <strong>{story.headline}</strong>
          <span>{story.category} · Tom {story.tone} · {page.label} · página {pageIndex + 1}/{story.pages.length}</span>
        </div>
        <span className="mobile-tp-brand" aria-label="Dicta">Dicta</span>
      </header>

      {updateNotice && <div className="mobile-update" role="status">Roteiro atualizado pelo operador</div>}

      <section
        className={`mobile-tp-editorial ${story.alertLevel ?? 'none'}`}
        aria-label="Classificação editorial"
      >
        <div>
          <strong>{story.category}</strong>
          <span>Tom: {story.tone}</span>
          {story.alertLevel === 'critical' && <b>Alerta editorial importante</b>}
          {story.alertLevel === 'attention' && <b>Atenção editorial</b>}
        </div>
        {story.guidance && <p>{story.guidance}</p>}
      </section>

      <section
        className={`mobile-tp-speech ${speechAssessment?.kind ?? 'waiting'}`}
        aria-label="Acompanhamento de fala"
        aria-live="polite"
      >
        <div className="mobile-tp-speech-heading">
          <strong>Fala reconhecida</strong>
          <span>{liveFollowLabel}</span>
        </div>
        <p>{liveTranscript || 'A transcrição aparecerá aqui quando o microfone estiver ativo.'}</p>
        <small>{speechAssessment?.message ?? 'A fala será comparada ao roteiro.'}</small>
        {liveTranscriptionStatus && <small role="status">{liveTranscriptionStatus}</small>}
        <div className="mobile-tp-meter" role="meter" aria-label="Nível de entrada do microfone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={liveInputLevel}>
          <span><i style={{ width: `${clamp(liveInputLevel, 0, 100)}%` }} /></span>
          <small>{liveTranscribing ? 'Microfone ativo' : 'Microfone inativo'}</small>
        </div>
        <div className="mobile-tp-live-actions">
          {operatorOverride && onResumeAiFollow && (
            <>
              <button type="button" className="mobile-live-resume-ai" onClick={onResumeAiFollow}>
                Retomar acompanhamento da IA
              </button>
              {resumeAiStatus && <small role="status">{resumeAiStatus}</small>}
            </>
          )}
          {livePaused
            ? onResumeLiveTranscription && <button type="button" onClick={onResumeLiveTranscription}>Retomar microfone</button>
            : liveTranscribing
              ? <>
                  {onPauseLiveTranscription && <button type="button" onClick={onPauseLiveTranscription}>Pausar microfone</button>}
                  {onStopLiveTranscription && <button type="button" onClick={onStopLiveTranscription}>Encerrar microfone</button>}
                </>
              : onStartLiveTranscription && (
                  <button type="button" disabled={liveFinalizing} onClick={onStartLiveTranscription}>
                    {liveFinalizing ? 'Finalizando transcrição…' : 'Iniciar acompanhamento'}
                  </button>
                )}
        </div>
      </section>

      <div
        className="mobile-tp-reading"
        ref={readingRef}
        onScroll={handleScroll}
        onPointerDown={revealControls}
        tabIndex={0}
        aria-label="Texto do teleprompter"
      >
        <div className="mobile-tp-copy" style={readingStyle}>
          <div data-read-block="headline" className="mobile-block-title">
            <ScriptText text={`${story.headline} · ${page.title}`} spokenWords={spokenTitleWords} />
          </div>
          <div data-read-block="body"><ScriptText className="script-content" html={page.bodyHtml} text={page.text} spokenWords={spokenBodyWords} /></div>
          {page.secondary && <div data-read-block="secondary"><ScriptText className="script-content" html={page.secondaryHtml} text={page.secondary} spokenWords={spokenSecondaryWords} /></div>}
          {page.keywords.length > 0 && <div data-read-block="keywords" className="mobile-block-cue">A seguir: {page.keywords.join(' · ')}</div>}
          {nextPage && <aside className="mobile-tp-next-page" aria-label="Próxima página preparada"><span>Próxima página · {nextPage.label}</span><strong>{nextPage.title}</strong><p>{nextPage.text}</p></aside>}
          {nextStory && <aside className="mobile-tp-next-story" aria-label="Próxima matéria"><span>Próxima matéria</span><strong>{nextStory.headline}</strong><small>{nextStory.category} · Tom {nextStory.tone}</small></aside>}
        </div>
      </div>

      <div className="mobile-tp-progress">
        <span>Página {globalPage}/{totalPages}</span>
        <div role="progressbar" aria-valuenow={Math.round(progressPercent)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${progressPercent}%` }} />
        </div>
        <span>{Math.round(progressPercent)}%</span>
      </div>

      {controlsVisible && (
        <>
          <section className="mobile-tp-controls" aria-label="Controles do teleprompter" onPointerDown={revealControls}>
            <button type="button" className="mobile-control" onClick={onPreviousPage} aria-label="Página anterior">◀<small>Página</small></button>
            <button type="button" className="mobile-control" onClick={() => moveReading(-180)} aria-label="Recuar texto">↑<small>Texto</small></button>
            <button type="button" className="mobile-control primary" onClick={onToggleReading}>{paused ? '▶ Retomar' : 'Ⅱ Pausar'}</button>
            <button type="button" className="mobile-control" onClick={() => moveReading(180)} aria-label="Avançar texto">↓<small>Texto</small></button>
            <button type="button" className="mobile-control" onClick={onNextPage} aria-label="Próxima página">▶<small>Página</small></button>
            <button type="button" className="mobile-control" onClick={() => onSpeed(-0.1)} aria-label="Diminuir velocidade">−V<small>{speed.toFixed(1)}x</small></button>
            <button type="button" className="mobile-control" onClick={() => onSpeed(0.1)} aria-label="Aumentar velocidade">+V<small>Velocidade</small></button>
            <button type="button" className="mobile-control" onClick={() => onFontSize(-2)} aria-label="Diminuir fonte">A−<small>Fonte</small></button>
            <button type="button" className="mobile-control" onClick={() => onFontSize(2)} aria-label="Aumentar fonte">A+<small>{fontSize}px</small></button>
            <button type="button" className="mobile-control" onClick={() => void toggleFullscreen()} aria-label={fullscreen ? 'Sair da tela cheia' : 'Ativar tela cheia'}>{fullscreen ? '⊠' : '⛶'}<small>Tela</small></button>
            <button type="button" className="mobile-control" onClick={() => { setSettingsOpen(value => !value); revealControls() }} aria-label="Ajustes de leitura" aria-expanded={settingsOpen}>⚙<small>Ajustes</small></button>
          </section>

          {settingsOpen && (
            <section className="mobile-tp-settings" aria-label="Ajustes visuais" onPointerDown={revealControls}>
              <label>Espaçamento entre linhas <output>{preferences.lineHeight.toFixed(2)}</output>
                <input type="range" min={1.2} max={1.9} step={0.02} value={preferences.lineHeight} onChange={event => changePreference('lineHeight', Number(event.target.value))} />
              </label>
              <label>Margem lateral <output>{preferences.sideMargin}px</output>
                <input type="range" min={0} max={48} step={2} value={preferences.sideMargin} onChange={event => changePreference('sideMargin', Number(event.target.value))} />
              </label>
              <label>Largura da leitura <output>{preferences.readingWidth}%</output>
                <input type="range" min={60} max={100} step={2} value={preferences.readingWidth} onChange={event => changePreference('readingWidth', Number(event.target.value))} />
              </label>
              <label>Direção da leitura
                <select value={axis} onChange={event => changePreference('orientation', event.target.value === 'horizontal' ? 'horizontal' : 'vertical')}>
                  <option value="vertical">Vertical</option>
                  <option value="horizontal">Horizontal</option>
                </select>
              </label>
              <label className="mobile-contrast"><input type="checkbox" checked={preferences.highContrast} onChange={event => changePreference('highContrast', event.target.checked)} /> Alto contraste</label>
              <button type="button" onClick={() => { setPreferences(DEFAULT_PREFERENCES); revealControls() }}>Restaurar ajustes</button>
            </section>
          )}
        </>
      )}
    </main>
  )
}
