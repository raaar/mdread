import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import type { FileRecord } from '../store/store'
import type { Library, Note } from '../wiki/library'
import { headingKey, localTarget, noteBody, readUrl, remarkPlugins, safeUrl, sectionOf, splitTarget } from '../wiki/markdown'
import css from './app.module.css'
import { editLink } from './edit-link'
import { FindBar } from './find'
import { NoteLink } from './lists'
import { useBody, useLibrary, useRememberNote, useServices } from './services'
import { TopBar } from './shell'

const IMAGE_TYPES: Record<string, string> = {
  avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', heic: 'image/heic', jpeg: 'image/jpeg',
  jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp',
}
/** Hub notes can have thousands of backlinks. */
const BACKLINKS_STEP = 20

const extensionOf = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase()
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** An attachment's local URL. Downloads it on first use and keeps it for offline reading. */
function useAttachment(file: FileRecord, enabled: boolean, type: string) {
  const { api, store } = useServices()
  const query = useQuery({
    queryKey: ['blob', file.id, file.rev],
    enabled,
    gcTime: 0, // Blobs live in IndexedDB; do not also hold them in memory.
    queryFn: async () => {
      const stored = await store.getBlob(file.id)
      if (stored?.rev === file.rev) return stored.blob
      try {
        const blob = await api.download(file.id)
        if (!blob) throw new Error('Deleted')
        await store.putBlob(file.id, file.rev, blob)
        return blob
      } catch (error) {
        if (stored) return stored.blob
        throw error
      }
    },
  })
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!query.data) return
    const next = URL.createObjectURL(new Blob([query.data], { type }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [query.data, type])
  return { ...query, url }
}

function ImageAttachment({ file, alt, className }: { file: FileRecord; alt: string; className?: string }) {
  const { url, isError, refetch } = useAttachment(file, true, IMAGE_TYPES[extensionOf(file.path)] ?? '')
  // Obsidian uses the label of an image embed for its size.
  const width = /^(\d+)(x\d+)?$/.exec(alt)?.[1]
  if (isError) {
    return (
      <button className={css.placeholder} onClick={() => refetch()}>
        {nameOf(file.path)} is not available offline. Tap to try again.
      </button>
    )
  }
  if (!url) return <span className={css.placeholder}>Loading {nameOf(file.path)}…</span>
  return <img src={url} alt={width ? nameOf(file.path) : alt || nameOf(file.path)} width={width} className={className} />
}

function FileAttachment({ file, children }: { file: FileRecord; children?: ReactNode }) {
  const [wanted, setWanted] = useState(false)
  // Never the real type: an SVG or HTML file opened as a page could run scripts and read the Dropbox token.
  const { url, isError, refetch } = useAttachment(file, wanted, 'application/octet-stream')
  const label = children ?? nameOf(file.path)
  if (url) {
    return (
      <a href={url} download={nameOf(file.path)}>
        📎 {label} (open)
      </a>
    )
  }
  return (
    <button className={css.inlineButton} onClick={() => (wanted ? refetch() : setWanted(true))}>
      📎 {label}
      {isError ? ' (not available offline)' : wanted ? ' (loading…)' : ''}
    </button>
  )
}

type Context = { library: Library; note: Note; embedded: boolean }

const NoteContext = createContext<Context | null>(null)

/** A link target inside the wiki, from either a wikilink or a relative markdown link. */
function useTarget(url: string | undefined, { library, note }: Context) {
  const parsed = readUrl(url)
  const target = parsed.kind === 'wiki' ? parsed.value : parsed.kind === 'other' ? localTarget(parsed.value) : undefined
  if (target === undefined) return undefined
  const { name, heading } = splitTarget(target)
  const id = name ? library.resolve(name, note.id) : note.id
  return { heading, note: id ? library.notes.get(id) : undefined, file: id ? library.file(id) : undefined }
}

function scrollToHeading(root: ParentNode | null, heading: string) {
  const headings = root?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []
  const match = [...headings].find((element) => headingKey(element.textContent) === headingKey(heading))
  match?.scrollIntoView()
  return match !== undefined
}

