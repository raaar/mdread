import { beforeEach, expect, test } from 'vitest'
import { CursorExpiredError, type Change, type ChangePage } from '../dropbox/api'
import { SignInRequiredError } from '../dropbox/auth'
import { openStore, type Store } from '../store/store'
import { createSync } from './sync'

let store: Store

/** An in-memory Dropbox folder that records changes the way the real listing API reports them. */
class FakeDropbox {
  log: Change[] = []
  content = new Map<string, string>()
  downloads: string[] = []
  expireCursor = false
  failDownloads: Error | undefined

  put(path: string, text: string, id = `id:${path}`, rev = String(this.log.length)) {
    this.content.set(id, text)
    this.log.push({ kind: 'file', id, rev, path, pathLower: path.toLowerCase(), size: text.length, modified: '2026-01-01T00:00:00Z' })
  }
  remove(path: string) {
    this.log.push({ kind: 'deleted', pathLower: path.toLowerCase() })
  }
  move(from: string, to: string, id: string, rev: string) {
    const text = this.content.get(id)!
    this.remove(from)
    this.put(to, text, id, rev)
  }
  page = (start: number): ChangePage => ({ changes: this.log.slice(start), cursor: String(this.log.length), hasMore: false })
  listChanges = async () => this.page(0)
  continueChanges = async (cursor: string) => {
    if (this.expireCursor) throw new CursorExpiredError()
    return this.page(Number(cursor))
  }
  download = async (id: string) => {
    if (this.failDownloads) throw this.failDownloads
    this.downloads.push(id)
    const text = this.content.get(id)
    return text === undefined ? undefined : new Blob([text])
  }
}

let dropbox: FakeDropbox
let sync: ReturnType<typeof createSync>

beforeEach(async () => {
  store = await openStore(`sync-${crypto.randomUUID()}`)
  await store.setMeta('wikiFolder', { path: '/Wiki', name: 'Wiki' })
  dropbox = new FakeDropbox()
  sync = createSync({ store, api: dropbox, now: () => 42 })
})

const paths = async () => (await store.allFiles()).map((f) => f.path).sort()

test('first sync stores every note but does not download attachments', async () => {
  dropbox.put('/Wiki/Home.md', '# Hello')
  dropbox.put('/Wiki/img/cat.png', 'png')
  await sync.run()
  expect(await store.getBody('id:/Wiki/Home.md')).toBe('# Hello')
  expect(await paths()).toEqual(['/Wiki/Home.md', '/Wiki/img/cat.png'])
  expect(dropbox.downloads).toEqual(['id:/Wiki/Home.md'])
  expect(sync.status()).toMatchObject({ state: 'idle', lastSync: 42 })
})

test('ignores dot-folders inside the wiki, but not above it', async () => {
  await store.setMeta('wikiFolder', { path: '/.private/Wiki', name: 'Wiki' })
  dropbox.put('/.private/Wiki/.obsidian/x.md', 'no')
  dropbox.put('/.private/Wiki/yes.md', 'yes')
  await sync.run()
  expect(await paths()).toEqual(['/.private/Wiki/yes.md'])
})

test('second sync downloads only what changed', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  dropbox.put('/Wiki/b.md', 'b')
  await sync.run()
  dropbox.downloads = []
  dropbox.put('/Wiki/a.md', 'a2')
  await sync.run()
  expect(dropbox.downloads).toEqual(['id:/Wiki/a.md'])
  expect(await store.getBody('id:/Wiki/a.md')).toBe('a2')
})

test('a renamed note keeps its content without a new download', async () => {
  dropbox.put('/Wiki/old.md', 'text', 'id:1', 'r1')
  await sync.run()
  dropbox.downloads = []
  dropbox.move('/Wiki/old.md', '/Wiki/new.md', 'id:1', 'r1')
  await sync.run()
  expect(await paths()).toEqual(['/Wiki/new.md'])
  expect(await store.getBody('id:1')).toBe('text')
  expect(dropbox.downloads).toEqual([])
})

