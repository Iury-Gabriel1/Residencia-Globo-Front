import type { ReadingAxis } from './readingAnchor'

/**
 * Métricas de fala recebidas pelo WebSocket (`type: "speech_metrics"`).
 * `ppm` é a velocidade média de leitura; `articulationPpm` ignora pausas e
 * `pauseMs` indica há quanto tempo não há fala. `source` identifica se a
 * estimativa veio da IA ou de um ajuste manual do operador.
 */
export type SpeechMetrics = {
  ppm: number
  articulationPpm?: number
  pauseMs?: number
  active: boolean
  source?: string
}

const REFERENCE_PPM = 150
const MIN_PPM = 40
const MAX_PPM = 320
const WORDS_PER_LINE = 7
const DEFAULT_LINE_HEIGHT = 1.45
const PAUSE_STOP_MS = 1000

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Normaliza o payload do backend sem confiar em tipos nem em campos opcionais. */
export function normalizeSpeechMetrics(raw: unknown): SpeechMetrics | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const ppm = finiteNumber(value.ppm)
  const articulationPpm = finiteNumber(value.articulationPpm) ?? finiteNumber(value.articulation_ppm)
  const pauseMs = finiteNumber(value.pauseMs) ?? finiteNumber(value.pause_ms)
  const active = typeof value.active === 'boolean'
    ? value.active
    : ppm !== undefined && ppm > 0 && !(pauseMs !== undefined && pauseMs >= PAUSE_STOP_MS)
  return {
    ppm: ppm ?? 0,
    articulationPpm,
    pauseMs,
    active,
    source: typeof value.source === 'string' ? value.source : undefined
  }
}

/** Média móvel exponencial: absorve oscilações do ASR sem saltos bruscos. */
export function smoothPpm(previous: number | null, next: number, alpha = 0.22) {
  const target = clamp(Number.isFinite(next) ? next : REFERENCE_PPM, MIN_PPM, MAX_PPM)
  if (previous === null || !Number.isFinite(previous)) return target
  return previous + (target - previous) * clamp(alpha, 0.05, 1)
}

/** A rolagem só acompanha a fala quando há fala ativa e sem pausa longa. */
export function isSpeechAdvancing(
  metrics: SpeechMetrics | null | undefined
): metrics is SpeechMetrics {
  if (!metrics?.active) return false
  // `source: "operator"` indica que a IA saiu do acompanhamento (DR). A voz
  // não deve mover a tela enquanto o operador não retomar explicitamente.
  if (metrics.source === 'operator') return false
  if (metrics.pauseMs !== undefined && metrics.pauseMs >= PAUSE_STOP_MS) return false
  return Number.isFinite(metrics.ppm) && metrics.ppm > 0
}

type ScrollStepOptions = {
  metrics: SpeechMetrics | null | undefined
  smoothedPpm: number | null
  speed: number
  fontSize: number
  lineHeight?: number
  elapsedMs: number
  axis?: ReadingAxis
}

/**
 * Converte PPM em deslocamento de pixels para o intervalo atual.
 * O resultado é limitado para que uma métrica atrasada ou ruidosa nunca
 * provoque um salto visual no teleprompter.
 */
export function adaptiveScrollStep({
  metrics,
  smoothedPpm,
  speed,
  fontSize,
  lineHeight = DEFAULT_LINE_HEIGHT,
  elapsedMs
}: ScrollStepOptions) {
  if (!isSpeechAdvancing(metrics)) return 0
  const ppm = clamp(smoothedPpm ?? metrics!.ppm, MIN_PPM, MAX_PPM)
  if (!Number.isFinite(ppm) || ppm <= 0) return 0

  const lineHeightPx = Math.max(12, fontSize * lineHeight)
  const pixelsPerSecond = (ppm / WORDS_PER_LINE) * lineHeightPx / 60
  const scaled = pixelsPerSecond * clamp(speed, 0.5, 2)
  const step = scaled * clamp(elapsedMs, 10, 500) / 1000
  return clamp(step, 0, Math.max(6, lineHeightPx * 0.35))
}

type TargetScrollOptions = {
  current: number
  target: number
  maximum: number
  viewport: number
  metrics: SpeechMetrics | null | undefined
  smoothedPpm: number | null
  speed: number
  fontSize: number
  lineHeight?: number
  elapsedMs: number
}

/**
 * Calcula o próximo deslocamento suave combinando a posição textual reconhecida
 * (`target`) com avanço adaptativo limitado durante a fala ativa.
 * Evita trepidação (deadband < 1.5px), recuos involuntários e corrida no silêncio.
 */
export function computeSmoothScrollNext({
  current,
  target,
  maximum,
  viewport,
  metrics,
  smoothedPpm,
  speed,
  fontSize,
  lineHeight = DEFAULT_LINE_HEIGHT,
  elapsedMs
}: TargetScrollOptions): number {
  if (maximum <= 0) return 0
  const clampedTarget = clamp(target, 0, maximum)
  const deltaToTarget = clampedTarget - current

  // Se o ponto textual reconhecido está à frente (ou muito atrás, ex.: retomada),
  // converge suavemente sem saltos bruscos e sem oscilar por micro-diferenças.
  if (deltaToTarget > 1.5) {
    const catchupRate = deltaToTarget > viewport * 0.8 ? 0.38 : 0.24
    const maxCatchup = Math.max(8, viewport * 0.45)
    const move = Math.min(maxCatchup, Math.max(1.2, deltaToTarget * catchupRate))
    return clamp(current + move, 0, maximum)
  }

  // Só recua visualmente quando a diferença for substancial (retomada explícita),
  // sempre maior que a margem de lookahead para nunca oscilar contra si mesmo.
  const lookaheadSpan = Math.max(100, viewport * 0.22)
  const backtrackThreshold = Math.max(160, lookaheadSpan + 60, viewport * 0.4)
  if (deltaToTarget < -backtrackThreshold) {
    const backtrack = Math.min(Math.max(12, viewport * 0.35), Math.abs(deltaToTarget) * 0.3)
    return clamp(current - backtrack, 0, maximum)
  }

  // Entre confirmações do reconhecimento, só avança se houver fala ativa e
  // dentro de uma margem controlada à frente da última âncora confirmada.
  if (!isSpeechAdvancing(metrics)) return current
  const lookaheadLimit = clamp(clampedTarget + lookaheadSpan, 0, maximum)
  if (current >= lookaheadLimit) return current

  const step = adaptiveScrollStep({
    metrics,
    smoothedPpm,
    speed,
    fontSize,
    lineHeight,
    elapsedMs
  })
  if (step <= 0) return current
  return clamp(Math.min(lookaheadLimit, current + step), 0, maximum)
}
