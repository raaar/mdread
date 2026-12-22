import { byName } from '../dropbox/api'
import { isNote, type FileRecord, type NoteRecord, type Store, type WikiFolder } from '../store/store'

export type Note = NoteRecord & { name: string; displayTitle: string; path: string }

export type Folder = { kind: 'folder'; key: string; name: string; children: TreeNode[] }
type TreeNode = Folder | { kind: 'note'; key: string; name: string; note: Note }
export type Row = TreeNode & { depth: number }

const normalize = (text: string) => text.normalize('NFC').toLowerCase()
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const depthOf = (folder: string) => (folder ? folder.split('/').length : 0)

function addTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** Joins a relative link with the folder it appears in; undefined when it leaves the wiki. */
function joinPath(folder: string, target: string): string | undefined {
  const parts = folder ? folder.split('/') : []
  for (const part of target.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return undefined
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** Everything the reader needs to know about the wiki, derived from the stored files and notes. */
export function buildLibrary(root: WikiFolder, files: FileRecord[], records: NoteRecord[]) {
  const infos = new Map(records.map((record) => [record.id, record]))
  const fileById = new Map(files.map((file) => [file.id, file]))
  const relative = (file: FileRecord) => file.path.slice(root.path.length + 1)
  /** Normalised path inside the wiki, by file id. */
  const keys = new Map(files.map((file) => [file.id, normalize(relative(file))]))

  const notes = new Map<string, Note>()
  const byFileName = new Map<string, string[]>()
  const byAlias = new Map<string, string[]>()
  for (const file of files) {
    const key = keys.get(file.id)!
    addTo(byFileName, key.slice(key.lastIndexOf('/') + 1), file.id)
    if (!isNote(file.path)) continue
    const name = relative(file).split('/').at(-1)!.replace(/\.md$/i, '')
    const info = infos.get(file.id) ?? { id: file.id, rev: '', aliases: [], tags: [], links: [] }
    notes.set(file.id, { ...info, name, displayTitle: info.title ?? name, path: relative(file) })
    for (const alias of info.aliases) addTo(byAlias, normalize(alias), file.id)
  }

  function closest(ids: string[], from: string): string | undefined {
    const rank = (id: string) => {
      const folder = folderOf(keys.get(id)!)
      const isAncestor = folder === '' || from === folder || from.startsWith(`${folder}/`)
      return isAncestor ? depthOf(from) - depthOf(folder) : Infinity
    }
    return ids
      .map((id) => ({ id, key: keys.get(id)!, rank: rank(id) }))
      .sort((a, b) => (a.rank === b.rank ? a.key.length - b.key.length || (a.key < b.key ? -1 : 1) : a.rank - b.rank))[0]?.id
  }

  function resolve(target: string, fromId: string): string | undefined {
    const wanted = normalize(target).replace(/^\//, '')
    const from = folderOf(keys.get(fromId) ?? '')
    const fileName = wanted.slice(wanted.lastIndexOf('/') + 1)
    for (const extension of ['.md', '']) {
      const candidates = byFileName.get(fileName + extension) ?? []
      if (!wanted.includes('/')) {
        const match = closest(candidates, from)
        if (match) return match
        continue
      }
      const exact = joinPath(from, wanted + extension)
      const suffix = wanted.replace(/^(\.\.?\/)+/, '') + extension
      const match =
        candidates.find((id) => keys.get(id) === exact) ??
        closest(candidates.filter((id) => `/${keys.get(id)}`.endsWith(`/${suffix}`)), from)
      if (match) return match
    }
    return closest(byAlias.get(wanted) ?? [], from)
  }

  const sortNotes = (list: Iterable<Note>) => [...list].sort((a, b) => byName.compare(a.displayTitle, b.displayTitle))

  const linkedFrom = new Map<string, Set<string>>()
  const tagged = new Map<string, { name: string; ids: Set<string> }>()
  for (const note of notes.values()) {
    for (const link of note.links) {
      const id = resolve(link, note.id)
      if (!id || id === note.id) continue
      if (!linkedFrom.has(id)) linkedFrom.set(id, new Set())
      linkedFrom.get(id)!.add(note.id)
    }
    for (const tag of note.tags) {
      const parts = tag.split('/')
      parts.forEach((_, index) => {
        const name = parts.slice(0, index + 1).join('/')
        const key = normalize(name)
        if (!tagged.has(key)) tagged.set(key, { name, ids: new Set() })
        tagged.get(key)!.ids.add(note.id)
      })
    }
  }
  const pick = (ids: Iterable<string> = []) => sortNotes([...ids].map((id) => notes.get(id)!))

  return {
    root,
    notes,
    resolve,
    file: (id: string) => fileById.get(id),
    tree: buildTree(root, notes.values()),
    tags: [...tagged.values()].map(({ name, ids }) => ({ name, count: ids.size })).sort((a, b) => byName.compare(a.name, b.name)),
    backlinks: (id: string) => pick(linkedFrom.get(id)),
    notesTagged: (tag: string) => pick(tagged.get(normalize(tag))?.ids),
    breadcrumbs: (id: string) => folderOf(notes.get(id)?.path ?? '').split('/').filter(Boolean),
  }
}

export type Library = ReturnType<typeof buildLibrary>

function buildTree(root: WikiFolder, notes: Iterable<Note>): Folder {
  const top: Folder = { kind: 'folder', key: '', name: root.name, children: [] }
  const folders = new Map([['', top]])
  const folderAt = (path: string): Folder => {
    const key = normalize(path)
    const existing = folders.get(key)
    if (existing) return existing
    const folder: Folder = { kind: 'folder', key, name: path.slice(path.lastIndexOf('/') + 1), children: [] }
    folders.set(key, folder)
    folderAt(folderOf(path)).children.push(folder)
    return folder
  }
  for (const note of notes) {
    folderAt(folderOf(note.path)).children.push({ kind: 'note', key: note.id, name: note.displayTitle, note })
  }
  for (const folder of folders.values()) {
    folder.children.sort((a, b) => (a.kind === b.kind ? byName.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1))
  }
  return top
}

export function visibleRows(folder: Folder, open: ReadonlySet<string>, depth = 0): Row[] {
  return folder.children.flatMap((node): Row[] => [
    { ...node, depth },
    ...(node.kind === 'folder' && open.has(node.key) ? visibleRows(node, open, depth + 1) : []),
  ])
}

export async function loadLibrary(store: Store): Promise<Library | null> {
  const root = await store.getMeta('wikiFolder')
  if (!root) return null
  const [files, notes] = await Promise.all([store.allFiles(), store.allNotes()])
  return buildLibrary(root, files, notes)
}
