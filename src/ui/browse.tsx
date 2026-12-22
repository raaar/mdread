import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useDeferredValue } from 'react'
import { fold } from '../wiki/text'
import css from './app.module.css'
import { NoteLink, VirtualList } from './lists'
import { useLibrary, useServices } from './services'
import { TopBar } from './shell'

function TagLink({ tag }: { tag: { name: string; count: number } }) {
  return (
    <Link to="/tag/$tag" params={{ tag: tag.name }} className={css.row}>
      <span className={css.ellipsis}>#{tag.name}</span>
      <span className={css.muted}>{tag.count}</span>
    </Link>
  )
}

export function TagsPage() {
  const library = useLibrary()
  if (!library) return null
  return (
    <div className={css.screen}>
      <TopBar title="Tags" library={library} />
      {library.tags.length === 0 && <p className={css.empty}>No tags yet.</p>}
      <VirtualList id="tags" items={library.tags} itemKey={(tag) => tag.name}>
        {(tag) => <TagLink tag={tag} />}
      </VirtualList>
    </div>
  )
}

export function TagPage({ tag }: { tag: string }) {
  const library = useLibrary()
  if (!library) return null
  const nested = library.tags.filter((other) => fold(other.name).startsWith(`${fold(tag)}/`))
  return (
    <div className={css.screen}>
      <TopBar title={`#${tag}`} library={library} />
      {nested.length > 0 && (
        <div className={`${css.chips} ${css.chipRow}`}>
          {nested.map((other) => (
            <Link key={other.name} to="/tag/$tag" params={{ tag: other.name }} className={css.chip}>
              #{other.name}
            </Link>
          ))}
        </div>
      )}
      <VirtualList key={tag} id={`tag:${tag}`} items={library.notesTagged(tag)} itemKey={(note) => note.id}>
        {(note) => <NoteLink note={note} />}
      </VirtualList>
    </div>
  )
}

function Marked({ text, match }: { text: string; match: string }) {
  const at = fold(text).indexOf(fold(match))
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + match.length)}</mark>
      {text.slice(at + match.length)}
    </>
  )
}

export function SearchPage({ query }: { query: string }) {
  const { search } = useServices()
  const navigate = useNavigate()
  const library = useLibrary()
  const text = useDeferredValue(query.trim())
  const tagsOnly = text.startsWith('#')
  const results = useQuery({
    queryKey: ['library', 'search', text], // Under "library", so a sync also refreshes the results.
    queryFn: () => search.query(text),
    enabled: text !== '' && !tagsOnly,
    placeholderData: keepPreviousData,
  })
  if (!library) return null

  const wantedTag = fold(text.replace(/^#/, ''))
  const tags = text ? library.tags.filter((tag) => fold(tag.name).includes(wantedTag)).slice(0, tagsOnly ? 100 : 5) : []
  const hits = text && !tagsOnly ? (results.data ?? []) : []
  // Kept in the address, so going back from a note returns to the results.
  const setQuery = (q: string) => navigate({ to: '/search', search: q ? { q } : {}, replace: true })

  return (
    <>
      <header className={css.bar}>
        <Link to="/" className={css.icon} aria-label="Back">
          ‹
        </Link>
        <input
          type="search"
          className={css.searchInput}
          placeholder="Search notes, or # for tags"
          aria-label="Search"
          defaultValue={query}
          autoFocus={!query}
          autoCapitalize="none"
          onChange={(event) => void setQuery(event.target.value)}
        />
      </header>
      <main className={css.page}>
        {tags.map((tag) => (
          <TagLink key={tag.name} tag={tag} />
        ))}
        {hits.map((hit) => {
          const note = library.notes.get(hit.id)
          if (!note) return null
          return (
            <NoteLink key={hit.id} note={note} search={hit.match ? { q: hit.match } : {}}>
              <span>
                <span>{note.displayTitle}</span>
                {hit.snippet && (
                  <span className={css.snippet}>
                    <Marked text={hit.snippet} match={hit.match ?? ''} />
                  </span>
                )}
              </span>
            </NoteLink>
          )
        })}
        {results.isFetching && !results.data && <p className={css.status}>Searching…</p>}
        {results.error && <p className={css.error}>{results.error.message}</p>}
        {text && !tags.length && !hits.length && !results.isFetching && !results.error && (
          <p className={css.status}>Nothing found.</p>
        )}
      </main>
    </>
  )
}
