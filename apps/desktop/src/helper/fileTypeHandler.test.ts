import { beforeEach, describe, expect, it } from 'vitest'
import useAppSettingStore from '@/stores/useAppSettingStore'
import type { IFile } from './filesys'
import { getFileTypeConfig, isTextfileType, OPEN_DIALOG_EXTENSIONS } from './fileTypeHandler'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const file = (path: string): IFile =>
  ({ name: path.split('/').pop(), path, id: 'x', kind: 'file' }) as unknown as IFile

describe('getFileTypeConfig', () => {
  beforeEach(() => {
    useAppSettingStore.setState({ settingData: {} } as any)
  })

  it('keeps markdown as a three-mode document', () => {
    const cfg = getFileTypeConfig(file('/x/note.md'))
    expect(cfg.type).toBe('markdown')
    expect(cfg.supportedModes).toContain('wysiwyg')
  })

  it('opens Markdown handoffs directly in the editable source view', () => {
    expect(getFileTypeConfig(file('/x/_handoff-projekt.md')).defaultMode).toBe('sourceCode')
    expect(getFileTypeConfig(file('/x/README.md')).defaultMode).toBe('preview')
  })

  it('routes code files to the source editor', () => {
    for (const p of ['/x/a.py', '/x/b.tsx', '/x/c.rs', '/x/d.yaml', '/x/e.css']) {
      const cfg = getFileTypeConfig(file(p))
      expect(cfg.type).toBe('text')
      expect(cfg.defaultMode).toBe('sourceCode')
      expect(isTextfileType(cfg)).toBe(true)
    }
  })

  it('opens rtf as preview with a source fallback', () => {
    const cfg = getFileTypeConfig(file('/x/letter.rtf'))
    expect(cfg.type).toBe('rtf')
    expect(cfg.defaultMode).toBe('preview')
    expect(cfg.supportedModes).toContain('sourceCode')
    expect(isTextfileType(cfg)).toBe(false)
  })

  it('opens pdf preview-only', () => {
    const cfg = getFileTypeConfig(file('/x/paper.pdf'))
    expect(cfg.type).toBe('pdf')
    expect(cfg.defaultMode).toBe('preview')
  })

  it('recognizes more image types than before', () => {
    for (const p of ['/x/a.webp', '/x/b.avif', '/x/c.tiff']) {
      expect(getFileTypeConfig(file(p)).type).toBe('image')
    }
  })

  it('treats dotfiles and extensionless scripts as text', () => {
    expect(getFileTypeConfig(file('/x/.gitignore')).type).toBe('text')
    expect(getFileTypeConfig(file('/x/Dockerfile')).type).toBe('text')
    expect(getFileTypeConfig(file('/x/Makefile')).type).toBe('text')
  })

  it('distinguishes Markdown suffixes from dotfiles and MDX source', () => {
    expect(getFileTypeConfig(file('/x/README.de.MDOWN')).defaultMode).toBe('preview')
    expect(getFileTypeConfig(file('C:\\docs\\README.MKDN')).type).toBe('markdown')
    expect(getFileTypeConfig(file('/x/.md')).type).toBe('unsupported')
    expect(getFileTypeConfig(file('/x/guide.mdx')).type).toBe('text')
  })

  it('offers every Markdown extension in the file picker and desktop associations', () => {
    const config = JSON.parse(readFileSync(join(__dirname, '../../src-tauri/tauri.conf.json'), 'utf8')) as {
      bundle: { fileAssociations: { role: string; ext: string[] }[] }
    }
    const desktopExtensions = config.bundle.fileAssociations
      .filter(({ role }) => role === 'Editor')
      .flatMap(({ ext }) => ext.map((value) => value.replace(/^\./, '')))
    const macAssociations = readFileSync(join(__dirname, '../../src-tauri/info.plist'), 'utf8')
    const macTextDocument = macAssociations.match(/<string>Text Document<\/string>[\s\S]*?<\/dict>/)?.[0]
    for (const ext of ['md', 'markdown', 'mdown', 'mkdn', 'mkd']) {
      expect(getFileTypeConfig(file(`/x/notes.${ext}`)).type).toBe('markdown')
      expect(OPEN_DIALOG_EXTENSIONS).toContain(ext)
      expect(desktopExtensions).toContain(ext)
      expect(macTextDocument).toContain(`<string>${ext}</string>`)
    }
  })

  it('recognizes common config variants without guessing binary formats', () => {
    for (const path of ['/x/.env.production.local', '/x/Containerfile.dev', '/x/.gitconfig', '/x/out.svg']) {
      expect(getFileTypeConfig(file(path)).type).toBe('text')
    }
  })

  it('leaves genuinely unknown extensions unsupported', () => {
    expect(getFileTypeConfig(file('/x/blob.exe')).type).toBe('unsupported')
    expect(getFileTypeConfig(file('/x/archive.tar.gz')).type).toBe('unsupported')
  })
})

it.each(['docx', 'doc', 'odt'])('only offers read-only preview for %s', (ext) => {
  const cfg = getFileTypeConfig({ ...file(`/tmp/DRAFT.${ext.toUpperCase()}`), verifiedText: true })
  expect(cfg).toEqual({ type: 'office', defaultMode: 'preview', supportedModes: ['preview'] })
  expect(isTextfileType(cfg)).toBe(false)
  expect(OPEN_DIALOG_EXTENSIONS).toContain(ext)
})
