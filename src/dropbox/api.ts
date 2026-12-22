import type { FileChange } from '../store/store'
import type { Auth } from './auth'

const API_URL = 'https://api.dropboxapi.com/2'
const CONTENT_URL = 'https://content.dropboxapi.com/2'
const MAX_ATTEMPTS = 6
/** Fewer than for server errors, so being offline is noticed quickly. */
const MAX_CONNECTION_ATTEMPTS = 3

export type Entry = { kind: 'folder' | 'file'; id: string; name: string; path: string }
export type Change = FileChange
export type ChangePage = { changes: Change[]; cursor: string; hasMore: boolean }

/** Dropbox no longer accepts the saved cursor; the folder has to be listed from scratch. */
export class CursorExpiredError extends Error {}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly summary: string,
  ) {
    super(
      summary.startsWith('path/not_found')
        ? 'This folder no longer exists in Dropbox.'
        : `Dropbox request failed (${status}${summary && `: ${summary}`}).`,
    )
  }
}

type RawEntry = {
  '.tag': 'folder' | 'file' | 'deleted'
  id: string
  name: string
  path_display: string
  path_lower: string
  rev: string
  size: number
  server_modified: string
}
type RawPage = { entries: RawEntry[]; cursor: string; has_more: boolean }

type Options = {
  accessToken: Auth['accessToken']
  fetch: typeof fetch
  wait?: (ms: number) => Promise<void>
}

export const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createApi({ accessToken, fetch, wait = sleep }: Options) {
  async function request(url: string, init: { headers: Record<string, string>; body?: string }): Promise<Response> {
    let forceRefresh = false
    for (let attempt = 1; ; attempt++) {
      const token = await accessToken({ forceRefresh })
      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          ...init,
          headers: { ...init.headers, Authorization: `Bearer ${token}` },
        })
      } catch (error) {
        if (attempt >= MAX_CONNECTION_ATTEMPTS || !navigator.onLine) throw error
        await wait(attempt * 1000)
        continue
      }
      if (response.ok) return response
      if (response.status === 401 && !forceRefresh) {
        forceRefresh = true
        continue
      }
      const temporary = response.status === 429 || response.status >= 500
      if (temporary && attempt < MAX_ATTEMPTS) {
        forceRefresh = false
        await wait(Number(response.headers.get('Retry-After')) * 1000 || 2 ** (attempt - 1) * 1000)
        continue
      }
      const body = await response.json().catch(() => ({}))
      throw new ApiError(response.status, body.error_summary ?? '')
    }
  }

  async function call<T>(endpoint: string, args: unknown): Promise<T> {
    const response = await request(`${API_URL}/${endpoint}`, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    })
    return response.json()
  }

  const toChangePage = (page: RawPage): ChangePage => ({
    changes: page.entries.flatMap((e): Change[] => {
      if (e['.tag'] === 'deleted') return [{ kind: 'deleted', pathLower: e.path_lower }]
      if (e['.tag'] === 'folder') return []
      return [
        {
          kind: 'file',
          id: e.id,
          rev: e.rev,
          path: e.path_display,
          pathLower: e.path_lower,
          size: e.size,
          modified: e.server_modified,
        },
      ]
    }),
    cursor: page.cursor,
    hasMore: page.has_more,
  })

  return {
    /** Direct children of a folder; the Dropbox root is the empty path. */
    async listFolder(path: string): Promise<Entry[]> {
      const raw: RawEntry[] = []
      let page = await call<RawPage>('files/list_folder', { path })
      raw.push(...page.entries)
      while (page.has_more) {
        page = await call<RawPage>('files/list_folder/continue', { cursor: page.cursor })
        raw.push(...page.entries)
      }
      return raw
        .flatMap((e): Entry[] =>
          e['.tag'] === 'deleted' || e.name.startsWith('.')
            ? []
            : [{ kind: e['.tag'], id: e.id, name: e.name, path: e.path_display }],
        )
        .sort((a, b) => (a.kind === b.kind ? byName.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1))
    },

    /** Everything below a folder, as the first page of its change history. */
    listChanges: async (path: string) =>
      toChangePage(await call<RawPage>('files/list_folder', { path, recursive: true, limit: 2000 })),

    async continueChanges(cursor: string) {
      try {
        return toChangePage(await call<RawPage>('files/list_folder/continue', { cursor }))
      } catch (error) {
        if (error instanceof ApiError && error.summary.startsWith('reset')) throw new CursorExpiredError()
        throw error
      }
    },

    /** The file's current content, or undefined when it is gone or Dropbox refuses to serve it. */
    async download(id: string): Promise<Blob | undefined> {
      try {
        const response = await request(`${CONTENT_URL}/files/download`, {
          headers: { 'Dropbox-API-Arg': JSON.stringify({ path: id }) },
        })
        return await response.blob()
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) return undefined
        throw error
      }
    },
  }
}

export type Api = ReturnType<typeof createApi>
