import { beforeEach, describe, expect, test } from 'vitest'
import { openStore, type Store } from '../store/store'
import { createAuth, SignInRequiredError } from './auth'

const REDIRECT = 'http://localhost:5173/auth/callback'

type Call = { url: string; body: URLSearchParams; headers: Headers }

/** Stands in for Dropbox's HTTP endpoints; replies are served in order. */
function fakeDropbox(...replies: Array<{ status?: number; json: unknown }>) {
  const calls: Call[] = []
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: new URLSearchParams(String(init?.body ?? '')),
      headers: new Headers(init?.headers),
    })
    const reply = replies.shift()
    if (!reply) throw new Error(`Unexpected request to ${url}`)
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 })
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const granted = {
  json: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 14400, account_id: 'dbid:1' },
}

let store: Store
let clock: number
const now = () => clock

beforeEach(async () => {
  store = await openStore(`test-${crypto.randomUUID()}`)
  clock = 1_000_000
})

async function sha256Base64Url(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Buffer.from(hash).toString('base64url')
}

async function signedIn(...replies: Array<{ status?: number; json: unknown }>) {
  const dropbox = fakeDropbox(granted, ...replies)
  const auth = createAuth({ appKey: 'key', store, fetch: dropbox.fetch, now })
  await auth.begin()
  await auth.completeWithCode('code')
  return { auth, dropbox }
}

describe('starting sign-in', () => {
  test('asks Dropbox for a read-only offline token using PKCE', async () => {
    const auth = createAuth({ appKey: 'key', store, fetch: fakeDropbox().fetch, now })
    const url = new URL(await auth.begin(REDIRECT))
    expect(url.origin + url.pathname).toBe('https://www.dropbox.com/oauth2/authorize')
    const q = url.searchParams
    expect(q.get('client_id')).toBe('key')
    expect(q.get('response_type')).toBe('code')
    expect(q.get('token_access_type')).toBe('offline')
    expect(q.get('scope')).toBe('files.metadata.read files.content.read')
    expect(q.get('redirect_uri')).toBe(REDIRECT)
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(q.get('state')).toBeTruthy()
  })

  test('omits the redirect address for the code-paste flow', async () => {
    const auth = createAuth({ appKey: 'key', store, fetch: fakeDropbox().fetch, now })
    expect(new URL(await auth.begin()).searchParams.has('redirect_uri')).toBe(false)
  })
})

describe('finishing sign-in', () => {
  test('exchanges the redirect code with the verifier matching the challenge', async () => {
    const dropbox = fakeDropbox(granted)
    const auth = createAuth({ appKey: 'key', store, fetch: dropbox.fetch, now })
    const q = new URL(await auth.begin(REDIRECT)).searchParams
    await auth.completeRedirect(new URLSearchParams({ code: 'abc', state: q.get('state')! }))

    const { url, body } = dropbox.calls[0]!
    expect(url).toBe('https://api.dropboxapi.com/oauth2/token')
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('abc')
    expect(body.get('redirect_uri')).toBe(REDIRECT)
    expect(await sha256Base64Url(body.get('code_verifier')!)).toBe(q.get('code_challenge'))
    expect(await auth.isSignedIn()).toBe(true)
  })

  test('rejects a redirect whose state does not match', async () => {
    const dropbox = fakeDropbox(granted)
    const auth = createAuth({ appKey: 'key', store, fetch: dropbox.fetch, now })
    await auth.begin(REDIRECT)
    await expect(auth.completeRedirect(new URLSearchParams({ code: 'abc', state: 'evil' }))).rejects.toThrow(/start again/i)
    expect(dropbox.calls).toHaveLength(0)
    expect(await auth.isSignedIn()).toBe(false)
  })

  test('reports when the user cancels on the Dropbox page', async () => {
    const auth = createAuth({ appKey: 'key', store, fetch: fakeDropbox().fetch, now })
    const state = new URL(await auth.begin(REDIRECT)).searchParams.get('state')!
    await expect(
      auth.completeRedirect(new URLSearchParams({ error: 'access_denied', state })),
    ).rejects.toThrow(/cancelled/i)
  })

  test('lets the user retry after pasting a wrong code', async () => {
    const dropbox = fakeDropbox({ status: 400, json: { error: 'invalid_grant' } }, granted)
    const auth = createAuth({ appKey: 'key', store, fetch: dropbox.fetch, now })
    await auth.begin()
    await expect(auth.completeWithCode('typo')).rejects.toThrow(/code/i)
    await auth.completeWithCode('  right \n')
    expect(dropbox.calls[1]!.body.get('code')).toBe('right')
    expect(await auth.isSignedIn()).toBe(true)
  })
})

