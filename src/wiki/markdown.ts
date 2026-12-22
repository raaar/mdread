import type { Blockquote, Nodes, Paragraph, Parents, PhrasingContent, Root, RootContent } from 'mdast'
import { defaultUrlTransform } from 'react-markdown'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parse as parseYaml } from 'yaml'
import type { NoteInfo } from '../store/store'
import { fold, withoutFrontmatter } from './text'

/**
 * Obsidian syntax is turned into ordinary links and images with private URL schemes:
 * `wiki:<target>` for wikilinks and embeds, `tag:<name>` for tags.
 */
const WIKI = 'wiki:'
const TAG = 'tag:'

/** Notes may contain a stray % that is not valid URL encoding. */
function decode(text: string) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export function readUrl(url = ''): { kind: 'wiki' | 'tag'; value: string } | { kind: 'other'; value: string } {
  if (url.startsWith(WIKI)) return { kind: 'wiki', value: decode(url.slice(WIKI.length)) }
  if (url.startsWith(TAG)) return { kind: 'tag', value: decode(url.slice(TAG.length)) }
  return { kind: 'other', value: url }
}

/** An empty result means that the link must not be followed. */
export const safeUrl = (url: string) => (/^(wiki|tag|tel):/i.test(url) ? url : defaultUrlTransform(url))

/** Compares headings the way Obsidian and heading anchors do: `Foo: Bar`, `Foo Bar` and `foo-bar` are the same. */
export const headingKey = (text: string) => fold(text).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')

