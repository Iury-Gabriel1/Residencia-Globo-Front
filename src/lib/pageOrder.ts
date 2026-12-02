import type { Page, Story } from '../types/script'

export function moveStory(stories: Story[], from: number, to: number): Story[] {
  if (from === to || from < 0 || to < 0 || from >= stories.length || to >= stories.length) return stories
  const next = [...stories]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/** Move uma página preservando o objeto e o `id` estável. */
export function movePage(pages: Page[], from: number, to: number): Page[] {
  if (from === to || from < 0 || to < 0 || from >= pages.length || to >= pages.length) return pages
  const next = [...pages]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

export function findPageIndexById(pages: Page[], pageId: string | undefined) {
  if (!pageId) return -1
  return pages.findIndex(item => item.id === pageId)
}

export type ReorderedStory = {
  story: Story
  /** Índice da página que estava ancorada, recalculado após a reordenação. */
  pageIndex: number
  pages: Page[]
}

/**
 * Reordena páginas de uma matéria mantendo a apresentação presa ao `pageId`
 * que estava sendo lido (e não ao índice antigo).
 */
export function reorderStoryPages(
  story: Story,
  from: number,
  to: number,
  anchoredPageId: string | undefined
): ReorderedStory {
  const pages = movePage(story.pages, from, to)
  const pageIndex = findPageIndexById(pages, anchoredPageId)
  return {
    story: pages === story.pages ? story : { ...story, pages },
    pageIndex: pageIndex >= 0 ? pageIndex : Math.min(from, pages.length - 1),
    pages
  }
}

export function reorderStoriesPages(
  stories: Story[],
  storyIndex: number,
  from: number,
  to: number,
  anchoredPageId: string | undefined
) {
  const target = stories[storyIndex]
  if (!target) return { stories, story: undefined, pageIndex: 0 }
  const reordered = reorderStoryPages(target, from, to, anchoredPageId)
  return {
    stories: reordered.story === target
      ? stories
      : stories.map((item, index) => index === storyIndex ? reordered.story : item),
    story: reordered.story,
    pageIndex: reordered.pageIndex
  }
}
