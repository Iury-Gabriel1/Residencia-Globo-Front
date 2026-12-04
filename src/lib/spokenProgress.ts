export type SpokenProgressAxis = 'horizontal' | 'vertical'

export function spokenProgressPosition(
  container: HTMLElement,
  axis: SpokenProgressAxis
): number | null {
  const markers = container.querySelectorAll<HTMLElement>('mark[data-kind="spoken-progress"]')
  const marker = markers.item(markers.length - 1)
  if (!marker) return null

  const horizontal = axis === 'horizontal'
  const current = horizontal ? container.scrollLeft : container.scrollTop
  const maximum = horizontal
    ? Math.max(0, container.scrollWidth - container.clientWidth)
    : Math.max(0, container.scrollHeight - container.clientHeight)
  const viewport = horizontal ? container.clientWidth : container.clientHeight
  if (!maximum || !viewport) return 0

  const containerRect = container.getBoundingClientRect()
  const markerRect = marker.getBoundingClientRect()
  const markerOffset = horizontal
    ? markerRect.left - containerRect.left
    : markerRect.top - containerRect.top
  const target = Math.min(maximum, Math.max(0, current + markerOffset - viewport * 0.35))
  return target / maximum
}