function HeadingLink({ note, heading, children }: { note: Note; heading?: string; children?: ReactNode }) {
  const current = useContext(NoteContext)!
  return (
    <Link
      // Tapping the same heading link again changes nothing in the address, so scroll here.
      onClick={(event) => {
        if (heading && note.id === current.note.id) scrollToHeading(event.currentTarget.closest('article'), heading)
      }}
      to="/n/$noteId"
      params={{ noteId: note.id }}
      search={heading ? { h: heading } : {}}
      resetScroll={!heading} // The note scrolls to the heading itself.
      className={css.wikiLink}
    >
      {children}
    </Link>
  )
}

function NoteAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const context = useContext(NoteContext)!
  const target = useTarget(href, context)
  const url = readUrl(href)
  if (url.kind === 'tag') {
    return (
      <Link to="/tag/$tag" params={{ tag: url.value }} className={css.tag}>
        {children}
      </Link>
    )
  }
  if (href?.startsWith('#')) {
    // Footnotes have ids; other anchors point to a heading.
    if (href.startsWith('#user-content-')) return <a href={href}>{children}</a>
    return (
      <HeadingLink note={context.note} heading={splitTarget(localTarget(`x${href}`)!).heading}>
        {children}
      </HeadingLink>
    )
  }
  if (!href) return <span>{children}</span>
  if (!target) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    )
  }
  if (target.note) {
    return (
      <HeadingLink note={target.note} heading={target.heading}>
        {children}
      </HeadingLink>
    )
  }
  if (target.file) return <FileAttachment file={target.file}>{children}</FileAttachment>
  return <span className={css.unresolved}>{children}</span>
}

function NoteImage({ src, alt = '' }: { src?: string; alt?: string }) {
  const context = useContext(NoteContext)!
  const target = useTarget(src, context)
  if (!target) return <img src={src} alt={alt} loading="lazy" />
  if (target.note && target.note.id !== context.note.id && !context.embedded) {
    return <EmbeddedNote note={target.note} heading={target.heading} library={context.library} />
  }
  if (target.note) return <NoteAnchor href={src}>{alt || target.note.displayTitle}</NoteAnchor>
  if (!target.file) return <span className={css.unresolved}>{splitTarget(readUrl(src).value).name}</span>
  if (extensionOf(target.file.path) in IMAGE_TYPES) return <ImageAttachment file={target.file} alt={alt} />
  return <FileAttachment file={target.file} />
}

function EmbeddedNote({ note, heading, library }: { note: Note; heading?: string; library: Library }) {
  const text = useBody(note.id, note.rev)
  if (text == null) return null
  const body = noteBody(text, note.displayTitle)
  return (
    <div className={css.embed}>
      <Link to="/n/$noteId" params={{ noteId: note.id }} search={{}} className={css.embedTitle}>
        {note.displayTitle}
      </Link>
      <NoteContent text={heading ? sectionOf(body, heading) : body} note={note} library={library} embedded />
    </div>
  )
}

/** Defined once: new component types would make React rebuild the note, reloading its images. */
const components: Components = {
  a: ({ href, children }) => <NoteAnchor href={href}>{children}</NoteAnchor>,
  img: ({ src, alt }) => <NoteImage src={typeof src === 'string' ? src : undefined} alt={alt} />,
  table: ({ children }) => (
    <div className={css.tableScroll}>
      <table>{children}</table>
    </div>
  ),
}

const NoteContent = memo(function NoteContent({ text, library, note, embedded }: Context & { text: string }) {
  const context = useMemo(() => ({ library, note, embedded }), [library, note, embedded])
  return (
    <NoteContext value={context}>
      <Markdown remarkPlugins={remarkPlugins} urlTransform={safeUrl} skipHtml components={components}>
        {text}
      </Markdown>
    </NoteContext>
  )
})

