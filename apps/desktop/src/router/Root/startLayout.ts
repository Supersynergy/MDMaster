import type { Layout } from 'react-resizable-panels'

export function startLayout(saved?: Layout): Layout | undefined {
  if (!saved || saved['root-left'] !== 0) return saved
  const center = saved['root-center']
  if (!(center > 20)) return undefined
  return { ...saved, 'root-left': 20, 'root-center': center - 20 }
}
