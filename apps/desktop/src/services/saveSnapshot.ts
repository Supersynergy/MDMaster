type WriteArgs = { filePath: string; content: string; expectedContent?: string; createOnly?: boolean }

// One per editor. Called inside its save queue, never from a captured render.
export function createSaveSnapshot<T extends { code: string }>(
  write: (args: WriteArgs) => Promise<T>,
) {
  let baseline: { path: string; content: string } | undefined
  let conflicted = false
  function loaded(path: string, content: string) {
    conflicted = false
    baseline = { path, content }
  }
  async function save(path: string, content: string, createOnly = false) {
    const start = baseline
    const expectedContent = start?.path === path ? start.content : undefined
    // A queued Save As can run before React renders the conflict banner.
    const needsNewFile = createOnly || (conflicted && start?.path !== path)
    const result = await write(needsNewFile
      ? { filePath: path, content, createOnly: true }
      : { filePath: path, content, expectedContent })
    if (baseline === start) {
      if (result.code === 'Success') loaded(path, content)
      else if (result.code === 'Conflict' && start?.path === path) conflicted = true
    }
    return result
  }
  return { loaded, save }
}
