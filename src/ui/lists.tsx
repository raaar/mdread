import { Link } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { visibleRows, type Library, type Note } from '../wiki/library'
import css from './app.module.css'

const ROW_HEIGHT = 44
/** Where each list was scrolled to, so going back returns to the same place. */
const offsets = new Map<string, number>()

export function VirtualList<T>({
  id,
  items,
  itemKey,
  children,
}: {
  id: string
  items: T[]
  itemKey: (item: T) => string
  children: (item: T) => ReactNode
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => itemKey(items[index]!),
    overscan: 10,
    initialOffset: () => offsets.get(id) ?? 0,
  })
  return (
    <div ref={scroller} className={css.scroller} onScroll={(event) => offsets.set(id, event.currentTarget.scrollTop)}>
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div key={row.key} className={css.virtualRow} style={{ transform: `translateY(${row.start}px)` }}>
            {children(items[row.index]!)}
          </div>
        ))}
      </div>
    </div>
  )
}

export function NoteLink({ note, search, children }: { note: Note; search?: { q?: string }; children?: ReactNode }) {
  return (
    <Link to="/n/$noteId" params={{ noteId: note.id }} search={search ?? {}} className={css.row}>
      <span aria-hidden>{note.icon ?? '📄'}</span>
      {children ?? <span className={css.ellipsis}>{note.displayTitle}</span>}
    </Link>
  )
}

const OPEN_KEY = 'mdread:open-folders'

function readOpenFolders(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]'))
  } catch {
    return new Set()
  }
}

export function FolderTree({ library }: { library: Library }) {
  const [open, setOpen] = useState(readOpenFolders)
  const rows = useMemo(() => visibleRows(library.tree, open), [library, open])
  const toggle = (key: string) => {
    const next = new Set(open)
    if (!next.delete(key)) next.add(key)
    localStorage.setItem(OPEN_KEY, JSON.stringify([...next]))
    setOpen(next)
  }
  return (
    <VirtualList id="tree" items={rows} itemKey={(row) => `${row.kind}:${row.key}`}>
      {(row) => (
        <div style={{ paddingLeft: row.depth * 20 }}>
          {row.kind === 'note' ? (
            <NoteLink note={row.note} />
          ) : (
            <button className={css.row} aria-expanded={open.has(row.key)} onClick={() => toggle(row.key)}>
              <span aria-hidden className={css.arrow} />
              <span className={css.ellipsis}>{row.name}</span>
            </button>
          )}
        </div>
      )}
    </VirtualList>
  )
}
