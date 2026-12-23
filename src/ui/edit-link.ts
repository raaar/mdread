/** Opens a new Claude Code session, in the Claude app when installed, with a request to edit the note ready to complete. */
export function editLink(path: string): string {
  const prompt = `Use my notes-wiki skill to edit the note "${path}" in Dropbox. Change: `
  return `https://claude.ai/code/new?q=${encodeURIComponent(prompt)}`
}
