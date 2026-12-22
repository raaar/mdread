import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import type { WikiFolder } from '../store/store'
import css from './app.module.css'
import { useServices } from './services'

export function Message({ text, back = 'Back' }: { text: string; back?: string }) {
  return (
    <main className={css.centered}>
      <p>{text}</p>
      <Link to="/" className={css.primary}>
        {back}
      </Link>
    </main>
  )
}

export function SignIn() {
  const { auth, queryClient } = useServices()
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const signIn = useMutation({
    mutationFn: async () => window.location.assign(await auth.begin(`${window.location.origin}${import.meta.env.BASE_URL}auth/callback`)),
  })
  const codeLink = useMutation({ mutationFn: () => auth.begin() })
  const finish = useMutation({
    mutationFn: () => auth.completeWithCode(code),
    onSuccess: async () => {
      await queryClient.invalidateQueries()
      await navigate({ to: '/' })
    },
  })
  const error = signIn.error ?? codeLink.error ?? finish.error

  return (
    <main className={css.centered}>
      <h1>mdread</h1>
      <p className={css.muted}>Read your Dropbox markdown wiki, even offline.</p>
      {codeLink.data ? (
        <form
          className={css.stack}
          onSubmit={(event) => {
            event.preventDefault()
            finish.mutate()
          }}
        >
          <a href={codeLink.data} target="_blank" rel="noreferrer" className={css.secondary}>
            Get a code from Dropbox
          </a>
          <label className={css.field}>
            Code
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" />
          </label>
          <button className={css.primary} disabled={!code.trim() || finish.isPending}>
            Finish sign-in
          </button>
        </form>
      ) : (
        <div className={css.stack}>
          <button className={css.primary} onClick={() => signIn.mutate()} disabled={signIn.isPending}>
            Sign in with Dropbox
          </button>
          <button className={css.link} onClick={() => codeLink.mutate()}>
            Use a code instead
          </button>
        </div>
      )}
      {error && <p className={css.error}>{error.message}</p>}
    </main>
  )
}

export function FolderPicker() {
  const { api, store, queryClient } = useServices()
  const [trail, setTrail] = useState<WikiFolder[]>([])
  const current = trail.at(-1) ?? { path: '', name: 'Notes' }
  const listing = useQuery({
    queryKey: ['dropbox-folder', current.path],
    queryFn: () => api.listFolder(current.path),
    staleTime: 30_000,
  })
  const choose = useMutation({
    mutationFn: () => store.setMeta('wikiFolder', current),
    onSuccess: () => queryClient.invalidateQueries(),
  })

  return (
    <>
      <header className={css.bar}>
        {trail.length > 0 && (
          <button className={css.icon} aria-label="Up" onClick={() => setTrail(trail.slice(0, -1))}>
            ‹
          </button>
        )}
        <span className={css.barTitle}>{trail.length ? current.name : 'Dropbox'}</span>
      </header>
      <main className={css.page}>
        <h1>Choose your wiki folder</h1>
        {listing.isPending && <p className={css.status}>Loading…</p>}
        {listing.error && (
          <div className={css.stack}>
            <p className={css.error}>{listing.error.message}</p>
            <button className={css.secondary} onClick={() => listing.refetch()}>
              Try again
            </button>
          </div>
        )}
        {listing.data?.length === 0 && <p className={css.status}>This folder is empty.</p>}
        <ul className={css.list}>
          {listing.data?.map((entry) => (
            <li key={entry.id}>
              {entry.kind === 'folder' ? (
                <button className={css.row} onClick={() => setTrail([...trail, { path: entry.path, name: entry.name }])}>
                  <span aria-hidden>📁</span> {entry.name}
                </button>
              ) : (
                <div className={`${css.row} ${css.muted}`}>
                  <span aria-hidden>📄</span> <span>{entry.name}</span>
                </div>
              )}
            </li>
          ))}
        </ul>
      </main>
      <footer className={css.footer}>
        <button className={css.primary} onClick={() => choose.mutate()} disabled={!listing.isSuccess}>
          {trail.length ? `Use “${current.name}”` : 'Use everything here'}
        </button>
      </footer>
    </>
  )
}
