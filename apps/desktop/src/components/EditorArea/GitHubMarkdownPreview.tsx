import { getFolderPathFromPath } from '@/helper/filesys'
import { extractFrontmatter, LARGE_MARKDOWN_PREVIEW_CHARS } from '@/helper/largeMarkdown'
import { headingSlug } from '@/helper/link-actions'
import { convertFileSrc } from '@tauri-apps/api/core'
import DOMPurify from 'dompurify'
import { marked, Renderer } from 'marked'
import { useEffect, useMemo, useRef } from 'react'
import styled from 'styled-components'

const WEB_URL = /^(https?:|mailto:)/i
const NON_FILE_URL = /^(data:|blob:|asset:|tauri:)/i
const ALERT_LABELS = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
} as const

export const githubHeadingId = headingSlug

export function requiresSourceSafeEditing(markdown: string): boolean {
  return (
    /^\s*<(?:details|summary|div|table|picture|source|video|kbd|img|br)\b/im.test(markdown) ||
    /^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/m.test(markdown) ||
    /\[\^[^\]]+\]/.test(markdown) ||
    /^\s*- \[X\]/m.test(markdown)
  )
}

export function resolveReadmeAsset(filePath: string | undefined, target: string): string {
  if (!target || WEB_URL.test(target) || NON_FILE_URL.test(target) || target.startsWith('#')) {
    return target
  }
  if (/^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(target) || target.startsWith('/')) return target

  const base = getFolderPathFromPath(filePath) || ''
  const separator = base.includes('\\') ? '\\' : '/'
  const prefix = /^[A-Za-z]:/.exec(base)?.[0] || (base.startsWith(separator) ? separator : '')
  // convertFileSrc expects a filesystem path. Decode only the relative URL,
  // after removing its suffix so that %23 and %3F remain filename characters.
  let relative = target.split(/[?#]/, 1)[0]
  try {
    relative = decodeURIComponent(relative)
  } catch {
    // Like local links, keep literal percent signs in unescaped filenames.
  }
  const parts = `${base}${separator}${relative}`.split(/[\\/]+/)
  const normalized: string[] = []

  for (const part of parts) {
    if (!part || part === '.' || part === prefix) continue
    if (part === '..') normalized.pop()
    else normalized.push(part)
  }

  return `${prefix}${prefix && prefix !== separator ? separator : ''}${normalized.join(separator)}`
}

export function GitHubMarkdownPreview({ content, filePath }: Props) {
  const { frontmatter, body } = useMemo(() => extractFrontmatter(content), [content])

  const html = useMemo(() => {
    const renderer = new Renderer()
    const headingCounts = new Map<string, number>()
    renderer.heading = function ({ depth, tokens }) {
      const innerHtml = this.parser.parseInline(tokens)
      const text = tokens.map((token) => 'text' in token ? token.text : token.raw).join('')
      const baseId = githubHeadingId(text)
      const count = headingCounts.get(baseId) || 0
      headingCounts.set(baseId, count + 1)
      const id = count === 0 ? baseId : `${baseId}-${count}`
      return `<h${depth} id="${id}">${innerHtml}</h${depth}>\n`
    }

    const unsafeHtml = marked.parse(body, { async: false, gfm: true, renderer }) as string
    const cleanHtml = DOMPurify.sanitize(`<div>${unsafeHtml}</div>`, {
      ADD_ATTR: ['align', 'checked', 'disabled', 'target', 'rel'],
      ADD_TAGS: ['details', 'summary', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
      FORBID_ATTR: ['srcdoc'],
    })
    const parsed = new DOMParser().parseFromString(cleanHtml, 'text/html')
    const contentRoot =
      parsed.body.childElementCount === 1 && parsed.body.firstElementChild?.tagName === 'DIV'
        ? parsed.body.firstElementChild
        : parsed.body

    parsed
      .querySelectorAll('script, style, iframe, object, embed, form')
      .forEach((element) => element.remove())
    parsed.querySelectorAll('*').forEach((element) => {
      Array.from(element.attributes).forEach((attribute) => {
        if (attribute.name.startsWith('on') || attribute.name === 'srcdoc') {
          element.removeAttribute(attribute.name)
        }
      })
    })

    parsed.querySelectorAll('blockquote').forEach((blockquote) => {
      const firstParagraph = blockquote.firstElementChild
      if (firstParagraph?.tagName !== 'P') return
      const match = firstParagraph.textContent?.match(
        /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i,
      )
      if (!match) return

      const type = match[1].toLocaleLowerCase() as keyof typeof ALERT_LABELS
      const textNode = Array.from(firstParagraph.childNodes).find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes(match[0].trim()),
      )
      if (textNode) textNode.textContent = textNode.textContent?.replace(match[0], '') || ''

      blockquote.classList.add('markdown-alert', `markdown-alert-${type}`)
      const title = parsed.createElement('p')
      title.className = 'markdown-alert-title'
      title.textContent = ALERT_LABELS[type]
      blockquote.insertBefore(title, firstParagraph)
    })

    parsed.querySelectorAll('img').forEach((image) => {
      const src = image.getAttribute('src') || ''
      const localPath = resolveReadmeAsset(filePath, src)
      if (localPath && !WEB_URL.test(localPath) && !NON_FILE_URL.test(localPath)) {
        image.setAttribute('src', convertFileSrc(localPath))
      }
      image.setAttribute('loading', 'lazy')
    })

    return contentRoot.innerHTML
  }, [body, filePath])

  const rootRef = useRef<HTMLElement>(null)

  // Bare URLs and file paths that exist become real links. Lazy so the Tauri
  // bridge stays out of this chunk and the node test environment. On large
  // documents, defer slightly so initial paint completes before DOM walking.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let cancelled = false
    const run = () => {
      if (cancelled) return
      void import('./previewLinks')
        .then(({ linkifyPreview }) => linkifyPreview(root, filePath, () => cancelled))
        .catch(() => {})
    }
    const timer =
      content.length >= LARGE_MARKDOWN_PREVIEW_CHARS ? window.setTimeout(run, 180) : undefined
    if (timer === undefined) run()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [html, filePath, content.length])

  // Clicks, keyboard activation, hover hints and menus come from the
  // document-level link hook (useLinkInteractions): a plain click opens here
  // because the preview is read-only.
  return (
    <PreviewSurface ref={rootRef} data-testid='github-markdown-preview' data-mdviewy-links=''>
      {frontmatter.length > 0 && (
        <FrontmatterBar data-testid='preview-frontmatter'>
          {frontmatter.map((entry) => (
            <FrontmatterItem key={entry.key}>
              <span className='fm-key'>{entry.key}</span>
              <span className='fm-val'>{entry.value}</span>
            </FrontmatterItem>
          ))}
        </FrontmatterBar>
      )}
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </PreviewSurface>
  )
}

type Props = {
  content: string
  filePath?: string
}

const FrontmatterBar = styled.dl`
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin: 0 0 20px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid ${({ theme }) => theme.borderColor};
  background: rgba(127, 127, 127, 0.06);
  font-size: 0.82rem;
`

const FrontmatterItem = styled.div`
  display: inline-flex;
  align-items: baseline;
  gap: 6px;

  .fm-key {
    opacity: 0.65;
    font-weight: 600;
    text-transform: lowercase;
  }

  .fm-val {
    opacity: 0.92;
  }
`

const PreviewSurface = styled.article`
  width: 100%;
  min-width: 0;
  padding: 8px 0 64px;
  overflow-wrap: anywhere;

  mark[data-mdviewy-find] {
    background: rgba(250, 204, 21, 0.35);
    color: inherit;
    border-radius: 3px;
    padding: 0 1px;
  }

  mark[data-mdviewy-find-active='true'] {
    background: rgba(249, 115, 22, 0.85);
    color: #fff;
    box-shadow: 0 0 0 1px rgba(249, 115, 22, 0.9);
  }

  a {
    color: ${({ theme }) => theme.accentColor};
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 0.16em;
    cursor: pointer;
    /* A link that wraps keeps its whole text clickable and underlined. */
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }

  a:hover {
    text-decoration-thickness: 2px;
  }

  a:focus-visible {
    outline: 2px solid ${({ theme }) => theme.accentColor};
    outline-offset: 2px;
    border-radius: 3px;
  }

  input[type='checkbox'] {
    margin-right: 0.45em;
  }

  details {
    margin: 0.75em 0;
    padding: 0.65em 0.85em;
    border: 1px solid ${({ theme }) => theme.borderColor};
    border-radius: 8px;
  }

  summary {
    cursor: pointer;
    font-weight: 600;
  }

  .markdown-alert {
    --alert-color: #0969da;
    margin: 1em 0;
    padding: 0.25em 1em;
    border-left: 4px solid var(--alert-color);
    color: inherit;
  }

  .markdown-alert-title {
    margin: 0.25em 0;
    color: var(--alert-color);
    font-weight: 600;
  }

  .markdown-alert-tip { --alert-color: #1a7f37; }
  .markdown-alert-important { --alert-color: #8250df; }
  .markdown-alert-warning { --alert-color: #9a6700; }
  .markdown-alert-caution { --alert-color: #cf222e; }
`
