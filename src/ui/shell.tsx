import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, Outlet, useCanGoBack, useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Library } from '../wiki/library'
import css from './app.module.css'
import { FolderTree } from './lists'
import { useLibrary, useServices, useSetup, useSyncStatus } from './services'
import { FolderPicker, SignIn } from './setup'

const SYNC_EVERY_MS = 5 * 60_000

/** Shows the reader once a folder is chosen, even without a valid Dropbox session. */
export function Reader() {
  const { data } = useSetup()
  if (!data) return null
  if (data.folder) return <SyncedReader signedIn={data.signedIn} />
  return data.signedIn ? <FolderPicker /> : <SignIn />
}

function SyncedReader({ signedIn }: { signedIn: boolean }) {
  const { sync } = useServices()
  const { state } = useSyncStatus()

  useEffect(() => {
    void sync.restoreLastSync()
    // iOS never runs the app in the background, so catch up whenever it becomes visible.
    const run = () => {
      if (document.visibilityState === 'visible') void sync.run()
    }
    run()
    const timer = setInterval(run, SYNC_EVERY_MS)
    document.addEventListener('visibilitychange', run)
    window.addEventListener('online', run)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', run)
      window.removeEventListener('online', run)
    }
  }, [sync, signedIn])

  return (
    <>
      {(!signedIn || state === 'signed-out') && (
        <Link to="/sign-in" className={css.banner}>
          Syncing has stopped. Sign in again
        </Link>
      )}
      <Outlet />
    </>
  )
}

function timeAgo(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`
  return new Date(time).toLocaleDateString()
}

function SyncLine() {
  const { sync } = useServices()
  const { state, progress, lastSync, message } = useSyncStatus()
  const synced = lastSync ? `Synced ${timeAgo(lastSync)}` : 'Not synced yet'
  const text = {
    idle: synced,
    syncing: progress ? `Syncing ${progress.done} of ${progress.total} notes` : 'Syncing…',
    offline: `Offline. ${synced}`,
    'signed-out': `Signed out. ${synced}`,
    failed: `Sync failed. ${message ?? ''}`,
  }[state]
  return (
    <div className={css.syncLine}>
      <span>{text}</span>
      <button className={css.link} disabled={state === 'syncing'} onClick={() => void sync.run()}>
        Sync now
      </button>
    </div>
  )
}

/** Returns to the previous page, or to the index when the app was opened on this one. */
function BackButton() {
  const { history } = useRouter()
  const canGoBack = useCanGoBack()
  const navigate = useNavigate()
  return (
    <button
      className={css.icon}
      aria-label="Back"
      onClick={() => (canGoBack ? history.back() : void navigate({ to: '/', replace: true }))}
    >
      ‹
    </button>
  )
}

function FoldersButton({ library }: { library: Library }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className={css.icon} aria-label="Folders" onClick={() => setOpen(true)}>
        ☰
      </button>
      {open && <Drawer library={library} onClose={() => setOpen(false)} />}
    </>
  )
}

/** Shows the folder menu when given a library, and a back arrow otherwise. */
export function TopBar({ title, library, children }: { title: string; library?: Library; children?: ReactNode }) {
  return (
    <header className={css.bar}>
      {library ? <FoldersButton library={library} /> : <BackButton />}
      <span className={css.barTitle}>{title}</span>
      {children}
      <Link to="/search" className={css.barLink}>
        Search
      </Link>
    </header>
  )
}

function Drawer({ library, onClose }: { library: Library; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { href } = useLocation()
  const openedAt = useRef(href)
  useEffect(() => dialog.current?.showModal(), [])
  useEffect(() => {
    if (href !== openedAt.current) onClose()
  }, [href, onClose])
  return (
    <dialog ref={dialog} className={css.drawer} onClose={onClose} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={css.drawerContent}>
        <nav className={css.bar}>
          <Link to="/" className={css.barTitle}>
            {library.root.name}
          </Link>
          <Link to="/tags" className={css.barLink}>
            Tags
          </Link>
          <button className={css.icon} aria-label="Close" onClick={onClose}>
            ×
          </button>
        </nav>
        <FolderTree library={library} />
        <SyncLine />
      </div>
    </dialog>
  )
}

export function Home() {
  const library = useLibrary()
  const { state, lastSync } = useSyncStatus()
  if (!library) return null
  const emptyText =
    state === 'syncing' ? 'Getting the list of notes…' : lastSync ? 'There are no markdown notes in this folder.' : 'Nothing has been synced yet.'
  return (
    <div className={css.screen}>
      <header className={css.bar}>
        <h1 className={css.barTitle}>{library.root.name}</h1>
        <Link to="/search" className={css.barLink}>
          Search
        </Link>
        <Link to="/tags" className={css.barLink}>
          Tags
        </Link>
        <Link to="/settings" className={css.icon} aria-label="Settings">
          ⋯
        </Link>
      </header>
      {library.notes.size === 0 && <p className={css.empty}>{emptyText}</p>}
      <FolderTree library={library} />
      <SyncLine />
    </div>
  )
}

export function Settings() {
  const { auth, store, sync, queryClient } = useServices()
  const navigate = useNavigate()
  const library = useLibrary()
  const storage = useQuery({
    queryKey: ['storage'],
    staleTime: 0,
    queryFn: async () => (await navigator.storage?.estimate?.())?.usage ?? null,
  })

  const removeWiki = async () => {
    await sync.reset()
    await store.deleteMeta('wikiFolder')
    localStorage.removeItem('mdread:open-folders')
    queryClient.removeQueries({ queryKey: ['dropbox-folder'] })
    await queryClient.invalidateQueries()
    await navigate({ to: '/' })
  }
  const changeFolder = useMutation({ mutationFn: removeWiki })
  const signOut = useMutation({
    mutationFn: async () => {
      await sync.reset()
      await auth.signOut()
      await removeWiki()
    },
  })
  const busy = changeFolder.isPending || signOut.isPending

  return (
    <>
      <header className={css.bar}>
        <Link to="/" className={css.icon} aria-label="Back">
          ‹
        </Link>
        <span className={css.barTitle}>Settings</span>
      </header>
      <main className={css.page}>
        <h2>Wiki folder</h2>
        <p className={css.muted}>{library?.root.path || 'All of Dropbox'}</p>
        <p className={css.muted}>
          {library?.notes.size ?? 0} notes
          {storage.data != null && `, ${(storage.data / 1_000_000).toFixed(1)} MB on this device`}
        </p>
        <SyncLine />
        <div className={css.stack}>
          <button className={css.secondary} onClick={() => changeFolder.mutate()} disabled={busy}>
            Change folder
          </button>
          <button className={css.secondary} onClick={() => signOut.mutate()} disabled={busy}>
            Sign out
          </button>
          <p className={css.muted}>Both remove the notes from this device, not from Dropbox.</p>
        </div>
      </main>
    </>
  )
}
