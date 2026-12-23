import { invoke } from '@tauri-apps/api/core'

type Ticket = { id: string; generation: number }
export type DraftRecord = Ticket & { version: number; salt: string; iv: string; cipher: string }
export type DraftInfo = Ticket & { time: number; size: number; saved: boolean }
export type DraftStatus = { state: 'off' | 'pending' | 'paused' | 'error' | 'ready' } | { state: 'secured'; time: number }
const limit = 1024 * 1024
const encoder = new TextEncoder()
const forbidden = /(?:^|[\/._ -])(?:ssh|gnupg|aws|id_(?:rsa|dsa|ecdsa|ed25519)|secrets?|tokens?|credentials?|passwords?|passwörter|passwort|zugangsdaten|schlüssel|zertifikate?|(?:private|api)[-_ ]?key|keys?|pem|pfx|p12|crt|cer|cert(?:ificate)?s?|keystore|kdbx|netrc|npmrc)(?:[\/._ -]|$)/i
const disguised = /\.(?:der|pdf|docx?|xlsx?|pptx?|od[ts]|rtf|zip|exe|png|jpe?g|gif)\./i
const sensitive = /-----BEGIN [^-\r\n]{0,48}(?:PRIVATE KEY|CERTIFICATE)-----|(?:password|passwd|passwort|secret|token|api[_-]?key|authorization)["']?\s*[:=]|\b(?:Bearer\s+\S+|AKIA[A-Z0-9]{16}|gh[pousr]_\w{16,}|github_pat_\w+|sk-[\w-]{16,}|xox[baprs]-[\w-]+)|:\/\/[^\s/:]+:[^\s/]+@/i

export function allowedDraft(path: string) {
  const normalized = path.normalize('NFC').replaceAll('\\', '/')
  const name = normalized.split(/[\\/]/).pop() ?? ''
  return /^.+\.(?:md|markdown|mdown|mkdn|mkd|txt|text)$/i.test(name) &&
    !/[\0\r\n]/.test(normalized) && !/(?:^|[\\/])\.env/i.test(normalized) &&
    !forbidden.test(normalized) && !disguised.test(name)
}
function encode(bytes: Uint8Array) {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(raw)
}
function decode(value: string, length: number) {
  if (value.length > 4 * Math.ceil(length / 3)) throw new Error('Invalid draft')
  const data = Uint8Array.from(atob(value), c => c.charCodeAt(0))
  if (data.length !== length) throw new Error('Invalid draft')
  return data
}
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
async function derive(pass: string, salt: string) {
  if (pass.length < 12 || pass.length > 1024) throw new Error('Invalid phrase')
  const material = await crypto.subtle.importKey('raw', encoder.encode(pass), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: decode(salt, 16) },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
function params({ id, generation }: Ticket, iv: string) {
  return { name: 'AES-GCM', iv: decode(iv, 12), additionalData: encoder.encode(`MDMaster:1:${id}:${generation}`) }
}
export async function unlockDraft(record: DraftRecord, pass: string) {
  try {
    const { id, version, generation, salt, iv, cipher } = record
    if (version !== 1 || !/^[0-9a-f]{32}$/.test(id) || !Number.isSafeInteger(generation) || generation < 1 ||
        cipher.length > 4 * Math.ceil((limit + 16) / 3)) throw new Error()
    const bytes = Uint8Array.from(atob(cipher), c => c.charCodeAt(0))
    if (bytes.length > limit + 16 || bytes.length < 16) throw new Error()
    const plain = await crypto.subtle.decrypt(params(record, iv), await derive(pass, salt), bytes)
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain)
  } catch { throw new Error('Cannot unlock draft') }
}
export async function readDraft(info: DraftInfo, pass: string) {
  const record = await invoke<DraftRecord>('read_draft', { id: info.id })
  if (record.id !== info.id || record.generation !== info.generation) throw new Error('Draft changed')
  return unlockDraft(record, pass)
}
export const listDrafts = () => invoke<DraftInfo[]>('list_drafts')

// Tickets are scoped to one opt-in, not just a tab or file path.
export function createDraft(read: () => string, eligible: () => boolean, report: (s: DraftStatus) => void) {
  let session: { id: string; salt: string; key?: CryptoKey } | undefined
  let generation = 0
  let confirmed = 0
  let onDisk = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline = 0
  let queue = Promise.resolve()
  let queued = false

  function cancel() {
    clearTimeout(timer)
    timer = undefined
    deadline = 0
  }
  function stop() {
    cancel()
    session = undefined
    generation = confirmed = onDisk = 0
    report({ state: 'off' })
  }
  function matches(t: Ticket) { return session?.id === t.id && generation === t.generation }
  function ticket() { return session && { id: session.id, generation } }
  function flush() {
    cancel()
    if (queued || !session?.key) return queue
    queued = true
    queue = queue.then(async () => {
      queued = false
      const t = ticket()
      if (!session?.key || !t || timer !== undefined || !generation || confirmed === generation || onDisk === generation) return
      try {
        if (!eligible()) return report({ state: 'paused' })
        const value = read()
        if (value.length > limit || /[\0\uFFFD]|[\uD800-\uDFFF]/u.test(value) || sensitive.test(value)) return report({ state: 'paused' })
        const data = encoder.encode(value)
        if (data.length > limit) return report({ state: 'paused' })
        const { key, salt } = session
        const iv = encode(random(12))
        const cipher = encode(new Uint8Array(await crypto.subtle.encrypt(params(t, iv), key, data)))
        if (session?.id !== t.id || onDisk >= t.generation) return
        if (!eligible()) return report({ state: 'paused' })
        const record: DraftRecord = { ...t, version: 1, salt, iv, cipher }
        await invoke('store_draft', { record })
        if (session?.id === t.id) confirmed = t.generation
        if (matches(t)) report({ state: 'secured', time: Date.now() })
      } catch { if (matches(t)) report({ state: 'error' }) }
    })
    return queue
  }
  function changed() {
    if (!session) return
    generation++
    report({ state: 'pending' })
    if (!session.key) return
    const now = performance.now()
    if (!deadline) deadline = now + 15000
    clearTimeout(timer)
    timer = setTimeout(flush, Math.min(2000, Math.max(0, deadline - now)))
  }
  async function start(pass: string, dirty: boolean) {
    if (session) return
    if (!eligible()) return report({ state: 'paused' })
    report({ state: 'pending' })
    let id: string | undefined
    try {
      const salt = encode(random(16))
      id = Array.from(random(16), b => b.toString(16).padStart(2, '0')).join('')
      session = { id, salt }
      generation = dirty ? 1 : 0
      const key = await derive(pass, salt)
      if (session?.id !== id) return
      session.key = key
      if (generation > onDisk) await flush()
      else report({ state: 'ready' })
    } catch {
      if (session?.id === id) { session = undefined; report({ state: 'error' }) }
    }
  }
  function saved(t: Ticket | undefined, code?: string) {
    if (!t || !matches(t) || code !== 'Success' || !t.generation) return
    onDisk = t.generation
    cancel()
    queue = queue.then(async () => {
      if (!matches(t)) return
      try {
        if (confirmed === t.generation) await invoke('mark_draft_saved', t)
        if (matches(t)) report({ state: 'ready' })
      } catch { if (matches(t)) report({ state: 'error' }) }
    })
  }
  return { start, stop, changed, ticket, saved }
}
