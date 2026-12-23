/** Where Dropbox keeps this app's folder. With app-folder access, the paths mdread sees start below it. */
const APP_FOLDER = '/Apps/mdread'

/** Opens a new Claude Code session, in the Claude app when installed, with a request to edit the note ready to complete. */
export function editLink(path: string): string {
  const inAppFolder = path.toLowerCase().startsWith(`${APP_FOLDER.toLowerCase()}/`)
  const fullPath = inAppFolder ? path : APP_FOLDER + path
  const prompt = `Use my notes-wiki skill to edit the note "${fullPath}" in Dropbox. Change: `
  return `https://claude.ai/code/new?q=${encodeURIComponent(prompt)}`
}
