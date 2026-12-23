import { describe, expect, it, vi } from 'vitest'
import { createSaveSnapshot } from './saveSnapshot'

describe('save snapshot', () => {
  it('uses the raw open-time source, then only the last successful save', async () => {
    const write = vi.fn().mockResolvedValueOnce({ code: 'Conflict' })
      .mockResolvedValueOnce({ code: 'PermissionDenied' })
      .mockResolvedValue({ code: 'Success' })
    const snapshot = createSaveSnapshot(write)
    snapshot.loaded('/doc.md', 'original\r\n')
    await snapshot.save('/doc.md', 'mine')
    await snapshot.save('/doc.md', 'retry')
    await snapshot.save('/doc.md', 'accepted')
    await snapshot.save('/doc.md', 'next')
    expect(write.mock.calls.map(([args]) => args.expectedContent)).toEqual([
      'original\r\n', 'original\r\n', 'original\r\n', 'accepted',
    ])
  })

  it('guards empty documents, follows Save As and guards the new copy', async () => {
    const write = vi.fn().mockResolvedValue({ code: 'Success' })
    const snapshot = createSaveSnapshot(write)
    snapshot.loaded('/empty.md', '')
    await snapshot.save('/empty.md', 'filled')
    await snapshot.save('/copy.md', 'copy')
    await snapshot.save('/copy.md', 'second')
    expect(write.mock.calls.map(([args]) => args.expectedContent)).toEqual(['', undefined, 'copy'])
  })
})

it('protects queued Save As after a conflict until a new copy succeeds', async () => {
  const write = vi.fn().mockResolvedValueOnce({ code: 'Conflict' })
    .mockResolvedValueOnce({ code: 'Conflict' }).mockResolvedValue({ code: 'Success' })
  const snapshot = createSaveSnapshot(write)
  snapshot.loaded('/doc.md', 'original')
  await snapshot.save('/doc.md', 'mine')
  await snapshot.save('/alias.md', 'mine')
  await snapshot.save('/free.md', 'mine')
  await snapshot.save('/free.md', 'next')
  expect(write.mock.calls.map(([args]) => args)).toEqual([
    { filePath: '/doc.md', content: 'mine', expectedContent: 'original' },
    { filePath: '/alias.md', content: 'mine', createOnly: true },
    { filePath: '/free.md', content: 'mine', createOnly: true },
    { filePath: '/free.md', content: 'next', expectedContent: 'mine' },
  ])
})
