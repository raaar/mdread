import { CursorExpiredError, type Api, type Change, type ChangePage } from '../dropbox/api'
import { SignInRequiredError } from '../dropbox/auth'
import { isNote, type NoteInfo, type Store } from '../store/store'
import { parseNote } from '../wiki/markdown'

const PARALLEL_DOWNLOADS = 5
/** How often the reader refreshes while a long sync is filling the store. */
const REFRESH_EVERY_MS = 2000

/** Settles as soon as the sync is stopped, even when the connection hangs. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/** A note that cannot be parsed is still stored, just without links and tags. */
function parseSafely(body: string): NoteInfo {
  try {
    return parseNote(body)
  } catch (error) {
    console.warn('Could not parse a note', error)
    return { aliases: [], tags: [], links: [] }
  }
}

export type SyncStatus = {
  state: 'idle' | 'syncing' | 'offline' | 'signed-out' | 'failed'
  /** Present while notes are downloading. */
  progress?: { done: number; total: number }
  lastSync?: number
  message?: string
}

type Options = {
  store: Store
  api: Pick<Api, 'listChanges' | 'continueChanges' | 'download'>
  /** Called when stored notes changed and the reader should re-read them. */
  onChange?: () => void
  /** Asks the browser not to evict the notes. */
  keepStorage?: () => void
  now?: () => number
}

export function createSync({ store, api, onChange = () => {}, keepStorage = () => {}, now = Date.now }: Options) {
  let status: SyncStatus = { state: 'idle' }
  let current: { done: Promise<void>; abort: AbortController; requestedAgain: boolean } | undefined
  const listeners = new Set<() => void>()

  function setStatus(next: SyncStatus) {
    status = { lastSync: status.lastSync, ...next }
    listeners.forEach((listener) => listener())
  }

  /** Calls `onApplied` for every stored change, also when a later page fails. */
  async function pullListing(signal: AbortSignal, onApplied: () => void) {
    const folder = await store.getMeta('wikiFolder')
    if (!folder) return
    const apply = async (changes: Change[], cursor: string, replaceAll = false) => {
      signal.throwIfAborted()
      const applied = await store.applyChanges(changes.filter(visible), cursor, { replaceAll, folder })
      if (!applied) throw new Error('The wiki folder was changed.')
    }
    const root = `${folder.path.toLowerCase()}/`
    const visible = (change: Change) =>
      change.pathLower.startsWith(root) && !change.pathLower.slice(root.length).split('/').some((part) => part.startsWith('.'))

    const cursor = await store.getMeta('cursor')
    if (cursor !== undefined) {
      try {
        let page: ChangePage = { changes: [], cursor, hasMore: true }
        while (page.hasMore) {
          page = await untilStopped(api.continueChanges(page.cursor), signal)
          await apply(page.changes, page.cursor)
          if (page.changes.some(visible)) onApplied()
        }
        return
      } catch (error) {
        if (!(error instanceof CursorExpiredError)) throw error
      }
    }

    // Collect every page first: a partial listing must not replace a complete one.
    let page = await untilStopped(api.listChanges(folder.path), signal)
    const changes = [...page.changes]
    while (page.hasMore) {
      page = await untilStopped(api.continueChanges(page.cursor), signal)
      changes.push(...page.changes)
    }
    await apply(changes, page.cursor, true)
    onApplied()
  }

  async function downloadNotes(signal: AbortSignal) {
    const revs = new Map((await store.allNotes()).map((note) => [note.id, note.rev]))
    const queue = (await store.allFiles()).filter((file) => isNote(file.path) && revs.get(file.id) !== file.rev)
    if (queue.length === 0) return
    const total = queue.length
    let done = 0
    let lastRefresh = now()
    let failed = false
    setStatus({ state: 'syncing', progress: { done, total } })

    const worker = async () => {
      for (let file = queue.shift(); file && !failed; file = queue.shift()) {
        try {
          const blob = await untilStopped(api.download(file.id), signal)
          if (blob) {
            const body = await blob.text()
            await store.saveNote({ id: file.id, rev: file.rev, ...parseSafely(body) }, body)
          }
        } catch (error) {
          failed = true
          throw error
        }
        setStatus({ state: 'syncing', progress: { done: ++done, total } })
        if (now() - lastRefresh > REFRESH_EVERY_MS) {
          lastRefresh = now()
          onChange()
        }
      }
    }
    // Let every download settle, so nothing is written after the sync has ended.
    const results = await Promise.allSettled(Array.from({ length: PARALLEL_DOWNLOADS }, worker))
    onChange()
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  async function syncOnce(signal: AbortSignal) {
    try {
      setStatus({ state: 'syncing' })
      let changed = false
      try {
        await pullListing(signal, () => (changed = true))
      } finally {
        if (changed) {
          await store.removeOrphans()
          onChange()
        }
      }
      await downloadNotes(signal)
      signal.throwIfAborted()
      if ((await store.getMeta('lastSync')) === undefined) keepStorage()
      const lastSync = now()
      await store.setMeta('lastSync', lastSync)
      setStatus({ state: 'idle', lastSync })
    } catch (error) {
      if (signal.aborted) setStatus({ state: 'idle' })
      else if (error instanceof SignInRequiredError) setStatus({ state: 'signed-out' })
      // fetch reports every connection problem as a TypeError.
      else if (error instanceof TypeError) setStatus({ state: 'offline' })
      else setStatus({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },

    run(): Promise<void> {
      if (current) {
        current.requestedAgain = true
        return current.done
      }
      const abort = new AbortController()
      const run = { abort, requestedAgain: false, done: Promise.resolve() }
      run.done = (async () => {
        await syncOnce(abort.signal)
        // For example, the phone was unlocked while requests from before were still failing.
        if (run.requestedAgain && status.state === 'offline') await syncOnce(abort.signal)
      })().finally(() => (current = undefined))
      current = run
      return run.done
    },

    /** Stops syncing and removes the local copy of the wiki. */
    async reset() {
      current?.abort.abort()
      await current?.done
      await store.clearWiki()
      status = { state: 'idle' }
      setStatus(status)
      onChange()
    },

    async restoreLastSync() {
      const lastSync = await store.getMeta('lastSync')
      if (lastSync !== undefined && status.lastSync === undefined) setStatus({ ...status, lastSync })
    },
  }
}

export type Sync = ReturnType<typeof createSync>
