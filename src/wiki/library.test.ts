import { describe, expect, test } from 'vitest'
import type { FileRecord, NoteRecord } from '../store/store'
import { buildLibrary } from './library'
import { parseNote } from './markdown'

function wiki(notes: Record<string, string>, root = '/Wiki') {
  const files: FileRecord[] = Object.keys(notes).map((name) => {
    const path = `${root}/${name}`
    return { id: name, rev: '1', path, pathLower: path.toLowerCase(), size: 1, modified: '' }
  })
  const records: NoteRecord[] = Object.entries(notes)
    .filter(([name]) => name.endsWith('.md'))
    .map(([name, text]) => ({ id: name, rev: '1', ...parseNote(text) }))
  return buildLibrary({ path: root, name: 'Wiki' }, files, records)
}

describe('resolving links', () => {
  test('matches names without regard to case, and aliases', () => {
    const lib = wiki({ 'a.md': '', 'Deep/My Note.md': '---\naliases: Nick\n---' })
    expect(lib.resolve('my note', 'a.md')).toBe('Deep/My Note.md')
    expect(lib.resolve('NICK', 'a.md')).toBe('Deep/My Note.md')
    expect(lib.resolve('missing', 'a.md')).toBeUndefined()
  })

  test('a file name wins over an alias', () => {
    const lib = wiki({ 'x/T.md': '', 'O.md': '---\nalias: T\n---' })
    expect(lib.resolve('T', 'O.md')).toBe('x/T.md')
  })

  test('matches whole path segments from the end', () => {
    const lib = wiki({ 'a/b/N.md': '', 'xb/N.md': '', 's.md': '' })
    expect(lib.resolve('b/N', 's.md')).toBe('a/b/N.md')
  })

  test('prefers the same folder, then the nearest ancestor, then the shortest path', () => {
    const lib = wiki({ 'N.md': '', 'p/N.md': '', 'p/q/r/from.md': '', 'z/N.md': '', 'z/from.md': '', 'k/M.md': '', 'k/k/M.md': '' })
    expect(lib.resolve('N', 'z/from.md')).toBe('z/N.md')
    expect(lib.resolve('N', 'p/q/r/from.md')).toBe('p/N.md')
    expect(lib.resolve('M', 'z/from.md')).toBe('k/M.md')
  })

  test('finds attachments, names with dots, relative links and decomposed accents', () => {
    const lib = wiki({ 'img/cat.png': '', 'v1.2.md': '', 'd/a.md': '', 'd/b.md': '', 'b.md': '', ['cafe\u0301.md']: '' })
    expect(lib.resolve('cat.png', 'b.md')).toBe('img/cat.png')
    expect(lib.resolve('v1.2', 'b.md')).toBe('v1.2.md')
    expect(lib.resolve('../b.md', 'd/a.md')).toBe('b.md')
    expect(lib.resolve('café', 'b.md')).toBe('cafe\u0301.md')
  })
})

test('backlinks list each linking note once and skip self links', () => {
  const lib = wiki({ 'a.md': '[[b]] [[B]]', 'b.md': '[[b]]', 'c.md': '![[b]]' })
  expect(lib.backlinks('b.md').map((n) => n.id)).toEqual(['a.md', 'c.md'])
})

test('nested tags count under their parents, ignoring case', () => {
  const lib = wiki({ 'a.md': '#Work/Alpha', 'b.md': '#work', 'c.md': '#workshop' })
  expect(lib.notesTagged('work').map((n) => n.id)).toEqual(['a.md', 'b.md'])
  expect(lib.tags.map((t) => [t.name, t.count])).toEqual([['Work', 2], ['Work/Alpha', 1], ['workshop', 1]])
})

test('a folder lists what is directly inside it, folders first', () => {
  const lib = wiki({ 'z.md': '', 'B/x.md': '', 'B/C/y.md': '', 'only/pic.png': '' })
  const names = (key: string) => lib.folder(key)?.children.map((entry) => entry.name)
  expect(names('')).toEqual(['B', 'z'])
  expect(names('B')).toEqual(['C', 'x'])
  expect(names('b/c')).toEqual(['y'])
  expect(names('only')).toBeUndefined()
})

test('breadcrumbs use the folders inside the wiki', () => {
  const lib = wiki({ 'B/C/y.md': '' })
  expect(lib.breadcrumbs('B/C/y.md')).toEqual(['B', 'C'])
})

test('works when the whole Dropbox is the wiki', () => {
  const lib = wiki({ 'B/y.md': '' }, '')
  expect(lib.breadcrumbs('B/y.md')).toEqual(['B'])
})