/** Removes %%comments%%, which may span paragraphs. Code is matched first, so that it stays as it is. */
const withoutComments = (text: string) =>
  text.includes('%%')
    ? text.replace(/(^(```|~~~)[\s\S]*?^\2|`[^`\n]+`)|%%[\s\S]*?%%/gm, (_, code?: string) => code ?? '')
    : text

/** Splits `Note#Heading` into its parts. */
export function splitTarget(target: string): { name: string; heading?: string } {
  const [name = '', ...heading] = target.split('#')
  return { name: name.trim(), heading: heading.at(-1)?.trim() || undefined }
}

const INLINE =
  /(?<embed>!?)\[\[(?<target>[^[\]|\n]+)(?:\|(?<alias>[^\]\n]*))?\]\]|(?<=^|[\s(])#(?<tag>[\p{L}\p{N}\p{M}\p{Emoji_Presentation}_/-]+)|==(?<mark>[^=\n]+)==|(?<newline>\n)/gu

function inlineNode(groups: Record<string, string | undefined>, raw: string): PhrasingContent | undefined {
  const { embed, target, alias, tag, mark, newline } = groups
  if (target !== undefined) {
    const url = WIKI + encodeURIComponent(target.trim())
    if (embed) return { type: 'image', url, alt: alias?.trim() ?? '' }
    const label = alias?.trim() || target.trim().replace(/^#/, '').replaceAll('#', ' > ')
    return { type: 'link', url, children: [{ type: 'text', value: label }] }
  }
  if (tag !== undefined) {
    const name = tag.replace(/\/+$/, '')
    if (!name || /^\d+$/.test(name)) return { type: 'text', value: raw }
    return { type: 'link', url: TAG + encodeURIComponent(name), children: [{ type: 'text', value: raw }] }
  }
  if (mark !== undefined) return { type: 'emphasis', data: { hName: 'mark' }, children: [{ type: 'text', value: mark }] }
  return newline ? { type: 'break' } : undefined
}

function expandText(value: string): PhrasingContent[] {
  const nodes: PhrasingContent[] = []
  let end = 0
  for (const match of value.matchAll(INLINE)) {
    if (match.index > end) nodes.push({ type: 'text', value: value.slice(end, match.index) })
    const node = inlineNode(match.groups!, match[0])
    if (node) nodes.push(node)
    end = match.index + match[0].length
  }
  if (end < value.length) nodes.push({ type: 'text', value: value.slice(end) })
  return nodes
}

const isEmbed = (node: Nodes) => node.type === 'image' && node.url.startsWith(WIKI)

function transformCallout(quote: Blockquote) {
  const [first, ...rest] = quote.children
  const start = first?.type === 'paragraph' ? first.children[0] : undefined
  if (first?.type !== 'paragraph' || start?.type !== 'text') return
  const match = /^\[!([\w-]+)\]([+-]?)[ \t]*/.exec(start.value)
  if (!match) return
  const [marker, type = '', fold] = match

  // The title is the rest of the first line; everything after the line break is the body.
  const title: PhrasingContent[] = []
  const body: PhrasingContent[] = []
  let inBody = false
  for (const node of [{ ...start, value: start.value.slice(marker.length) }, ...first.children.slice(1)]) {
    const newline = !inBody && node.type === 'text' ? node.value.indexOf('\n') : -1
    if (node.type === 'text' && newline >= 0) {
      title.push({ type: 'text', value: node.value.slice(0, newline) })
      body.push({ type: 'text', value: node.value.slice(newline + 1) })
      inBody = true
    } else (inBody ? body : title).push(node)
  }
  const empty = title.every((node) => node.type === 'text' && !node.value.trim())
  const name = type.toLowerCase()
  const titleNode: Paragraph = {
    type: 'paragraph',
    data: { hName: fold ? 'summary' : 'p', hProperties: { 'data-callout-title': 'true' } },
    children: empty ? [{ type: 'text', value: name[0]!.toUpperCase() + name.slice(1) }] : title,
  }
  quote.data = {
    hName: fold ? 'details' : 'div',
    hProperties: { 'data-callout': name, ...(fold === '+' && { open: true }) },
  }
  quote.children = [titleNode, ...(body.length ? [{ type: 'paragraph', children: body } as Paragraph] : []), ...rest]
}

const FLOW_PARENTS = ['root', 'blockquote', 'listItem', 'footnoteDefinition']

/** HTML is never rendered, but its text must not silently disappear. */
function expandHtml(html: string, parent: Parents): RootContent[] {
  if (/^<br\s*\/?>$/i.test(html)) return [{ type: 'break' }]
  const text = html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<\/?[a-z][^>]*>/gi, '')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
  if (!text) return []
  const children = expandText(text)
  return FLOW_PARENTS.includes(parent.type) ? [{ type: 'paragraph', children }] : children
}

function transform(parent: Parents, insideLink = false) {
  parent.children = (parent.children as RootContent[]).flatMap((node): RootContent[] => {
    if (node.type === 'text') return insideLink ? [node] : expandText(node.value)
    if (node.type === 'html') return expandHtml(node.value, parent)
    if (node.type === 'blockquote') transformCallout(node)
    if ('children' in node) transform(node, insideLink || node.type === 'link')
    // An embedded note contains blocks, which HTML does not allow inside <p>.
    if (node.type === 'paragraph' && node.children.some(isEmbed)) node.data = { hName: 'div', ...node.data }
    return [node]
  }) as typeof parent.children
}

const remarkObsidian = () => (tree: Root) => transform(tree)

export const remarkPlugins = [remarkFrontmatter, remarkGfm, remarkObsidian]

const parser = unified().use(remarkParse).use(remarkFrontmatter).use(remarkGfm).use(remarkObsidian)

const asText = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')
const asList = (value: unknown, separator: RegExp) =>
  (Array.isArray(value) ? value.map(asText) : asText(value).split(separator)).filter(Boolean)

function readFrontmatter(root: Root): Record<string, unknown> {
  const node = root.children[0]
  if (node?.type !== 'yaml') return {}
  try {
    const data: unknown = parseYaml(node.value, { logLevel: 'silent' })
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  } catch {
    return {} // Invalid frontmatter must not make the note unreadable.
  }
}

const isExternal = (url: string) => /^([a-z][a-z\d+.-]*:|\/\/)/i.test(url)

/** The file a plain markdown link points to, or undefined for web links and anchors. */
export function localTarget(url: string): string | undefined {
  if (!url || url.startsWith('#') || isExternal(url)) return undefined
  return decode(url)
}

const EMOJI =
  /^(?:\p{RI}{2}|\p{Extended_Pictographic}\p{EMod}?\uFE0F?(?:\u200D\p{Extended_Pictographic}\p{EMod}?\uFE0F?)*)(?=\s)/u

/**
 * The top-level heading of a note, if it is the first heading. Some text may come before it.
 * An emoji in front of it is the note's icon, as in `# 🍝 Carbonara`.
 */
function firstHeading(body: string) {
  const match = /^ {0,3}(?:(#{1,6})[ \t]+(.+?)[ \t#]*(?:\r?\n|$)|```|~~~)/m.exec(body)
  if (match?.[1] !== '#') return undefined
  const icon = EMOJI.exec(match[2]!)?.[0]
  return {
    icon,
    text: match[2]!.slice(icon?.length ?? 0).trim(),
    before: body.slice(0, match.index),
    after: body.slice(match.index + match[0].length),
  }
}

export function parseNote(text: string): NoteInfo {
  const root = parser.runSync(parser.parse(withoutComments(text))) as Root
  const data = readFrontmatter(root)
  const tags = new Set(asList(data.tags ?? data.tag, /[\s,]+/).map((tag) => tag.replace(/^#/, '')))
  const links = new Set<string>()

  const visit = (node: Nodes) => {
    if (node.type === 'link' || node.type === 'image') {
      const url = readUrl(node.url)
      if (url.kind === 'tag') tags.add(url.value)
      const target = url.kind === 'wiki' ? url.value : url.kind === 'other' ? localTarget(url.value) : undefined
      const name = target && splitTarget(target).name
      if (name) links.add(name)
    }
    if ('children' in node) node.children.forEach(visit)
  }
  visit(root)

  return {
    title: asText(data.title) || undefined,
    icon: asText(data.icon) || firstHeading(withoutComments(withoutFrontmatter(text)))?.icon,
    cover: asText(data.cover ?? data.banner) || undefined,
    aliases: asList(data.aliases ?? data.alias, /,/),
    tags: [...tags],
    links: [...links],
  }
}


/** The text to display: without frontmatter, and without a top-level heading that repeats the title. */
export function noteBody(text: string, title: string): string {
  const body = withoutComments(withoutFrontmatter(text))
  const heading = firstHeading(body)
  return heading && fold(heading.text) === fold(title.trim()) ? heading.before + heading.after : body
}

/** The part of a note under a heading, for embeds such as `![[Note#Heading]]`; the whole text if there is none. */
export function sectionOf(text: string, heading: string): string {
  const lines = text.split('\n')
  let start = -1
  let level = 0
  let inCode = false
  for (const [index, line] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode
    const match = inCode ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!match) continue
    if (start < 0) {
      if (headingKey(match[2]!) !== headingKey(heading)) continue
      start = index
      level = match[1]!.length
    } else if (match[1]!.length <= level) return lines.slice(start, index).join('\n')
  }
  return start < 0 ? text : lines.slice(start).join('\n')
}
