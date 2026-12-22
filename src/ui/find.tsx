import { useEffect, useRef, useState, type RefObject } from 'react'
import { fold } from '../wiki/text'
import css from './app.module.css'

const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,td,th,pre,summary,div'

/** Finds text in rendered content. Matches may span formatting such as bold, but not separate blocks. */
export function findRanges(root: HTMLElement, query: string): Range[] {
  const wanted = fold(query.trim())
  if (!wanted) return []
  const ranges: Range[] = []
  let block: Element | null | undefined
  let nodes: Text[] = []

  const searchBlock = () => {
    const text = fold(nodes.map((node) => node.data).join(''))
    const locate = (offset: number, atEnd: boolean): [Text, number] => {
      for (const node of nodes) {
        if (offset < node.length || (atEnd && offset === node.length)) return [node, offset]
        offset -= node.length
      }
      throw new RangeError('Offset outside the block')
    }
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
      const range = document.createRange()
      range.setStart(...locate(at, false))
      range.setEnd(...locate(at + wanted.length, true))
      ranges.push(range)
    }
    nodes = []
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const parent = node.parentElement!.closest(BLOCKS)
    if (parent !== block) searchBlock()
    block = parent
    nodes.push(node)
  }
  searchBlock()
  return ranges
}

function highlight(name: string, ranges: Range[]) {
  if (typeof Highlight === 'undefined') return // The current match is still scrolled into view.
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges))
  else CSS.highlights.delete(name)
}

export function FindBar({ content, initial, onClose }: { content: RefObject<HTMLElement | null>; initial: string; onClose: () => void }) {
  const [query, setQuery] = useState(initial)
  const [ranges, setRanges] = useState<Range[]>([])
  const [current, setCurrent] = useState(0)
  /** Set when the user asked to see a match, so that later changes to the note do not move the page. */
  const shouldScroll = useRef(true)

  useEffect(() => {
    const root = content.current
    if (!root) return
    const update = () => setRanges(findRanges(root, query))
    setCurrent(0)
    shouldScroll.current = true
    update()
    // Embedded notes and synced changes appear after the first render.
    const observer = new MutationObserver(update)
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [content, query])

  const active = ranges[Math.min(current, ranges.length - 1)]
  useEffect(() => {
    highlight('find', ranges)
    highlight('find-current', active ? [active] : [])
    if (!active || !shouldScroll.current) return
    shouldScroll.current = false
    const element = active.startContainer.parentElement
    element?.closest('details')?.setAttribute('open', '')
    element?.scrollIntoView({ block: 'center' })
  }, [ranges, active])
  useEffect(
    () => () => {
      highlight('find', [])
      highlight('find-current', [])
    },
    [],
  )

  const step = (by: number) => {
    shouldScroll.current = true
    setCurrent((Math.min(current, ranges.length - 1) + by + ranges.length) % ranges.length)
    setRanges([...ranges]) // Scrolls back to the match even when it is the only one.
  }

  return (
    <div className={css.findBar}>
      <input
        type="search"
        aria-label="Find in note"
        placeholder="Find in note"
        value={query}
        autoFocus={!initial}
        onChange={(event) => setQuery(event.target.value)}
      />
      <span className={css.count}>
        {ranges.length ? `${Math.min(current, ranges.length - 1) + 1} of ${ranges.length}` : query.trim() ? 'None' : ''}
      </span>
      <button className={css.icon} aria-label="Previous match" disabled={!ranges.length} onClick={() => step(-1)}>
        ↑
      </button>
      <button className={css.icon} aria-label="Next match" disabled={!ranges.length} onClick={() => step(1)}>
        ↓
      </button>
      <button className={css.icon} aria-label="Close find" onClick={onClose}>
        ×
      </button>
    </div>
  )
}
