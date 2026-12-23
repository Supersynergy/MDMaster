import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import { allowedDraft, createDraft, unlockDraft, type DraftRecord } from './draftRecovery'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const pass = 'synthetic-only phrase'
const text = '\uFEFFÜbung 🐚\r\n\nletzte Zeile\n\n'
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('never takes a snapshot or schedules recovery before consent', () => {
  vi.useFakeTimers()
  const read = vi.fn(() => text)
  const tab = createDraft(read, () => true, vi.fn())
  tab.changed()
  expect(vi.getTimerCount()).toBe(0)
  expect(read).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('rejects ambiguous, secret and non-text files before reading', async () => {
  for (const name of ['.env.prod.md', 'id_rsa.txt', 'credentials.md', 'key.pem.txt', 'doc.pdf', 'a', 'x.docx', '.ssh/a.md']) {
    expect(allowedDraft(name)).toBe(false)
  }
  expect(allowedDraft('/notes/a.md')).toBe(true)
  const read = vi.fn(() => text)
  const tab = createDraft(read, () => false, vi.fn())
  await tab.start(pass, true)
  expect(read).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('pauses on sensitive changes, binary data and UTF-8 overflow', async () => {
  let value = 'safe'
  const status = vi.fn()
  const tab = createDraft(() => value, () => true, status)
  await tab.start(pass, false)
  vi.useFakeTimers()
  for (value of ['password = synthetic', '-----BEGIN PRIVATE KEY-----', 'a\0b', 'ü'.repeat(524289)]) {
    tab.changed()
    await vi.advanceTimersByTimeAsync(2000)
    expect(status).toHaveBeenLastCalledWith({ state: 'paused' })
  }
  expect(invoke).not.toHaveBeenCalled()
})

it('restores exact text after stop with only a record and passphrase; rejects tampering', async () => {
  const tab = createDraft(() => text, () => true, vi.fn())
  await tab.start(pass, true)
  tab.stop()
  const [cmd, payload] = vi.mocked(invoke).mock.calls[0]
  expect(cmd).toBe('store_draft')
  const { record } = payload as { record: DraftRecord }
  expect(JSON.stringify(payload)).not.toContain('letzte Zeile')
  expect(JSON.stringify(payload)).not.toContain(pass)
  expect(Object.keys(record).sort()).toEqual(['cipher', 'generation', 'id', 'iv', 'salt', 'version'])
  expect(await unlockDraft(record, pass)).toBe(text)
  await expect(unlockDraft(record, pass + '!')).rejects.toThrow()
  for (const patch of [{ generation: 7 }, { version: 2 }, { id: 'a'.repeat(32) }, { cipher: record.cipher.slice(4) }]) {
    await expect(unlockDraft({ ...record, ...patch }, pass)).rejects.toThrow()
  }
})

it('never falls back to plaintext', async () => {
  vi.stubGlobal('crypto', undefined)
  const status = vi.fn()
  await createDraft(() => text, () => true, status).start(pass, true)
  expect(status).toHaveBeenLastCalledWith({ state: 'error' })
  expect(invoke).not.toHaveBeenCalled()
})

it('bounds continuous input to 15s, reads late, coalesces writes and ignores late replies', async () => {
  let value = 'A'
  const read = vi.fn(() => value)
  const status = vi.fn()
  let release!: () => void
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(undefined) }))
  const tab = createDraft(read, () => true, status)
  await tab.start(pass, false)
  vi.useFakeTimers()
  for (let i = 0; i < 15; i++) {
    tab.changed()
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
  }
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  tab.changed()
  value = 'B'
  await vi.advanceTimersByTimeAsync(2000)
  expect(invoke).toHaveBeenCalledTimes(1)
  release()
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
  expect(status.mock.calls.filter(([s]) => s.state === 'secured')).toHaveLength(1)
  const records = vi.mocked(invoke).mock.calls.map(([, p]) => (p as { record: DraftRecord }).record)
  expect(records[0].iv).not.toBe(records[1].iv)
  expect(await unlockDraft(records[1], pass)).toBe('B')
  expect(vi.getTimerCount()).toBe(0)
})

it('does not store an edit already saved while key derivation is pending', async () => {
  const tab = createDraft(() => text, () => true, vi.fn())
  const pending = tab.start(pass, true)
  tab.saved(tab.ticket(), 'Success')
  await pending
  expect(invoke).not.toHaveBeenCalled()
})

it('accepts all Markdown suffixes and plain text without treating German articles as certificates', () => {
  for (const suffix of ['md', 'markdown', 'mdown', 'mkdn', 'MKD', 'txt', 'text']) {
    expect(allowedDraft(`Der Entwurf.${suffix}`)).toBe(true)
  }
  for (const name of ['.env+local.md', 'a/.ENV~backup.txt', 'Zugangsdaten.txt', 'Schlüssel.md',
    'C:\\work\\credentials.txt', 'Zertifikat.txt', 'my.der.txt', 'apiKey.md', 'unrelated.pdf.md', 'a.docx.txt']) {
    expect(allowedDraft(name), name).toBe(false)
  }
})

it('retains the previous record on write error, retries on a new edit, and stops without idle retries', async () => {
  let value = 'prior'
  let stored: DraftRecord | undefined
  const status = vi.fn()
  vi.mocked(invoke).mockImplementation(async (_, args) => {
    const { record } = args as { record: DraftRecord }
    if (record.generation === 2) throw new Error('test failure')
    stored = record
    return undefined as never
  })
  const tab = createDraft(() => value, () => true, status)
  await tab.start(pass, true)
  vi.useFakeTimers()
  value = 'failed'
  tab.changed()
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith({ state: 'error' }))
  expect(await unlockDraft(stored!, pass)).toBe('prior')
  expect(vi.getTimerCount()).toBe(0)
  value = 'new edit'
  tab.changed()
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(stored?.generation).toBe(3))
  expect(await unlockDraft(stored!, pass)).toBe('new edit')
  tab.stop()
  expect(vi.getTimerCount()).toBe(0)
})
