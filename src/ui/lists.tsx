import { Link } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useRef, type ReactNode } from 'react'
import type { Folder, FolderEntry, Note } from '../wiki/library'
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

type Row = FolderEntry | { kind: 'recent'; key: string; note: Note } | { kind: 'heading'; key: string }

/** What is directly inside a folder, after any recent notes. Folders open as pages of their own. */
export function FolderList({ folder, recent = [] }: { folder: Folder; recent?: Note[] }) {
  const rows: Row[] = recent.length
    ? [
        { kind: 'heading', key: 'Recent' },
        ...recent.map((note) => ({ kind: 'recent' as const, key: note.id, note })),
        { kind: 'heading', key: 'All notes' },
        ...folder.children,
      ]
    : folder.children
  return (
    <VirtualList id={`folder:${folder.key}`} items={rows} itemKey={(row) => `${row.kind}:${row.key}`}>
      {(row) => {
        if (row.kind === 'heading') return <h2 className={css.listHeading}>{row.key}</h2>
        if (row.kind !== 'folder') return <NoteLink note={row.note} />
        return (
          <Link to="/f/$folder" params={{ folder: row.key }} className={css.row}>
            <span aria-hidden>📁</span>
            <span className={css.ellipsis}>{row.name}</span>
          </Link>
        )
      }}
    </VirtualList>
  )
}