describe('access token', () => {
  test('is reused while it is still valid', async () => {
    const { auth, dropbox } = await signedIn()
    expect(await auth.accessToken()).toBe('access-1')
    expect(dropbox.calls).toHaveLength(1)
  })

  test('is refreshed once when several requests find it expired', async () => {
    const { auth, dropbox } = await signedIn({ json: { access_token: 'access-2', expires_in: 14400 } })
    clock += 14400 * 1000
    expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual(['access-2', 'access-2'])
    expect(dropbox.calls).toHaveLength(2)
    expect(dropbox.calls[1]!.body.get('refresh_token')).toBe('refresh-1')
  })

  test('requires a new sign-in when access was revoked', async () => {
    const { auth } = await signedIn({ status: 400, json: { error: 'invalid_grant' } })
    clock += 14400 * 1000
    await expect(auth.accessToken()).rejects.toBeInstanceOf(SignInRequiredError)
    expect(await auth.isSignedIn()).toBe(false)
  })

  test('keeps the session when refreshing fails for a temporary reason', async () => {
    const { auth } = await signedIn({ status: 503, json: {} })
    clock += 14400 * 1000
    await expect(auth.accessToken()).rejects.not.toBeInstanceOf(SignInRequiredError)
    expect(await auth.isSignedIn()).toBe(true)
  })

  test('requires sign-in when there is no session', async () => {
    const auth = createAuth({ appKey: 'key', store, fetch: fakeDropbox().fetch, now })
    await expect(auth.accessToken()).rejects.toBeInstanceOf(SignInRequiredError)
  })
})

describe('signing out', () => {
  test('revokes the token and forgets the session', async () => {
    const { auth, dropbox } = await signedIn({ json: null })
    await auth.signOut()
    expect(dropbox.calls[1]!.url).toBe('https://api.dropboxapi.com/2/auth/token/revoke')
    expect(dropbox.calls[1]!.headers.get('authorization')).toBe('Bearer access-1')
    expect(await auth.isSignedIn()).toBe(false)
  })

  test('forgets the session even when Dropbox cannot be reached', async () => {
    const { auth } = await signedIn()
    await auth.signOut()
    expect(await auth.isSignedIn()).toBe(false)
  })
})

test('a token refresh finishing after sign-out does not restore the session', async () => {
  let answer = (_: Response) => {}
  let asked = () => {}
  const reached = new Promise<void>((resolve) => (asked = resolve))
  const replies = [
    async () => new Response(JSON.stringify(granted.json)),
    () => {
      asked()
      return new Promise<Response>((resolve) => (answer = resolve))
    },
  ]
  const auth = createAuth({
    appKey: 'key',
    store,
    now,
    fetch: (async () => (replies.shift() ?? (async () => new Response('null')))()) as typeof fetch,
  })
  await auth.begin()
  await auth.completeWithCode('code')
  const token = auth.accessToken({ forceRefresh: true })
  token.catch(() => {})
  await reached
  await auth.signOut()
  answer(new Response(JSON.stringify({ access_token: 'late', expires_in: 14400 })))
  await expect(token).rejects.toBeInstanceOf(SignInRequiredError)
  expect(await auth.isSignedIn()).toBe(false)
})

test('signing out with an expired token renews it first, so that Dropbox accepts the revocation', async () => {
  const { auth, dropbox } = await signedIn({ json: { access_token: 'access-2', expires_in: 14400 } }, { json: null })
  clock += 14400 * 1000
  await auth.signOut()
  expect(dropbox.calls[2]!.headers.get('authorization')).toBe('Bearer access-2')
  expect(await auth.isSignedIn()).toBe(false)
})