test('deleting a folder removes its notes but not similarly named siblings', async () => {
  dropbox.put('/Wiki/Work/a.md', 'a')
  dropbox.put('/Wiki/Workshop.md', 'w')
  await sync.run()
  dropbox.remove('/Wiki/Work')
  await sync.run()
  expect(await paths()).toEqual(['/Wiki/Workshop.md'])
  expect(await store.getBody('id:/Wiki/Work/a.md')).toBeUndefined()
})

test('resumes missing downloads after an interruption', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  dropbox.failDownloads = new TypeError('Failed to fetch')
  await sync.run()
  expect(sync.status().state).toBe('offline')
  dropbox.failDownloads = undefined
  await sync.run()
  expect(await store.getBody('id:/Wiki/a.md')).toBe('a')
})

test('re-lists everything when the cursor expired', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  dropbox.put('/Wiki/gone.md', 'g')
  await sync.run()
  dropbox.log = dropbox.log.slice(0, 1)
  dropbox.expireCursor = true
  await sync.run()
  expect(await paths()).toEqual(['/Wiki/a.md'])
})

test('a revoked session is reported and keeps the notes', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  await sync.run()
  dropbox.continueChanges = async () => {
    throw new SignInRequiredError()
  }
  await sync.run()
  expect(sync.status().state).toBe('signed-out')
  expect(await paths()).toEqual(['/Wiki/a.md'])
})

test('simultaneous runs share one sync', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  await Promise.all([sync.run(), sync.run()])
  expect(dropbox.downloads).toHaveLength(1)
})

test('reset during a sync leaves nothing behind', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  const running = sync.run()
  await sync.reset()
  await running
  expect(await store.allFiles()).toEqual([])
  expect(await store.getBody('id:/Wiki/a.md')).toBeUndefined()
  expect(await store.getMeta('cursor')).toBeUndefined()
})

test('asks once for permanent storage, after the first successful sync', async () => {
  let requests = 0
  sync = createSync({ store, api: dropbox, keepStorage: () => void requests++ })
  await sync.run()
  await sync.run()
  expect(requests).toBe(1)
})

test('an unusual note does not stop the others from syncing', async () => {
  dropbox.put('/Wiki/bad.md', '[x](tag:100%) [y](wiki:50%)')
  dropbox.put('/Wiki/deep.md', '>'.repeat(20_000))
  dropbox.put('/Wiki/good.md', 'fine')
  await sync.run()
  expect(sync.status().state).toBe('idle')
  expect(await store.getBody('id:/Wiki/deep.md')).toHaveLength(20_000)
  expect(await store.getBody('id:/Wiki/good.md')).toBe('fine')
})

test('a sync requested while the connection was failing starts again', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  const download = dropbox.download
  dropbox.download = async () => {
    dropbox.download = download
    void sync.run() // The phone was unlocked while this request was failing.
    throw new TypeError('Failed to fetch')
  }
  await sync.run()
  expect(await store.getBody('id:/Wiki/a.md')).toBe('a')
})

test('reset does not wait for a stuck download', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  let stuck = () => {}
  const reached = new Promise<void>((resolve) => (stuck = resolve))
  dropbox.download = () => {
    stuck()
    return new Promise(() => {})
  }
  void sync.run()
  await reached
  await sync.reset()
  expect(await store.allFiles()).toEqual([])
})

test('changes saved before an interruption still reach the reader', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  let changes = 0
  sync = createSync({ store, api: dropbox, onChange: () => void changes++ })
  await sync.run()
  dropbox.remove('/Wiki/a.md')
  changes = 0
  let calls = 0
  dropbox.continueChanges = async (cursor) => {
    if (calls++) throw new TypeError('Failed to fetch')
    return { ...dropbox.page(Number(cursor)), hasMore: true }
  }
  await sync.run()
  expect(changes).toBeGreaterThan(0)
  expect(await store.getBody('id:/Wiki/a.md')).toBeUndefined()
})

test('a listing of a folder that is no longer chosen is not saved', async () => {
  dropbox.put('/Wiki/a.md', 'a')
  dropbox.listChanges = async () => {
    await store.setMeta('wikiFolder', { path: '/Other', name: 'Other' }) // Changed in another tab.
    return dropbox.page(0)
  }
  await sync.run()
  expect(await store.getMeta('cursor')).toBeUndefined()
  expect(await store.allFiles()).toEqual([])
})
