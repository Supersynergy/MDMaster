import { isHandoffFile } from './handoff'
import useAppSettingStore from '@/stores/useAppSettingStore'
import type { EditorViewType } from 'rme'
import { getFileExtension, MARKDOWN_EXTENSIONS, type IFile } from './filesys'

export type FileType = 'markdown' | 'image' | 'json' | 'text' | 'rtf' | 'pdf' | 'office' | 'unsupported'

const VIEW_PREVIEW = 'preview' as EditorViewType
const VIEW_WYSIWYG = 'wysiwyg' as EditorViewType
const VIEW_SOURCECODE = 'sourceCode' as EditorViewType

export interface FileTypeConfig {
  type: FileType
  supportedModes: Array<EditorViewType>
  defaultMode: EditorViewType
  exporters?: Array<string>
}

export const isTextfileType = (fileTypeConfig: FileTypeConfig): boolean => {
  return ['markdown', 'json', 'text'].includes(fileTypeConfig.type)
}

// Text/code extensions that open in the source editor. Mirrors the extension
// lists in @codemirror/language-data (kept static so this module stays free of
// CodeMirror imports — it is loaded on the startup path).
const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx',
  'py', 'pyw', 'pyx', 'rs', 'go', 'java', 'c', 'h', 'cpp', 'c++', 'cc', 'cxx',
  'hpp', 'h++', 'hh', 'hxx', 'cs', 'fs', 'rb', 'rbx', 'php', 'php3', 'php4',
  'php5', 'php7', 'phtml', 'swift', 'kt', 'kts', 'scala', 'sc', 'lua', 'pl',
  'pm', 'r', 'jl', 'dart', 'ex', 'exs', 'erl', 'hrl', 'hs', 'clj', 'cljc',
  'cljs', 'edn', 'elm', 'd', 'cr', 'groovy', 'gradle', 'hx', 'ml', 'mli',
  'html', 'htm', 'xhtml', 'svg', 'handlebars', 'hbs', 'xml', 'xsl', 'xsd', 'dtd',
  'css', 'scss', 'sass', 'less', 'gss', 'styl', 'vue', 'liquid', 'j2',
  'jinja', 'jinja2', 'jsonc', 'json5', 'jsonld', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'properties', 'env', 'sh', 'bash', 'zsh', 'ps1',
  'bat', 'cmd', 'sql', 'cql', 'pls', 'prql', 'sparql', 'diff', 'patch',
  'dockerfile', 'cmake', 'mk', 'wat', 'wast', 'tex', 'sty', 'v', 'sv',
  'vhdl', 'vim', 'feature', 'cypher', 'asn', 'asn1', 'e', 'forth',
  'fth', '4th', 'f', 'for', 'f77', 'f90', 'f95', 's', 'cob', 'cpy', 'dylan',
  'dyl', 'factor', 'lisp', 'cl', 'el', 'mrc', 'idl', 'ls', 'nsis', 'nsh',
  'oz', 'pig', 'pas', 'pp', 'sol', 'tcl', 'vbs', 'vb', 'sieve', 'nt', 'brf',
])

// Plain-text extensions with no grammar — still worth a source view.
const PLAIN_TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'mdx', 'log', 'csv', 'tsv', 'asc', 'me', 'nfo', 'out', 'err',
  'lock', 'graphql', 'gql', 'prisma', 'proto', 'thrift', 'rego', 'bicep',
  'tf', 'hcl', 'nomad', 'service', 'desktop', 'po', 'pot', 'rst', 'adoc',
  'org', 'srt', 'vtt', 'ics', 'vcf', 'wkt', 'ndjson', 'jsonl',
])

// Extensionless names / dotfiles that resolve to a language or plain text.
const FILE_NAME_LANGUAGES = new Set([
  'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'cmakelists.txt', 'rakefile',
  'gemfile', 'podfile', 'brewfile', 'vagrantfile', 'justfile', 'procfile',
  '.gitignore', '.dockerignore', '.gitattributes', '.gitmodules', '.gitconfig', '.npmrc',
  '.editorconfig', '.env', '.zshrc', '.bashrc', '.zprofile', '.profile',
  '.prettierrc', '.eslintrc', '.babelrc', 'license', 'licence', 'copying',
  'changelog', 'authors', 'contributors', 'notice', 'readme',
])

const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'ico', 'tif', 'tiff',
])

// Known extensions offered by File ▸ Open; All Files also accepts verified text.
export const OPEN_DIALOG_EXTENSIONS: string[] = [
  ...MARKDOWN_EXTENSIONS, 'json', 'rtf', 'pdf', 'docx', 'doc', 'odt',
  ...IMAGE_EXTENSIONS,
  ...CODE_EXTENSIONS,
  ...PLAIN_TEXT_EXTENSIONS,
]

const textFileType = (): FileTypeConfig => ({
  type: 'text',
  supportedModes: [VIEW_SOURCECODE],
  defaultMode: VIEW_SOURCECODE,
})

export function getFileTypeConfig(file: IFile): FileTypeConfig {
  const fileName = (file.path || file.name || '').split(/[\\/]/).pop()?.toLowerCase() || ''
  const ext = getFileExtension(fileName)
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    const { settingData } = useAppSettingStore.getState()
    return {
      type: 'markdown',
      supportedModes: [VIEW_PREVIEW, VIEW_WYSIWYG, VIEW_SOURCECODE],
      defaultMode: isHandoffFile(fileName) ? VIEW_SOURCECODE : /^readme(?:\.[^.]+)?\./.test(fileName) ? VIEW_PREVIEW : settingData.md_editor_default_mode || VIEW_WYSIWYG,
      exporters: ['Html', 'Image', 'Pdf'],
    }
  }

  switch (ext) {
    case 'json':
      return {
        type: 'json',
        supportedModes: [VIEW_SOURCECODE],
        defaultMode: VIEW_SOURCECODE,
      }
    case 'rtf':
      return {
        type: 'rtf',
        supportedModes: [VIEW_PREVIEW, VIEW_SOURCECODE],
        defaultMode: VIEW_PREVIEW,
      }
    case 'docx':
    case 'doc':
    case 'odt':
      return { type: 'office', supportedModes: [VIEW_PREVIEW], defaultMode: VIEW_PREVIEW }
    case 'pdf':
      return {
        type: 'pdf',
        supportedModes: [VIEW_PREVIEW],
        defaultMode: VIEW_PREVIEW,
      }
  }

  if (IMAGE_EXTENSIONS.has(ext)) {
    return {
      type: 'image',
      supportedModes: [VIEW_PREVIEW],
      defaultMode: VIEW_PREVIEW,
    }
  }

  if (
    CODE_EXTENSIONS.has(ext) ||
    PLAIN_TEXT_EXTENSIONS.has(ext) ||
    FILE_NAME_LANGUAGES.has(fileName) ||
    /^(?:\.env|dockerfile|containerfile)\./.test(fileName) ||
    file.verifiedText
  ) {
    return textFileType()
  }

  return {
    type: 'unsupported',
    supportedModes: [VIEW_SOURCECODE],
    defaultMode: VIEW_SOURCECODE,
  }
}

export function isSupportedMode(config: FileTypeConfig, mode: string): boolean {
  return config.supportedModes.includes(mode as any)
}
