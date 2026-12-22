import MiniSearch from 'minisearch'
import { isNote, type Store } from '../store/store'
import { fold, withoutFrontmatter } from './text'

const MAX_HITS = 50
const SNIPPET_BEFORE = 40
const SNIPPET_LENGTH = 160

export type SearchHit = {
  id: string
  /** Set when the text of the note matched. */
  snippet?: string
  /** The text to look for inside the note. */
  match?: string
}

type Document = { id: string; title: string; aliases: string; tags: string; body: string }

/** Rough plain text of a note, for the index and for snippets. */
function plainText(markdown: string) {
  return withoutFrontmatter(markdown)
    .replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`>#|=~]+|^\s*[-+]\s/gm, ' ')
    .replace(/\s+/g, ' ')
    .normalize('NFC')
    .trim()
}

function findMatch(text: string, query: string, terms: string[]): Pick<SearchHit, 'snippet' | 'match'> {
  const folded = fold(text)
  const longestFirst = [...terms].sort((a, b) => b.length - a.length)
  for (const wanted of [fold(query), ...longestFirst]) {
    const at = folded.indexOf(wanted)
    if (at < 0) continue
    const start = at <= SNIPPET_BEFORE ? 0 : text.indexOf(' ', at - SNIPPET_BEFORE) + 1
    const from = start > at ? at : start
    const end = from + SNIPPET_LENGTH
    return {
      snippet: (from > 0 ? '…' : '') + text.slice(from, end) + (end < text.length ? '…' : ''),
      match: text.slice(at, at + wanted.length),
    }
  }
  return {}
}

export function createSearch(store: Store) {
  const index = new MiniSearch<Document>({
    fields: ['title', 'aliases', 'tags', 'body'],
    processTerm: (term) => fold(term),
    searchOptions: {
      boost: { title: 20, aliases: 10, tags: 5 },
      combineWith: 'AND',
      prefix: true,
      fuzzy: (term) => (term.length > 4 ? 0.2 : false),
    },
  })
  /** Which version of each note is in the index. */
  const indexed = new Map<string, string>()
  let stale = true
  let refreshing: Promise<void> | undefined

  async function refresh() {
    stale = false
    const [files, notes] = await Promise.all([store.allFiles(), store.allNotes()])
    const infos = new Map(notes.map((note) => [note.id, note]))
    const seen = new Set<string>()
    for (const file of files) {
      const info = infos.get(file.id)
      if (!isNote(file.path)) continue
      seen.add(file.id)
      const version = `${info?.rev}:${file.path}`
      if (indexed.get(file.id) === version) continue
      const name = file.path.slice(file.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
      const document: Document = {
        id: file.id,
        title: info?.title && info.title !== name ? `${info.title} ${name}` : name,
        aliases: info?.aliases.join(' ') ?? '',
        tags: info?.tags.join(' ') ?? '',
        body: plainText((await store.getBody(file.id)) ?? ''),
      }
      if (indexed.has(file.id)) index.discard(file.id)
      index.add(document)
      indexed.set(file.id, version)
    }
    for (const id of indexed.keys()) {
      if (seen.has(id)) continue
      index.discard(id)
      indexed.delete(id)
    }
  }

  return {
    /** Call after notes changed; the index catches up before the next search. */
    markStale() {
      stale = true
    },

    async query(text: string): Promise<SearchHit[]> {
      if (!text.trim()) return []
      while (stale || refreshing) await (refreshing ??= refresh().finally(() => (refreshing = undefined)))
      const results = index.search(text).slice(0, MAX_HITS)
      return Promise.all(
        results.map(async (result) => ({
          id: result.id as string,
          ...findMatch(plainText((await store.getBody(result.id)) ?? ''), text.trim(), result.terms),
        })),
      )
    },
  }
}

export type Search = ReturnType<typeof createSearch>
