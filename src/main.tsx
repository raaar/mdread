import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { createApi } from './dropbox/api'
import { createAuth } from './dropbox/auth'
import { openStore } from './store/store'
import { App } from './ui/app'
import { createServices } from './ui/services'
import { createSearchClient } from './wiki/search-client'
import './ui/global.css'

// Reloads the page when a new version is ready. iOS resumes apps without reloading, so ask then too.
registerSW({
  immediate: true,
  onRegisteredSW: (_url, registration) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration?.update().catch(() => undefined)
    })
  },
})

const root = createRoot(document.getElementById('root')!)
const appKey = import.meta.env.VITE_DROPBOX_APP_KEY

if (!appKey) {
  root.render(<p style={{ padding: 24 }}>Set VITE_DROPBOX_APP_KEY in .env.local (see .env.example), then restart.</p>)
} else {
  const store = await openStore()
  const browserFetch: typeof fetch = (input, init) => fetch(input, init)
  const auth = createAuth({ appKey, store, fetch: browserFetch })
  const api = createApi({ accessToken: auth.accessToken, fetch: browserFetch })
  root.render(
    <StrictMode>
      <App services={createServices({ store, auth, api, search: createSearchClient() })} />
    </StrictMode>,
  )
}
