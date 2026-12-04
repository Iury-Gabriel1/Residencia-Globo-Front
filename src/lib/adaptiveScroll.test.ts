import { describe, expect, it } from 'vitest'
import {
  adaptiveScrollStep,
  computeSmoothScrollNext,
  isSpeechAdvancing,
  normalizeSpeechMetrics,
  smoothPpm,
  type SpeechMetrics
} from './adaptiveScroll'

const active: SpeechMetrics = {
  ppm: 150,
  articulationPpm: 170,
  pauseMs: 0,
  active: true,
  source: 'ai'
}

function step(metrics: SpeechMetrics | null, ppm: number | null, speed = 1) {
  return adaptiveScrollStep({
    metrics,
    smoothedPpm: ppm,
    speed,
    fontSize: 36,
    lineHeight: 1.48,
    elapsedMs: 50,
    axis: 'vertical'
  })
}

describe('rolagem adaptativa por métricas de fala', () => {
  it('normaliza o payload e considera pausa longa como fala parada', () => {
    const metrics = normalizeSpeechMetrics({
      ppm: '148',
      articulation_ppm: 168,
      pause_ms: 1200,
      active: true,
      source: 'operator'
    })
    expect(metrics).toEqual({
      ppm: 148,
      articulationPpm: 168,
      pauseMs: 1200,
      active: true,
      source: 'operator'
    })
    expect(isSpeechAdvancing(metrics)).toBe(false)
    expect(normalizeSpeechMetrics(null)).toBeNull()
  })

  it('não rola sem fala ativa', () => {
    expect(step(null, null)).toBe(0)
    expect(step({ ...active, active: false }, 150)).toBe(0)
    expect(step({ ...active, pauseMs: 1400 }, 150)).toBe(0)
    expect(step({ ...active, source: 'operator' }, 150)).toBe(0)
  })

  it('acompanha o PPM suavizado e responde a velocidades maiores', () => {
    const slow = step({ ...active, ppm: 90 }, 90, 1)
    const fast = step({ ...active, ppm: 220 }, 220, 1)
    const doubled = step({ ...active, ppm: 150 }, 150, 2)

    expect(slow).toBeGreaterThan(0)
    expect(fast).toBeGreaterThan(slow)
    expect(doubled).toBeGreaterThan(step(active, 150, 1))
  })

  it('suaviza oscilações do ASR sem saltos bruscos', () => {
    const smoothed = smoothPpm(100, 300, 0.2)
    expect(smoothed).toBeGreaterThan(100)
    expect(smoothed).toBeLessThan(300)
    expect(step({ ...active, ppm: 300 }, smoothed)).toBeLessThan(step({ ...active, ppm: 300 }, 300))
  })

  it('limita o deslocamento por intervalo para evitar saltos visuais', () => {
    const capped = adaptiveScrollStep({
      metrics: { ...active, ppm: 320 },
      smoothedPpm: 320,
      speed: 2,
      fontSize: 72,
      lineHeight: 1.9,
      elapsedMs: 500,
      axis: 'vertical'
    })
    expect(capped).toBeLessThanOrEqual(Math.max(6, 72 * 1.9 * 0.35))
  })

  it('converge suavemente para o alvo textual e para imediatamente no silêncio', () => {
    const next = computeSmoothScrollNext({
      current: 100,
      target: 240,
      maximum: 1000,
      viewport: 400,
      metrics: active,
      smoothedPpm: 150,
      speed: 1,
      fontSize: 36,
      elapsedMs: 50
    })
    expect(next).toBeGreaterThan(100)
    expect(next).toBeLessThan(240)

    // Sem fala ativa e já no alvo: não avança no silêncio
    const stopped = computeSmoothScrollNext({
      current: 240,
      target: 240,
      maximum: 1000,
      viewport: 400,
      metrics: { ...active, active: false, pauseMs: 1200, source: 'vad' },
      smoothedPpm: 150,
      speed: 1,
      fontSize: 36,
      elapsedMs: 50
    })
    expect(stopped).toBe(240)

    // Limita o avanço antecipado sem confirmação do reconhecimento
    const cappedLookahead = computeSmoothScrollNext({
      current: 320,
      target: 200,
      maximum: 1000,
      viewport: 400,
      metrics: active,
      smoothedPpm: 220,
      speed: 2,
      fontSize: 36,
      elapsedMs: 50
    })
    expect(cappedLookahead).toBe(320)
  })
})
