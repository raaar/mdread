import { createMemoryHistory } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Entry } from '../dropbox/api'
import { openStore, type Store } from '../store/store'
import { createAuth } from '../dropbox/auth'
import { parseNote } from '../wiki/markdown'
import { createSearch } from '../wiki/search'
import { App } from './app'
import { editLink } from './edit-link'
import { createServices } from './services'

const folder = (path: string): Entry => ({ kind: 'folder', id: path, name: path.split('/').at(-1)!, path })
const file = (path: string): Entry => ({ ...folder(path), kind: 'file' })
const tree: Record<string, Entry[]> = {
  '': [folder('/Notes'), folder('/Photos')],
  '/Notes': [folder('/Notes/Wiki'), file('/Notes/todo.md')],
  '/Notes/Wiki': [file('/Notes/Wiki/Home.md')],
}

let store: Store
let download: (id: string) => Promise<Blob | undefined>

beforeEach(async () => {
  vi.stubGlobal('scrollTo', () => {})
  // jsdom has no layout, dialogs or object URLs.
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(800)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(390)
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  Element.prototype.scrollIntoView = () => {}
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => {}
  store = await openStore(`ui-${crypto.randomUUID()}`)
  download = async () => {
    throw new TypeError('Failed to fetch')
  }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const session = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 1e7 }

function open(path = '/') {
  const fetch = (async () =>
    new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 14400 }))) as typeof globalThis.fetch
  const auth = createAuth({ appKey: 'key', store, fetch })
  const listChanges = async (p: string) => {
    await auth.accessToken()
    return {
      changes: (tree[p] ?? []).filter((e) => e.kind === 'file').map((e) => ({ ...record(e.path), id: e.id })),
      cursor: 'c',
      hasMore: false,
    }
  }
  const continueChanges = async () => {
    await auth.accessToken()
    return { changes: [], cursor: 'c', hasMore: false }
  }
  const api = { listFolder: async (p: string) => tree[p] ?? [], listChanges, continueChanges, download: (id: string) => download(id) }
  const services = createServices({ store, auth, api, search: createSearch(store) })
  render(<App services={services} history={createMemoryHistory({ initialEntries: [path] })} />)
  return services
}

const record = (path: string) => ({ kind: 'file' as const, id: path.split('/').at(-1)!, rev: '1', path, pathLower: path.toLowerCase(), size: 1, modified: '' })

/** A wiki that was synced earlier. */
async function synced(files: Record<string, string>) {
  await store.setMeta('session', session)
  await store.setMeta('appKey', 'key')
  await store.setMeta('wikiFolder', { path: '/Wiki', name: 'Wiki' })
  await store.applyChanges(Object.keys(files).map((name) => record(`/Wiki/${name}`)), 'c')
  for (const [name, text] of Object.entries(files)) {
    const { id, rev } = record(`/Wiki/${name}`)
    if (name.endsWith('.md')) await store.saveNote({ id, rev, ...parseNote(text) }, text)
  }
}

test('asks a new user to sign in', async () => {
  open()
  expect(await screen.findByRole('button', { name: 'Sign in with Dropbox' })).toBeTruthy()
})

test('signs in with a pasted code and moves on to choosing a folder', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Use a code instead' }))
  const link = await screen.findByRole('link', { name: 'Get a code from Dropbox' })
  expect(link.getAttribute('href')).toContain('https://www.dropbox.com/oauth2/authorize')
  fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }))
  expect(await screen.findByText('Choose your wiki folder')).toBeTruthy()
})

test('browses into a nested folder, chooses it and shows its contents', async () => {
  await store.setMeta('session', session)
  await store.setMeta('appKey', 'key')
  download = async () => new Blob(['# Hi'])
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Notes' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Wiki' }))
  await screen.findByText('Home.md')
  fireEvent.click(screen.getByRole('button', { name: 'Use “Wiki”' }))
  expect(await screen.findByRole('link', { name: /Home/ })).toBeTruthy()
  expect(await store.getMeta('wikiFolder')).toEqual({ path: '/Notes/Wiki', name: 'Wiki' })
})

