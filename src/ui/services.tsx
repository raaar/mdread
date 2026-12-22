import { keepPreviousData, QueryClient, useQuery } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Api } from '../dropbox/api'
import type { Auth } from '../dropbox/auth'
import type { Store } from '../store/store'
import { createSync, type Sync } from '../sync/sync'
import { loadLibrary, type Library, type Note } from '../wiki/library'
import type { Search } from '../wiki/search'

type Parts = { store: Store; auth: Auth; api: Api; search: Search }
export type Services = Parts & { sync: Sync; queryClient: QueryClient }

export function createServices(parts: Parts): Services {
  // Data comes from the device, so queries must also run while offline.
  const offlineFirst = { networkMode: 'always', retry: false } as const
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { ...offlineFirst, staleTime: Infinity, gcTime: 30 * 60_000 },
      mutations: offlineFirst,
    },
  })
  const sync = createSync({
    ...parts,
    keepStorage: () => void navigator.storage?.persist?.(),
    onChange: () => {
      parts.search.markStale()
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    },
  })
  return { ...parts, sync, queryClient }
}

export const ServicesContext = createContext<Services | null>(null)

export function useServices(): Services {
  const services = useContext(ServicesContext)
  if (!services) throw new Error('ServicesContext is missing')
  return services
}

export function useSetup() {
  const { auth, store } = useServices()
  return useQuery({
    queryKey: ['setup'],
    queryFn: async () => ({ signedIn: await auth.isSignedIn(), folder: (await store.getMeta('wikiFolder')) ?? null }),
  })
}

export function useLibrary() {
  const { store } = useServices()
  return useQuery({ queryKey: ['library'], queryFn: () => loadLibrary(store) }).data ?? undefined
}

const RECENT_NOTES_SHOWN = 5

/** The notes opened last, newest first; undefined while loading. */
export function useRecentNotes(library: Library | undefined): Note[] | undefined {
  const { store } = useServices()
  const { data } = useQuery({ queryKey: ['recent'], queryFn: async () => (await store.getMeta('recentNotes')) ?? [] })
  return useMemo(
    () => library && data?.flatMap((id) => library.notes.get(id) ?? []).slice(0, RECENT_NOTES_SHOWN),
    [library, data],
  )
}

/** Adds a note to the recent notes when it is opened. */
export function useRememberNote(id: string) {
  const { store, queryClient } = useServices()
  useEffect(() => {
    void store.addRecentNote(id).then((recent) => queryClient.setQueryData(['recent'], recent))
  }, [id, store, queryClient])
}

/** The note's text; null while it has not been downloaded. */
export function useBody(id: string, rev: string) {
  const { store } = useServices()
  return useQuery({
    queryKey: ['body', id, rev],
    queryFn: async () => (await store.getBody(id)) ?? null,
    // While an updated note loads, keep showing its previous text.
    placeholderData: (previous, query) => (query?.queryKey[1] === id ? keepPreviousData(previous) : undefined),
  }).data
}

export function useSyncStatus() {
  const { sync } = useServices()
  return useSyncExternalStore(sync.subscribe, sync.status)
}
