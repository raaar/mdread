import type { Search, SearchHit } from './search'
import type { Reply, Request } from './search-worker'

/** Runs the search index in a worker, so indexing thousands of notes never blocks scrolling. */
export function createSearchClient(): Search {
  let worker: Worker | undefined
  let lastId = 0
  const waiting = new Map<number, { resolve: (hits: SearchHit[]) => void; reject: (error: Error) => void }>()

  function start() {
    worker = new Worker(new URL('./search-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const request = waiting.get(data.id)
      waiting.delete(data.id)
      if (data.hits) request?.resolve(data.hits)
      else request?.reject(new Error(data.error))
    }
    worker.onerror = () => {
      waiting.forEach(({ reject }) => reject(new Error('Search is not available.')))
      waiting.clear()
      worker = undefined
    }
    return worker
  }
  const send = (message: Request) => (worker ?? start()).postMessage(message)

  return {
    // Without a worker there is no index yet, so nothing can be stale.
    markStale: () => worker && send({ type: 'stale' }),
    query: (text) =>
      new Promise((resolve, reject) => {
        const id = ++lastId
        waiting.set(id, { resolve, reject })
        send({ type: 'query', id, text })
      }),
  }
}
