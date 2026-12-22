import { QueryClientProvider } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
  type RouterHistory,
} from '@tanstack/react-router'
import { useState } from 'react'
import css from './app.module.css'
import { SearchPage, TagPage, TagsPage } from './browse'
import { NotePage } from './note'
import { ServicesContext, type Services } from './services'
import { Message, SignIn } from './setup'
import { FolderPage, Home, Reader, Settings } from './shell'

const rootRoute = createRootRouteWithContext<Services>()({
  component: Outlet,
  notFoundComponent: () => <Message text="This page does not exist." />,
  errorComponent: ({ error }) => <Message text={messageOf(error)} />,
})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const optional = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

const readerRoute = createRoute({ getParentRoute: () => rootRoute, id: 'reader', component: Reader })
const homeRoute = createRoute({ getParentRoute: () => readerRoute, path: '/', component: Home })
const settingsRoute = createRoute({ getParentRoute: () => readerRoute, path: '/settings', component: Settings })
const tagsRoute = createRoute({ getParentRoute: () => readerRoute, path: '/tags', component: TagsPage })

const folderRoute = createRoute({
  getParentRoute: () => readerRoute,
  path: '/f/$folder',
  component: () => <FolderPage folderKey={folderRoute.useParams().folder} />,
})

const noteRoute = createRoute({
  getParentRoute: () => readerRoute,
  path: '/n/$noteId',
  validateSearch: (search: Record<string, unknown>): { h?: string; q?: string } => ({
    h: optional(search.h),
    q: optional(search.q),
  }),
  component: () => {
    const { noteId } = noteRoute.useParams()
    const { h, q } = noteRoute.useSearch()
    return <NotePage noteId={noteId} heading={h} query={q} />
  },
})

const tagRoute = createRoute({
  getParentRoute: () => readerRoute,
  path: '/tag/$tag',
  component: () => <TagPage tag={tagRoute.useParams().tag} />,
})

const searchRoute = createRoute({
  getParentRoute: () => readerRoute,
  path: '/search',
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({ q: optional(search.q) }),
  component: () => <SearchPage query={searchRoute.useSearch().q ?? ''} />,
})

const signInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-in', component: SignIn })

const callbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/callback',
  // Runs in the loader, not in an effect, because the code can be used only once.
  loader: async ({ context, location }) => {
    await context.auth.completeRedirect(new URLSearchParams(location.searchStr))
    await context.queryClient.invalidateQueries({ queryKey: ['setup'] })
    throw redirect({ to: '/', replace: true })
  },
  errorComponent: ({ error }) => <Message text={messageOf(error)} back="Back to sign-in" />,
  pendingComponent: () => <p className={css.empty}>Signing in…</p>,
})

const routeTree = rootRoute.addChildren([
  readerRoute.addChildren([homeRoute, settingsRoute, tagsRoute, folderRoute, noteRoute, tagRoute, searchRoute]),
  signInRoute,
  callbackRoute,
])

function createAppRouter(services: Services, history?: RouterHistory) {
  return createRouter({
    routeTree,
    basepath: import.meta.env.BASE_URL,
    context: services,
    history,
    scrollRestoration: true,
    // Keep query values as plain strings: Dropbox codes and searches may look like numbers.
    parseSearch: (search) => Object.fromEntries(new URLSearchParams(search)),
    stringifySearch: (search) => {
      const entries = Object.entries(search).filter((entry): entry is [string, string] => entry[1] !== undefined)
      const text = new URLSearchParams(entries).toString()
      return text && `?${text}`
    },
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}

export function App({ services, history }: { services: Services; history?: RouterHistory }) {
  const [router] = useState(() => createAppRouter(services, history))
  return (
    <ServicesContext value={services}>
      <QueryClientProvider client={services.queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ServicesContext>
  )
}
