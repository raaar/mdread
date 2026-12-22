import { beforeEach, expect, test } from 'vitest'
import { openStore, type Store } from '../store/store'
import { parseNote } from './markdown'
import { createSearch } from './search'

let store: Store
let search: ReturnType<typeof createSearch>

async function put(name: string, text: string, rev = '1') {
  const path = `/Wiki/${name}.md`
  await store.applyChanges([{ kind: 'file', id: name, rev, path, pathLower: path.toLowerCase(), size: 1, modified: '' }], undefined)
  await store.saveNote({ id: name, rev, ...parseNote(text) }, text)
  search.markStale()
}
const ids = async (query: string) => (await search.query(query)).map((hit) => hit.id)

beforeEach(async () => {
  store = await openStore(`search-${crypto.randomUUID()}`)
  search = createSearch(store)
})

test('ranks title, then alias, then tag, then text', async () => {
  await put('d', 'some garden text')
  await put('c', '#garden')
  await put('b', '---\naliases: garden\n---')
  await put('Garden', '')
  expect(await ids('garden')).toEqual(['Garden', 'b', 'c', 'd'])
})

test('matches while typing, with small typos and without accents', async () => {
  await put('a', 'Crème brûlée recipe')
  expect(await ids('brul')).toEqual(['a'])
  expect(await ids('recipie')).toEqual(['a'])
})

test('needs every word to match', async () => {
  await put('a', 'red apple')
  await put('b', 'red pear')
  expect(await ids('red apple')).toEqual(['a'])
})

test('gives a readable snippet around the match and the text to find in the note', async () => {
  await put('a', `---\ntitle: T\n---\n${'intro '.repeat(60)}\nsee [[Target|the **moon**]] tonight`)
  const [hit] = await search.query('moon')
  expect(hit!.snippet).toMatch(/^….*see the moon tonight$/)
  expect(hit!.match).toBe('moon')
})

test('follows changed and deleted notes', async () => {
  await put('a', 'old words')
  await put('b', 'old words')
  expect(await ids('old')).toHaveLength(2)
  await put('a', 'fresh', '2')
  await store.applyChanges([{ kind: 'deleted', pathLower: '/wiki/b.md' }], undefined)
  await store.removeOrphans()
  search.markStale()
  expect(await ids('old')).toEqual([])
  expect(await ids('fresh')).toEqual(['a'])
})
