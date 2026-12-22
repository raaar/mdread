import { describe, expect, test } from 'vitest'
import { createApi, CursorExpiredError } from './api'

type Reply = { status?: number; json: unknown }

function setup(...replies: Reply[]) {
  const calls: Array<{ url: string; json: unknown; token: string | null }> = []
  const refreshes: boolean[] = []
  const api = createApi({
    accessToken: async (options) => {
      refreshes.push(options?.forceRefresh ?? false)
      return options?.forceRefresh ? 'fresh' : 'stale'
    },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, json: JSON.parse(String(init.body)), token: new Headers(init.headers).get('authorization') })
      const reply = replies.shift()!
      return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 })
    }) as typeof fetch,
  })
  return { api, calls, refreshes }
}

const folder = (name: string, path = `/${name}`) => ({ '.tag': 'folder', id: `id:${name}`, name, path_lower: path.toLowerCase(), path_display: path })
const file = (name: string) => ({ '.tag': 'file', id: `id:${name}`, name, path_lower: `/${name.toLowerCase()}`, path_display: `/${name}` })
const page = (entries: unknown[], more?: string): Reply => ({ json: { entries, cursor: more ?? 'end', has_more: !!more } })

describe('listing a folder', () => {
  test('follows every page', async () => {
    const { api, calls } = setup(page([folder('A')], 'c1'), page([file('b.md')]))
    const entries = await api.listFolder('/Wiki')
    expect(entries.map((e) => e.name)).toEqual(['A', 'b.md'])
    expect(calls[0]).toMatchObject({ url: 'https://api.dropboxapi.com/2/files/list_folder', json: { path: '/Wiki' } })
    expect(calls[1]).toMatchObject({ url: 'https://api.dropboxapi.com/2/files/list_folder/continue', json: { cursor: 'c1' } })
  })

  test('puts folders first, sorts naturally and hides dot-folders', async () => {
    const { api } = setup(page([file('note 10.md'), file('note 2.md'), folder('.obsidian'), folder('zoo'), folder('Apple')]))
    const entries = await api.listFolder('')
    expect(entries.map((e) => e.name)).toEqual(['Apple', 'zoo', 'note 2.md', 'note 10.md'])
    expect(entries[0]).toEqual({ kind: 'folder', id: 'id:Apple', name: 'Apple', path: '/Apple' })
  })

  test('refreshes the token once when Dropbox rejects it', async () => {
    const { api, calls } = setup({ status: 401, json: { error_summary: 'expired_access_token/' } }, page([]))
    await api.listFolder('')
    expect(calls.map((c) => c.token)).toEqual(['Bearer stale', 'Bearer fresh'])
  })

  test('explains that the folder no longer exists', async () => {
    const { api } = setup({ status: 409, json: { error_summary: 'path/not_found/..' } })
    await expect(api.listFolder('/Gone')).rejects.toThrow(/no longer exists/i)
  })
})

describe('reading changes', () => {
  test('lists recursively and reports files and deletions', async () => {
    const { api, calls } = setup(
      page([
        folder('Sub'),
        { ...file('A.md'), rev: 'r1', size: 3, server_modified: '2026-01-01T00:00:00Z' },
        { '.tag': 'deleted', name: 'B.md', path_lower: '/b.md', path_display: '/B.md' },
      ]),
    )
    expect(await api.listChanges('/Wiki')).toEqual({
      changes: [
        { kind: 'file', id: 'id:A.md', rev: 'r1', path: '/A.md', pathLower: '/a.md', size: 3, modified: '2026-01-01T00:00:00Z' },
        { kind: 'deleted', pathLower: '/b.md' },
      ],
      cursor: 'end',
      hasMore: false,
    })
    expect(calls[0]!.json).toMatchObject({ path: '/Wiki', recursive: true })
  })

  test('recognises an expired cursor', async () => {
    const { api } = setup({ status: 409, json: { error_summary: 'reset/..' } })
    await expect(api.continueChanges('old')).rejects.toBeInstanceOf(CursorExpiredError)
  })
})

describe('downloading', () => {
  const download = (...replies: Response[]) => {
    const waits: number[] = []
    const requests: Array<[string, Headers]> = []
    const api = createApi({
      accessToken: async () => 't',
      fetch: (async (url: string, init: RequestInit) => {
        requests.push([url, new Headers(init.headers)])
        return replies.shift()!
      }) as typeof fetch,
      wait: async (ms) => void waits.push(ms),
    })
    return { api, waits, requests }
  }

  test('fetches a file by id', async () => {
    const { api, requests } = download(new Response('hello'))
    expect(await (await api.download('id:1'))!.text()).toBe('hello')
    expect(requests[0]![0]).toBe('https://content.dropboxapi.com/2/files/download')
    expect(requests[0]![1].get('dropbox-api-arg')).toBe('{"path":"id:1"}')
  })

  test('waits as told when rate limited, then retries', async () => {
    const { api, waits } = download(new Response('{}', { status: 429, headers: { 'Retry-After': '3' } }), new Response('ok'))
    expect(await (await api.download('id:1'))!.text()).toBe('ok')
    expect(waits).toEqual([3000])
  })

  test('gives up after repeated server errors', async () => {
    const { api } = download(...Array.from({ length: 6 }, () => new Response('{}', { status: 503 })))
    await expect(api.download('id:1')).rejects.toThrow(/503/)
  })

  test('returns nothing for a file deleted in the meantime', async () => {
    const { api } = download(new Response(JSON.stringify({ error_summary: 'path/not_found/' }), { status: 409 }))
    expect(await api.download('id:1')).toBeUndefined()
  })

  test('skips a file that Dropbox refuses to serve', async () => {
    const { api } = download(new Response(JSON.stringify({ error_summary: 'path/restricted_content/' }), { status: 409 }))
    expect(await api.download('id:1')).toBeUndefined()
  })

  test('retries a dropped connection', async () => {
    let attempts = 0
    const api = createApi({
      accessToken: async () => 't',
      wait: async () => {},
      fetch: (async () => {
        if (++attempts < 3) throw new TypeError('Failed to fetch')
        return new Response('ok')
      }) as typeof fetch,
    })
    expect(await (await api.download('id:1'))!.text()).toBe('ok')
  })
})
