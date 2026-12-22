import { openDB } from 'idb'
import { expect, test } from 'vitest'
import { openStore } from './store'

test('upgrading keeps the notes readable but marks them for a new download', async () => {
  const name = `upgrade-${crypto.randomUUID()}`
  const old = await openDB(name, 2, {
    upgrade(db) {
      db.createObjectStore('meta')
      db.createObjectStore('files', { keyPath: 'id' }).createIndex('pathLower', 'pathLower')
      db.createObjectStore('notes', { keyPath: 'id' })
      db.createObjectStore('bodies')
      db.createObjectStore('blobs')
    },
  })
  await old.put('notes', { id: 'a', rev: '1', title: 'A', aliases: [], tags: [], links: [] })
  await old.put('bodies', 'text', 'a')
  old.close()

  const store = await openStore(name)
  expect(await store.allNotes()).toEqual([{ id: 'a', rev: '', title: 'A', aliases: [], tags: [], links: [] }])
  expect(await store.getBody('a')).toBe('text')
})
