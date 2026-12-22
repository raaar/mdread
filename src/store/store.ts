import { openDB, type DBSchema } from 'idb'

export type Session = {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds. */
  expiresAt: number
}

export type PendingSignIn = { verifier: string; state: string; redirectUri?: string }

export type WikiFolder = { path: string; name: string }

/** One file in the wiki folder, as last listed by Dropbox. */
export type FileRecord = {
  id: string
  rev: string
  path: string
  pathLower: string
  size: number
  modified: string
}

/** What a note's text says about itself. Links are raw targets: where they lead depends on the other notes. */
export type NoteInfo = {
  title?: string
  icon?: string
  cover?: string
  aliases: string[]
  tags: string[]
  links: string[]
}

export type NoteRecord = NoteInfo & { id: string; rev: string }

type Meta = {
  session: Session
  pendingSignIn: PendingSignIn
  /** The Dropbox app the session belongs to. */
  appKey: string
  wikiFolder: WikiFolder
  cursor: string
  lastSync: number
  /** Ids of the notes opened last, newest first. */
  recentNotes: string[]
}

interface Schema extends DBSchema {
  meta: { key: string; value: unknown }
  files: { key: string; value: FileRecord; indexes: { pathLower: string } }
  notes: { key: string; value: NoteRecord }
  bodies: { key: string; value: string }
  blobs: { key: string; value: { rev: string; blob: Blob } }
}

export type FileChange = ({ kind: 'file' } & FileRecord) | { kind: 'deleted'; pathLower: string }

/** More than are shown, because some may since have been deleted. */
const RECENT_NOTES_KEPT = 20

const CONTENT_STORES = ['notes', 'bodies', 'blobs'] as const

export const isNote = (path: string) => /\.md$/i.test(path)

export async function openStore(name = 'mdread') {
  const db = await openDB<Schema>(name, 4, {
    async upgrade(db, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) db.createObjectStore('meta')
      if (oldVersion < 2) {
        db.createObjectStore('files', { keyPath: 'id' }).createIndex('pathLower', 'pathLower')
        db.createObjectStore('notes', { keyPath: 'id' })
        db.createObjectStore('bodies')
        db.createObjectStore('blobs')
      }
      if (oldVersion >= 2) {
        // Icons are now read from headings, also below an introduction: the next sync downloads and parses every note again.
        const notes = tx.objectStore('notes')
        for (const note of await notes.getAll()) await notes.put({ ...note, rev: '' })
      }
    },
    // Let a newer version of the app in another tab upgrade the database.
    blocking: (_current, _blocked, event) => (event.target as IDBDatabase).close(),
  })

  return {
    getMeta: async <K extends keyof Meta>(key: K) => (await db.get('meta', key)) as Meta[K] | undefined,
    setMeta: async <K extends keyof Meta>(key: K, value: Meta[K]) => {
      await db.put('meta', value, key)
    },
    deleteMeta: (key: keyof Meta) => db.delete('meta', key),

    /** Replaces or removes the session, unless it was changed or removed meanwhile. */
    async replaceSession(expected: Session, next: Session | undefined): Promise<boolean> {
      const tx = db.transaction('meta', 'readwrite')
      const stored = (await tx.store.get('session')) as Session | undefined
      const matches = stored?.refreshToken === expected.refreshToken
      if (matches) await (next ? tx.store.put(next, 'session') : tx.store.delete('session'))
      await tx.done
      return matches
    },

    /** Remembers that a note was opened. Returns the new list of recent notes. */
    async addRecentNote(id: string): Promise<string[]> {
      const tx = db.transaction('meta', 'readwrite')
      const stored = ((await tx.store.get('recentNotes')) ?? []) as string[]
      const recent = [id, ...stored.filter((other) => other !== id)].slice(0, RECENT_NOTES_KEPT)
      await tx.store.put(recent, 'recentNotes')
      await tx.done
      return recent
    },

    allFiles: () => db.getAll('files'),
    allNotes: () => db.getAll('notes'),
    getBody: (id: string) => db.get('bodies', id),
    getBlob: (id: string) => db.get('blobs', id),
    putBlob: async (id: string, rev: string, blob: Blob) => {
      await db.put('blobs', { rev, blob }, id)
    },

    /**
     * Applies changes in order together with the cursor, so neither is ever saved without the other.
     * With `folder`, does nothing and returns false when another wiki folder was chosen meanwhile.
     */
    async applyChanges(
      changes: FileChange[],
      cursor: string | undefined,
      { replaceAll = false, folder }: { replaceAll?: boolean; folder?: WikiFolder } = {},
    ): Promise<boolean> {
      const tx = db.transaction(['files', 'meta'], 'readwrite')
      if (folder) {
        const chosen = (await tx.objectStore('meta').get('wikiFolder')) as WikiFolder | undefined
        if (chosen?.path !== folder.path) return false
      }
      const files = tx.objectStore('files')
      const byPath = files.index('pathLower')
      if (replaceAll) await files.clear()
      for (const change of changes) {
        for (const key of await byPath.getAllKeys(change.pathLower)) await files.delete(key)
        if (change.kind === 'file') {
          const { kind: _, ...record } = change
          await files.put(record)
        } else {
          // Dropbox reports a deleted folder as one entry; "0" is the character after "/".
          const inside = IDBKeyRange.bound(`${change.pathLower}/`, `${change.pathLower}0`, false, true)
          for (const key of await byPath.getAllKeys(inside)) await files.delete(key)
        }
      }
      if (cursor !== undefined) await tx.objectStore('meta').put(cursor, 'cursor')
      await tx.done
      return true
    },

    /** Drops content of files that are gone. Separate from applying changes, so renames keep their content. */
    async removeOrphans() {
      const tx = db.transaction(['files', ...CONTENT_STORES], 'readwrite')
      const known = new Set(await tx.objectStore('files').getAllKeys())
      for (const name of CONTENT_STORES) {
        for (const id of await tx.objectStore(name).getAllKeys()) {
          if (!known.has(id)) await tx.objectStore(name).delete(id)
        }
      }
      await tx.done
    },

    async saveNote(note: NoteRecord, body: string) {
      const tx = db.transaction(['notes', 'bodies'], 'readwrite')
      await Promise.all([tx.objectStore('notes').put(note), tx.objectStore('bodies').put(body, note.id), tx.done])
    },

    async clearWiki() {
      const tx = db.transaction(['files', 'meta', ...CONTENT_STORES], 'readwrite')
      await Promise.all([
        tx.objectStore('files').clear(),
        ...CONTENT_STORES.map((name) => tx.objectStore(name).clear()),
        tx.objectStore('meta').delete('cursor'),
        tx.objectStore('meta').delete('lastSync'),
        tx.objectStore('meta').delete('recentNotes'),
        tx.done,
      ])
    },
  }
}

export type Store = Awaited<ReturnType<typeof openStore>>
