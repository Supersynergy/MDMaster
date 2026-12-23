import { describe, expect, it } from 'vitest'
import { highlightParts, queryTokens, relativeTime, shortenHome, splitPath, mergeMatches } from './api'

describe('md library helpers', () => {
  it('splits and shortens paths', () => {
    expect(splitPath('/Users/a/notes/Plan.md')).toEqual({ dir: '/Users/a/notes', name: 'Plan.md' })
    expect(shortenHome('/Users/a/notes', '/Users/a')).toBe('~/notes')
    expect(shortenHome('/Users/ab/notes', '/Users/a')).toBe('/Users/ab/notes')
    expect(splitPath('/notes\\Plan.md')).toEqual({ dir: '/', name: 'notes\\Plan.md' })
    expect(splitPath('C:\\Plan.md')).toEqual({ dir: 'C:\\', name: 'Plan.md' })
  })

  it('highlights every query word case-insensitively', () => {
    const parts = highlightParts('Release Plan.md', queryTokens('plan  REL'))
    expect(parts).toEqual([
      { text: 'Rel', mark: true },
      { text: 'ease ', mark: false },
      { text: 'Plan', mark: true },
      { text: '.md', mark: false },
    ])
  })

  it('formats recency', () => {
    const now = 1_000_000_000_000
    expect(relativeTime(now / 1000 - 7200, now, 'en')).toBe('2 hr. ago')
    expect(relativeTime(0, now)).toBe('')
  })

  it('combines name and content matches even if the other path is not in the preview', () => {
    const listed = [{ documentKey: '/a/README.md', path: '/b/README.md', mtime: 0, size: 1, copies: [], copyCount: 12 }]
    const hits = [
      { documentKey: '/a/README.md', path: '/a/README.md', mtime: 0, line: 1, snippet: 'first', copies: [], copyCount: 12 },
      { documentKey: '/c/notes.md', path: '/c/notes.md', mtime: 0, line: 3, snippet: 'x', copies: [], copyCount: 0 },
    ]
    const result = mergeMatches(listed, hits)
    expect(result.byContent.map((h) => h.path)).toEqual(['/c/notes.md'])
    expect(result.byName[0]).toMatchObject({ path: '/b/README.md', snippet: 'first', matchPath: '/a/README.md' })
  })
})
