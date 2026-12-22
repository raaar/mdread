import type { Session, Store } from '../store/store'

const AUTHORIZE_URL = 'https://www.dropbox.com/oauth2/authorize'
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token'
const REVOKE_URL = 'https://api.dropboxapi.com/2/auth/token/revoke'
const SCOPES = 'files.metadata.read files.content.read'
/** Refresh slightly early so a token cannot expire mid-request. */
const EXPIRY_MARGIN_MS = 60_000
/** Signing out must not hang on a bad connection. */
const SIGN_OUT_TIMEOUT_MS = 5000

/** There is no usable session: the user has to sign in to Dropbox (again). */
export class SignInRequiredError extends Error {
  constructor() {
    super('Sign in to Dropbox to continue.')
    this.name = 'SignInRequiredError'
  }
}

type Options = { appKey: string; store: Store; fetch: typeof fetch; now?: () => number }

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const randomToken = () => base64Url(crypto.getRandomValues(new Uint8Array(32)))

export function createAuth({ appKey, store, fetch, now = Date.now }: Options) {
  let refreshing: Promise<string> | undefined

  const requestToken = (params: Record<string, string>, signal?: AbortSignal) =>
    fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ client_id: appKey, ...params }), signal })

  const requestRefresh = (session: Session, signal?: AbortSignal) =>
    requestToken({ grant_type: 'refresh_token', refresh_token: session.refreshToken }, signal)

  async function readSession(response: Response, refreshToken?: string): Promise<Session> {
    const token = await response.json()
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? refreshToken,
      expiresAt: now() + token.expires_in * 1000,
    }
  }

  /** The session, unless it was made for another Dropbox app: Dropbox would refuse to renew it. */
  const currentSession = async () => ((await store.getMeta('appKey')) === appKey ? store.getMeta('session') : undefined)

  /** Another Dropbox app may see other folders, so its wiki folder has to be chosen again. */
  async function leaveOtherApp() {
    if ((await store.getMeta('appKey')) === appKey) return
    const session = await store.getMeta('session')
    if (session && isFresh(session)) await revoke(session).catch(() => undefined)
    await store.clearWiki()
    await store.deleteMeta('wikiFolder')
  }

  const isFresh = (session: Session) => now() < session.expiresAt - EXPIRY_MARGIN_MS

  async function revoke(session: Session) {
    const signal = AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS)
    // Dropbox only accepts a revocation made with a valid access token.
    const { accessToken } = isFresh(session) ? session : await readSession(await requestRefresh(session, signal))
    await fetch(REVOKE_URL, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, signal })
  }

  async function exchange(code: string) {
    const pending = await store.getMeta('pendingSignIn')
    if (!pending) throw new Error('This sign-in has expired. Please start again.')
    const response = await requestToken({
      grant_type: 'authorization_code',
      code,
      code_verifier: pending.verifier,
      ...(pending.redirectUri && { redirect_uri: pending.redirectUri }),
    })
    if (response.status === 400) throw new Error('Dropbox did not accept the code. Please try again.')
    if (!response.ok) throw new Error(`Dropbox sign-in failed (${response.status}). Please try again.`)
    const session = await readSession(response)
    await leaveOtherApp()
    await store.setMeta('session', session)
    await store.setMeta('appKey', appKey)
    await store.deleteMeta('pendingSignIn')
  }

  async function refresh(): Promise<string> {
    const session = await currentSession()
    if (!session) throw new SignInRequiredError()
    const response = await requestRefresh(session)
    if (response.status === 400 || response.status === 401) {
      const { error } = await response.json().catch(() => ({ error: undefined }))
      if (error === 'invalid_grant') {
        await store.replaceSession(session, undefined)
        throw new SignInRequiredError()
      }
    }
    if (!response.ok) throw new Error(`Could not renew the Dropbox session (${response.status}).`)
    const renewed = await readSession(response, session.refreshToken)
    // The user may have signed out while Dropbox was answering.
    if (!(await store.replaceSession(session, renewed))) throw new SignInRequiredError()
    return renewed.accessToken
  }

  return {
    /** Returns the Dropbox page to open. Without a redirect address, Dropbox shows a code to paste. */
    async begin(redirectUri?: string) {
      const verifier = randomToken()
      const state = randomToken()
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
      await store.setMeta('pendingSignIn', { verifier, state, redirectUri })
      const query = new URLSearchParams({
        client_id: appKey,
        response_type: 'code',
        token_access_type: 'offline',
        scope: SCOPES,
        code_challenge: base64Url(new Uint8Array(hash)),
        code_challenge_method: 'S256',
        ...(redirectUri && { redirect_uri: redirectUri, state }),
      })
      return `${AUTHORIZE_URL}?${query}`
    },

    async completeRedirect(params: URLSearchParams) {
      const pending = await store.getMeta('pendingSignIn')
      if (!pending || params.get('state') !== pending.state) {
        throw new Error('This sign-in has expired. Please start again.')
      }
      if (params.get('error') === 'access_denied') throw new Error('Sign-in was cancelled.')
      const code = params.get('code')
      if (!code) throw new Error('Dropbox did not complete the sign-in. Please start again.')
      await exchange(code)
    },

    completeWithCode: (code: string) => exchange(code.trim()),

    isSignedIn: async () => (await currentSession()) !== undefined,

    async accessToken({ forceRefresh = false } = {}): Promise<string> {
      const session = await currentSession()
      if (!session) throw new SignInRequiredError()
      if (!forceRefresh && isFresh(session)) return session.accessToken
      refreshing ??= refresh().finally(() => (refreshing = undefined))
      return refreshing
    },

    async signOut() {
      const session = await store.getMeta('session')
      await store.deleteMeta('session')
      if (!session) return
      // Best effort: offline, the token stays valid at Dropbox but is gone from this device.
      await revoke(session).catch(() => undefined)
    },
  }
}

export type Auth = ReturnType<typeof createAuth>
