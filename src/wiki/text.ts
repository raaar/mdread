// Used by the search worker: import nothing here that needs a page, such as the markdown parser.

/** Ignores case and accents. Keeps the length of NFC text, so positions stay valid in the original. */
export const fold = (text: string) =>
  text
    .normalize('NFC')
    .replace(/[^\x00-\x7f]/gu, (char) => {
      const plain = char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      return plain.length === char.length ? plain : char
    })
    .toLowerCase()

const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(\r?\n|$)/

export const withoutFrontmatter = (text: string) => text.replace(FRONTMATTER, '')
