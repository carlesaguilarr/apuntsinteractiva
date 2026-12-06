import { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize'
import { slugify } from '../services/vaultService'

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

const EXTRA_HTML_TAGS = [
  'abbr',
  'article',
  'aside',
  'caption',
  'col',
  'colgroup',
  'figcaption',
  'figure',
  'footer',
  'header',
  'label',
  'main',
  'mark',
  'nav',
  'small',
  'time',
  'u',
  'wbr',
]

const ALLOWED_STYLE_PROPERTIES = new Set([
  'align-content',
  'align-items',
  'align-self',
  'aspect-ratio',
  'background',
  'background-color',
  'border',
  'border-bottom',
  'border-bottom-color',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'border-bottom-style',
  'border-bottom-width',
  'border-collapse',
  'border-color',
  'border-left',
  'border-left-color',
  'border-left-style',
  'border-left-width',
  'border-radius',
  'border-right',
  'border-right-color',
  'border-right-style',
  'border-right-width',
  'border-style',
  'border-top',
  'border-top-color',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-top-style',
  'border-top-width',
  'border-width',
  'box-shadow',
  'box-sizing',
  'color',
  'column-gap',
  'columns',
  'display',
  'flex',
  'flex-basis',
  'flex-direction',
  'flex-flow',
  'flex-grow',
  'flex-shrink',
  'flex-wrap',
  'font-family',
  'font-size',
  'font-style',
  'font-variant-numeric',
  'font-weight',
  'gap',
  'grid',
  'grid-area',
  'grid-auto-columns',
  'grid-auto-flow',
  'grid-auto-rows',
  'grid-column',
  'grid-column-end',
  'grid-column-start',
  'grid-row',
  'grid-row-end',
  'grid-row-start',
  'grid-template',
  'grid-template-areas',
  'grid-template-columns',
  'grid-template-rows',
  'height',
  'justify-content',
  'justify-items',
  'justify-self',
  'letter-spacing',
  'line-height',
  'list-style',
  'list-style-type',
  'margin',
  'margin-block',
  'margin-bottom',
  'margin-inline',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-height',
  'max-width',
  'min-height',
  'min-width',
  'object-fit',
  'opacity',
  'order',
  'outline',
  'overflow',
  'overflow-x',
  'overflow-y',
  'padding',
  'padding-block',
  'padding-bottom',
  'padding-inline',
  'padding-left',
  'padding-right',
  'padding-top',
  'place-content',
  'place-items',
  'place-self',
  'row-gap',
  'text-align',
  'text-decoration',
  'text-transform',
  'vertical-align',
  'white-space',
  'width',
  'word-break',
])

const DANGEROUS_STYLE_VALUE_RE =
  /(?:url\s*\(|expression\s*\(|@import|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding)/i

export function sanitizeInlineStyle(rawStyle: string): string {
  const safeDeclarations: string[] = []

  for (const part of rawStyle.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue

    const colonIdx = trimmed.indexOf(':')
    if (colonIdx === -1) continue

    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase()
    const value = trimmed.slice(colonIdx + 1).trim()
    if (!prop || !value) continue

    if (!ALLOWED_STYLE_PROPERTIES.has(prop)) continue
    if (DANGEROUS_STYLE_VALUE_RE.test(value)) continue
    // Evitem position fixed/sticky/absolute o valors amb comentaris ofuscats
    if (value.includes('/*') || value.includes('*/')) continue

    safeDeclarations.push(`${prop}: ${value}`)
  }

  return safeDeclarations.join('; ')
}

function sanitizeStyleTree(node: HastNode): void {
  if (node.type === 'element' && node.properties && typeof node.properties.style === 'string') {
    const cleaned = sanitizeInlineStyle(node.properties.style)
    if (cleaned) {
      node.properties.style = cleaned
    } else {
      delete node.properties.style
    }
  }

  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      sanitizeStyleTree(child)
    }
  }
}

export function rehypeSanitizeStyle() {
  return (tree: HastNode) => {
    sanitizeStyleTree(tree)
  }
}

function extractHastText(node: HastNode): string {
  if (node.type === 'text' && typeof node.value === 'string') return node.value
  if (Array.isArray(node.children)) {
    return node.children.map(extractHastText).join('')
  }
  return ''
}

export function rehypeHeadingIds() {
  return (tree: HastNode) => {
    const usedIds = new Map<string, number>()

    const walk = (node: HastNode) => {
      if (
        node.type === 'element' &&
        (node.tagName === 'h1' || node.tagName === 'h2' || node.tagName === 'h3')
      ) {
        const plain = extractHastText(node).replace(/\s+/g, ' ').trim()
        const base = slugify(plain) || 'seccio'
        const count = usedIds.get(base) ?? 0
        usedIds.set(base, count + 1)
        const id = count === 0 ? base : `${base}-${count + 1}`
        node.properties = { ...(node.properties ?? {}), id }
        return
      }

      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          walk(child)
        }
      }
    }

    walk(tree)
  }
}

const baseAttributes: NonNullable<SanitizeSchema['attributes']> = Object.fromEntries(
  Object.entries(defaultSchema.attributes ?? {}).map(([tag, attrs]) => [
    tag,
    (attrs ?? []).filter((entry) => {
      if (Array.isArray(entry) && entry[0] === 'className') return false
      return true
    }),
  ]),
)

export const SAFE_HTML_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  tagNames: Array.from(new Set([...(defaultSchema.tagNames ?? []), ...EXTRA_HTML_TAGS])),
  attributes: {
    ...baseAttributes,
    '*': [
      ...(baseAttributes['*'] ?? []),
      'ariaDescribedBy',
      'ariaHidden',
      'ariaLabel',
      'ariaLabelledBy',
      'className',
      'data*',
      'role',
      'style',
    ],
    input: [['type', 'checkbox'], 'checked', 'disabled'],
  },
  required: {
    ...(defaultSchema.required ?? {}),
    input: { type: 'checkbox' },
  },
}
