import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { describe, expect, test } from 'vitest'
import { noteBody, parseNote, remarkPlugins, safeUrl, sectionOf } from './markdown'

const html = (text: string) =>
  renderToStaticMarkup(
    <Markdown remarkPlugins={remarkPlugins} urlTransform={safeUrl} skipHtml>
      {text}
    </Markdown>,
  )

describe('reading note details', () => {
  test('reads frontmatter in its common spellings', () => {
    const note = parseNote('---\ntitle: My note\nicon: 🌱\ncover: "[[c.png]]"\naliases: One\ntags: [a, "#b/c"]\n---\nx')
    expect(note).toMatchObject({ title: 'My note', icon: '🌱', cover: '[[c.png]]', aliases: ['One'], tags: ['a', 'b/c'] })
    expect(parseNote('---\ntags: a, b c\nalias:\n  - X\n  - 2024\n---\n')).toMatchObject({ tags: ['a', 'b', 'c'], aliases: ['X', '2024'] })
  })

  test('takes the icon from the first heading, unless the frontmatter has one', () => {
    expect(parseNote('---\ntitle: Carbonara\n---\n\n# 🍝 Carbonara\ntext').icon).toBe('🍝')
    expect(parseNote('# ❤️‍🔥 Hot').icon).toBe('❤️‍🔥')
    expect(parseNote('# 🇪🇸 Spain').icon).toBe('🇪🇸')
    expect(parseNote('---\nicon: 🌱\n---\n# 🍝 Carbonara').icon).toBe('🌱')
    expect(parseNote('# 2 eggs').icon).toBeUndefined()
    expect(parseNote('_Derived from: [A](a.md)_\n\n# 🌅 Waking').icon).toBe('🌅')
    expect(parseNote('## Part\n\n# 🍝 Later').icon).toBeUndefined()
    expect(parseNote('```\n# 🍝 code\n```').icon).toBeUndefined()
  })

  test('survives broken or unusual frontmatter', () => {
    expect(parseNote('---\ntitle: [oops\n---\n#ok').tags).toEqual(['ok'])
    expect(parseNote('---\njust text\n---\n#ok').tags).toEqual(['ok'])
  })

  test('finds inline tags but not in code, links, headings or numbers', () => {
    const text = '#one and (#two/three), été #café\n\n`#no` [#no](x) https://x.y/#no a#no #123\n\n# Heading\n\n```\n#no\n```'
    expect(parseNote(text).tags).toEqual(['one', 'two/three', 'café'])
  })

  test('collects link targets from wikilinks, embeds and markdown links', () => {
    const text = '[[A]] [[dir/B#Head|b]] ![[pic.png|100]] ![[C]] [d](My%20D.md) [web](https://x.y) `[[no]]` [[#Here]]'
    expect(parseNote(text).links).toEqual(['A', 'dir/B', 'pic.png', 'C', 'My D.md'])
  })
})

describe('rendering', () => {
  test('wikilinks keep the target and show the alias', () => {
    expect(html('[[Note#Part|see this]]')).toBe('<p><a href="wiki:Note%23Part">see this</a></p>')
    expect(html('[[Note#Part]]')).toBe('<p><a href="wiki:Note%23Part">Note &gt; Part</a></p>')
  })

  test('wikilinks with an escaped pipe work inside tables', () => {
    expect(html('| a |\n| - |\n| [[N\\|x]] |')).toContain('<td><a href="wiki:N">x</a></td>')
  })

  test('embeds become images inside a block that may hold other blocks', () => {
    expect(html('![[pic.png|120]]')).toContain('<div><img src="wiki:pic.png" alt="120"/></div>')
  })

  test('tags link to their page', () => {
    expect(html('a #x/y.')).toBe('<p>a <a href="tag:x%2Fy">#x/y</a>.</p>')
  })

  test('single line breaks are kept, as in Obsidian', () => {
    expect(html('a\nb')).toBe('<p>a<br/>\nb</p>')
  })

  test('callouts get a type, title and body', () => {
    expect(html('> [!warning] Be *careful*\n> now')).toBe(
      '<div data-callout="warning">\n<p data-callout-title="true">Be <em>careful</em></p>\n<p>now</p>\n</div>',
    )
    expect(html('> [!tip]\n> body')).toContain('<p data-callout-title="true">Tip</p>')
  })

  test('foldable callouts become toggles', () => {
    expect(html('> [!note]- More\n> x')).toContain('<details data-callout="note">\n<summary data-callout-title="true">More</summary>')
    expect(html('> [!note]+ More\n> x')).toContain('<details data-callout="note" open="">')
  })

  test('highlights are marked and comments hidden', () => {
    expect(html(noteBody('a ==b== c%%secret%%', 'T'))).toBe('<p>a <mark>b</mark> c</p>')
  })

  test('scripts and unsafe links are dropped', () => {
    expect(html('<script>alert(1)</script>\n\n[x](javascript:alert(1))')).not.toMatch(/script/)
  })
})

test('the body leaves out frontmatter and a heading that repeats the title', () => {
  expect(noteBody('---\na: 1\n---\n\n# My Note\ntext', 'My note').trim()).toBe('text')
  expect(noteBody('# 🍝 My Note\ntext', 'My note').trim()).toBe('text')
  expect(noteBody('_Intro_\n\n# 🌅 My Note\ntext', 'My note')).toBe('_Intro_\n\ntext')
  expect(noteBody('# Other\ntext', 'My note')).toBe('# Other\ntext')
})

test('a section runs to the next heading of the same level, ignoring code', () => {
  const text = '# A\na\n## B\nb\n```\n# code\n```\n### C\nc\n## D\nd'
  expect(sectionOf(text, 'b')).toBe('## B\nb\n```\n# code\n```\n### C\nc')
  expect(sectionOf(text, 'nope')).toBe(text)
})

describe('content that must not get lost', () => {
  test('the text inside HTML is shown without its tags', () => {
    expect(html('<div>Important [[N]]</div>')).toBe('<p>Important <a href="wiki:N">N</a></p>')
    expect(html('a <u>b</u> <!-- c -->')).toBe('<p>a b </p>')
  })

  test('empty frontmatter does not swallow the note', () => {
    expect(noteBody('---\n---\nkeep\n\n---\nrest', 'T')).toBe('keep\n\n---\nrest')
  })

  test('comments may span paragraphs, but not start in code', () => {
    expect(noteBody('a %%x\n\ny%% b `%%` c `%%`', 'T')).toBe('a  b `%%` c `%%`')
    expect(parseNote('%%\n\n#hidden\n\n%%').tags).toEqual([])
  })

  test('sections are found the way Obsidian writes heading links', () => {
    expect(sectionOf('# A\n## Foo: Bar\nx', 'Foo Bar')).toBe('## Foo: Bar\nx')
  })
})
