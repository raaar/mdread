import { openStore } from '../store/store'
import { createSearch, type SearchHit } from './search'

export type Request = { type: 'stale' } | { type: 'query'; id: number; text: string }
export type Reply = { id: number; hits?: SearchHit[]; error?: string }

const search = openStore().then(createSearch)

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  if (data.type === 'stale') return (await search).markStale()
  try {
    self.postMessage({ id: data.id, hits: await (await search).query(data.text) } satisfies Reply)
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) } satisfies Reply)
  }
}