test('the top folder can be chosen, as an app folder may hold the notes directly', async () => {
  await store.setMeta('session', session)
  await store.setMeta('appKey', 'key')
  open()
  await screen.findByRole('button', { name: 'Notes' })
  fireEvent.click(screen.getByRole('button', { name: 'Use everything here' }))
  await waitFor(async () => expect(await store.getMeta('wikiFolder')).toEqual({ path: '', name: 'Notes' }))
})

test('after a switch to another Dropbox app, notes stay readable until signing in again', async () => {
  await synced({ 'A.md': 'x' })
  await store.setMeta('appKey', 'old-key')
  open()
  expect(await screen.findByRole('link', { name: 'A' })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: /Sign in again/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Use a code instead' }))
  fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }))
  expect(await screen.findByText('Choose your wiki folder')).toBeTruthy()
  expect(await store.allNotes()).toEqual([])
})

test('completes a Dropbox redirect', async () => {
  await store.setMeta('pendingSignIn', { verifier: 'v', state: 's', redirectUri: 'http://localhost:5173/auth/callback' })
  open('/auth/callback?code=123&state=s')
  expect(await screen.findByText('Choose your wiki folder')).toBeTruthy()
})

test('explains a failed redirect and offers a way back', async () => {
  open('/auth/callback?code=123&state=unknown')
  expect(await screen.findByText(/start again/i)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Back to sign-in' }))
  expect(await screen.findByRole('button', { name: 'Sign in with Dropbox' })).toBeTruthy()
})

test('signing out returns to the sign-in page and removes the wiki from the device', async () => {
  await synced({ 'a.md': 'secret' })
  open('/settings')
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
  expect(await screen.findByRole('button', { name: 'Sign in with Dropbox' })).toBeTruthy()
  expect(await store.getMeta('wikiFolder')).toBeUndefined()
  expect(await store.getBody('a.md')).toBeUndefined()
})

test('opens a note from its folder, follows a wikilink and shows the backlink', async () => {
  await synced({ 'Sub/One.md': 'Go to [[Two|the second]] or [[Nowhere]]', 'Two.md': '---\nicon: 🌙\n---\nHello #topic' })
  open()
  fireEvent.click(await screen.findByRole('link', { name: /Sub/ }))
  expect(await screen.findByRole('heading', { name: 'Sub' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: /Two/ })).toBeNull()
  fireEvent.click(await screen.findByRole('link', { name: /One/ }))
  expect((await screen.findByText('Nowhere')).tagName).toBe('SPAN')
  fireEvent.click(await screen.findByRole('link', { name: 'the second' }))
  expect(await screen.findByRole('heading', { name: 'Two' })).toBeTruthy()
  expect(screen.getByText('🌙')).toBeTruthy()
  const backlinks = await screen.findByRole('region', { name: 'Backlinks' })
  expect(await within(backlinks).findByRole('link', { name: /One/ })).toBeTruthy()
})

test('the back arrow of a note returns to the previous page', async () => {
  await synced({ 'One.md': 'Go to [[Two]]', 'Two.md': 'Hello' })
  open()
  fireEvent.click(await screen.findByRole('link', { name: /One/ }))
  await screen.findByRole('heading', { name: 'One' })
  fireEvent.click(await screen.findByRole('link', { name: 'Two' }))
  await screen.findByRole('heading', { name: 'Two' })
  expect(screen.queryByRole('button', { name: 'Folders' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(await screen.findByRole('heading', { name: 'One' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(await screen.findByRole('heading', { name: 'Wiki' })).toBeTruthy()
})

test('a nested folder opens as a page that lists its notes with their emoji', async () => {
  await synced({ 'Food/Soups/Leek.md': '# 🥣 Leek\nHello' })
  open()
  fireEvent.click(await screen.findByRole('link', { name: 'Food' }))
  fireEvent.click(await screen.findByRole('link', { name: 'Soups' }))
  expect((await screen.findByRole('link', { name: 'Leek' })).textContent).toBe('🥣Leek')
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(await screen.findByRole('heading', { name: 'Food' })).toBeTruthy()
})

test('the index starts with the five notes opened last', async () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F']
  await synced(Object.fromEntries(names.map((name) => [`Sub/${name}.md`, 'x'])))
  for (const name of ['gone', ...names, 'B']) await store.addRecentNote(`${name}.md`)
  open()
  await screen.findByRole('heading', { name: 'Recent' })
  expect(screen.getAllByRole('link', { name: /^[A-F]$/ }).map((link) => link.textContent)).toEqual(['📄B', '📄F', '📄E', '📄D', '📄C'])
  expect(screen.getByRole('heading', { name: 'All notes' })).toBeTruthy()
})

test('opening a note adds it to the recent notes, and removing the wiki clears them', async () => {
  await synced({ 'Sub/One.md': 'Hello' })
  open()
  fireEvent.click(await screen.findByRole('link', { name: 'Sub' }))
  expect(screen.queryByRole('heading', { name: 'Recent' })).toBeNull()
  fireEvent.click(await screen.findByRole('link', { name: 'One' }))
  await screen.findByText('Hello')
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await screen.findByRole('heading', { name: 'Sub' })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(await screen.findByRole('heading', { name: 'Recent' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'One' })).toBeTruthy()
  await store.clearWiki()
  expect(await store.getMeta('recentNotes')).toBeUndefined()
})

test('the back arrow of a note opened directly goes to the index', async () => {
  await synced({ 'One.md': 'Hello' })
  open('/n/One.md')
  fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
  expect(await screen.findByRole('heading', { name: 'Wiki' })).toBeTruthy()
})

test('a tag opens the list of its notes', async () => {
  await synced({ 'A.md': 'x #work/alpha', 'B.md': '#work' })
  open('/n/A.md')
  fireEvent.click((await screen.findAllByRole('link', { name: '#work/alpha' }))[0]!)
  expect(await screen.findByRole('link', { name: /A$/ })).toBeTruthy()
  expect(screen.queryByRole('link', { name: /B$/ })).toBeNull()
})

test('an embedded note is shown one level deep', async () => {
  await synced({ 'A.md': '![[B]]', 'B.md': 'inner ![[C]]', 'C.md': 'deepest' })
  open('/n/A.md')
  expect(await screen.findByText(/inner/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'C' })).toBeTruthy()
  expect(screen.queryByText('deepest')).toBeNull()
})

test('an image is fetched when shown, kept, and explained when unavailable offline', async () => {
  await synced({ 'A.md': '![[cat.png]]', 'cat.png': '' })
  open('/n/A.md')
  const retry = await screen.findByRole('button', { name: /cat\.png.*not available offline/i })
  download = async () => new Blob(['png'])
  fireEvent.click(retry)
  expect((await screen.findByRole('img')).getAttribute('src')).toBe('blob:test')
  expect((await store.getBlob('cat.png'))?.rev).toBe('1')
})

test('search finds note text and opens the note at the match', async () => {
  await synced({ 'A.md': 'the hidden treasure', 'B.md': 'nothing' })
  open('/search')
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'treasure' } })
  fireEvent.click(await screen.findByRole('link', { name: /A.*hidden treasure/ }))
  expect(await screen.findByDisplayValue('treasure')).toBeTruthy()
  expect(await screen.findByText('1 of 1')).toBeTruthy()
})

test('search starting with # lists tags only', async () => {
  await synced({ 'work.md': '#work' })
  open('/search')
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '#wo' } })
  expect(await screen.findByRole('link', { name: /#work/ })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'work' })).toBeNull()
})

test('notes stay readable after access is revoked, with a way to sign in again', async () => {
  await synced({ 'A.md': 'still here' })
  await store.deleteMeta('session')
  open('/n/A.md')
  expect(await screen.findByText('still here')).toBeTruthy()
  expect(await screen.findByRole('link', { name: /sign in again/i })).toBeTruthy()
})

test('a failed first sync does not claim the folder is empty', async () => {
  await store.setMeta('wikiFolder', { path: '/Wiki', name: 'Wiki' })
  open()
  expect(await screen.findByText('Nothing has been synced yet.')).toBeTruthy()
  expect(screen.queryByText(/no markdown notes/)).toBeNull()
})

test('a note with many backlinks shows them in steps', async () => {
  const sources = Array.from({ length: 25 }, (_, i) => [`s${i}.md`, '[[Hub]]'] as const)
  await synced({ 'Hub.md': '', ...Object.fromEntries(sources) })
  open('/n/Hub.md')
  const backlinks = await screen.findByRole('region', { name: 'Backlinks' })
  expect(within(backlinks).getAllByRole('link')).toHaveLength(20)
  fireEvent.click(within(backlinks).getByRole('button', { name: 'Show more (5)' }))
  expect(within(backlinks).getAllByRole('link')).toHaveLength(25)
})

/** Records in which order the page scrolls to the top and to elements. */
function recordScrolling() {
  const log: string[] = []
  vi.stubGlobal('scrollTo', () => void log.push('top'))
  Element.prototype.scrollIntoView = function () {
    log.push(this.textContent!)
  }
  return log
}

test('a heading link ends at the heading, also when tapped again', async () => {
  await synced({ 'A.md': '[[B#Two Three]]', 'B.md': '# One\n\n[again](#two-three)\n\n# Two: Three' })
  open('/n/A.md')
  const log = recordScrolling()
  fireEvent.click(await screen.findByRole('link', { name: 'B > Two Three' }))
  const again = await screen.findByRole('link', { name: 'again' })
  await waitFor(() => expect(log.at(-1)).toBe('Two: Three'))
  for (let i = 0; i < 2; i++) {
    log.length = 0
    fireEvent.click(again)
    await waitFor(() => expect(log.at(-1)).toBe('Two: Three'))
  }
})

test('a refresh of the library keeps images in place', async () => {
  await synced({ 'A.md': '![[cat.png]]', 'cat.png': '' })
  await store.putBlob('cat.png', '1', new Blob(['png']))
  const { queryClient } = open('/n/A.md')
  const image = await screen.findByRole('img')
  await store.applyChanges([record('/Wiki/New.md')], 'c')
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['library'] })
    await new Promise((resolve) => setTimeout(resolve, 50)) // Let the pages render the new library.
  })
  expect(screen.getByRole('img')).toBe(image)
})