function Cover({ context }: { context: Context }) {
  const cover = context.note.cover ?? ''
  const link = /^!?\[\[([^\]|]+)/.exec(cover)?.[1]
  const target = useTarget(link ? `wiki:${encodeURIComponent(link)}` : cover, context)
  if (target?.file) return <ImageAttachment file={target.file} alt="" className={css.cover} />
  if (/^https:/.test(cover)) return <img src={cover} alt="" className={css.cover} />
  return null
}

function Backlinks({ note, library }: { note: Note; library: Library }) {
  const links = useMemo(() => library.backlinks(note.id), [library, note.id])
  const [shown, setShown] = useState(BACKLINKS_STEP)
  if (!links.length) return null
  return (
    <section aria-label="Backlinks" className={css.backlinks}>
      <h2>Backlinks</h2>
      {links.slice(0, shown).map((source) => (
        <Backlink key={source.id} source={source} target={note} library={library} />
      ))}
      {links.length > shown && (
        <button className={css.secondary} onClick={() => setShown(shown + BACKLINKS_STEP)}>
          Show more ({links.length - shown})
        </button>
      )}
    </section>
  )
}

function Backlink({ source, target, library }: { source: Note; target: Note; library: Library }) {
  const text = useBody(source.id, source.rev)
  const snippet = useMemo(() => {
    const line = text?.split('\n').find((candidate) =>
      [...candidate.matchAll(/\[\[([^[\]|]+)/g)].some((m) => library.resolve(splitTarget(m[1]!).name, source.id) === target.id),
    )
    return line
      ?.replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, '$1')
      .replace(/^[\s>#*+-]+|[*`]/g, '')
      .slice(0, 200)
  }, [text, library, source, target])
  return (
    <NoteLink note={source}>
      <span>
        <span>{source.displayTitle}</span>
        {snippet && <span className={css.snippet}>{snippet}</span>}
      </span>
    </NoteLink>
  )
}

export function NotePage({ noteId, heading, query }: { noteId: string; heading?: string; query?: string }) {
  const library = useLibrary()
  const note = library?.notes.get(noteId)
  if (!library) return null
  if (!note) {
    return (
      <>
        <TopBar title="" />
        <main className={css.page}>
          <p className={css.status}>This note no longer exists.</p>
        </main>
      </>
    )
  }
  return <OpenNote key={`${noteId}:${query}`} note={note} library={library} heading={heading} query={query} />
}

function OpenNote({ note, library, heading, query }: { note: Note; library: Library; heading?: string; query?: string }) {
  const text = useBody(note.id, note.rev)
  const content = useRef<HTMLElement>(null)
  const [finding, setFinding] = useState(query !== undefined)
  const isLoaded = text != null
  const file = library.file(note.id)
  useRememberNote(note.id)

  useEffect(() => {
    if (!heading || !isLoaded) return
    if (!scrollToHeading(content.current, heading)) window.scrollTo(0, 0)
  }, [heading, isLoaded])

  return (
    <>
      <TopBar title={[...library.breadcrumbs(note.id), note.displayTitle].join(' / ')}>
        <button className={css.icon} aria-label="Find in note" onClick={() => setFinding(!finding)}>
          ⌕
        </button>
        {file && (
          <a className={css.icon} aria-label="Edit with Claude" href={editLink(file.path)} target="_blank" rel="noreferrer">
            ✎
          </a>
        )}
      </TopBar>
      {finding && isLoaded && <FindBar content={content} initial={query ?? ''} onClose={() => setFinding(false)} />}
      <main className={css.page}>
        {note.cover && <Cover context={{ library, note, embedded: false }} />}
        {note.icon && <div className={css.noteIcon}>{note.icon}</div>}
        <h1>{note.displayTitle}</h1>
        {text === null && <p className={css.status}>This note has not been downloaded yet.</p>}
        {isLoaded && (
          <article ref={content} className="prose">
            <NoteContent text={noteBody(text, note.displayTitle)} note={note} library={library} embedded={false} />
          </article>
        )}
        <Backlinks note={note} library={library} />
        {note.tags.length > 0 && (
          <div className={css.chips}>
            {note.tags.map((tag) => (
              <Link key={tag} to="/tag/$tag" params={{ tag }} className={css.chip}>
                #{tag}
              </Link>
            ))}
          </div>
        )}
      </main>
    </>
  )
}