test('links to other apps that cannot be opened are plain text', async () => {
  await synced({ 'A.md': '[app](obsidian://x) [call](tel:123)' })
  open('/n/A.md')
  expect((await screen.findByRole('link', { name: 'call' })).getAttribute('href')).toBe('tel:123')
  expect(screen.queryByRole('link', { name: 'app' })).toBeNull()
})

test('an attachment opened as a file is never given a type that can run scripts', async () => {
  await synced({ 'A.md': '[[evil.svg]]', 'evil.svg': '' })
  await store.putBlob('evil.svg', '1', new Blob(['<svg/>']))
  const types: string[] = []
  URL.createObjectURL = (blob) => {
    types.push((blob as Blob).type)
    return 'blob:test'
  }
  open('/n/A.md')
  fireEvent.click(await screen.findByRole('button', { name: /evil.svg/ }))
  await screen.findByRole('link', { name: /evil.svg/ })
  expect(types).toEqual(['application/octet-stream'])
})

test('find in note does not scroll back when the note changes', async () => {
  await synced({ 'A.md': 'word' })
  const log = recordScrolling()
  open('/n/A.md?q=word')
  await screen.findByText('1 of 1')
  await waitFor(() => expect(log).toContain('word'))
  log.length = 0
  const article = screen.getByRole('article')
  await act(async () => void article.append(Object.assign(document.createElement('p'), { textContent: 'word two' })))
  await screen.findByText('1 of 2')
  expect(log).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
  await waitFor(() => expect(log).toEqual(['word two']))
})

test('a note links to a Claude session that is ready to edit it', async () => {
  await synced({ 'Sub/Q&A #1 é.md': 'Hello' })
  open('/n/' + encodeURIComponent('Q&A #1 é.md'))
  const link = await screen.findByRole('link', { name: 'Edit with Claude' })
  const url = new URL(link.getAttribute('href')!)
  expect(url.origin + url.pathname).toBe('https://claude.ai/code/new')
  expect(url.searchParams.get('q')).toContain('"/Apps/mdread/Wiki/Sub/Q&A #1 é.md"')
  expect(url.search).not.toContain('+')
})

test('the edit link does not repeat the app folder when the path already has it', () => {
  expect(decodeURIComponent(editLink('/Apps/mdread/wiki/A.md'))).toContain('"/Apps/mdread/wiki/A.md"')
})
