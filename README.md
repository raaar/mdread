<img src="public/icon.svg" alt="mdread logo" width="120">

# mdread

Your markdown notes, in your pocket. mdread is a read-only, offline reader for an Obsidian-style wiki stored in Dropbox, with a clean, Notion-like look made for the phone.

- Browse folders as pages, with an emoji for each note
- Follow links, backlinks and tags
- Get back to your recent notes in one tap
- Search every note, even offline
- Tap ✎ on a note to ask Claude to edit it

**[Open mdread](https://raaar.github.io/mdread/)**

It is a static web app without a backend. You sign in on Dropbox's own page, choose a folder, and the notes are copied to your device. mdread itself never writes to Dropbox.

## Set up

1. Create an app in the [Dropbox App Console](https://www.dropbox.com/developers/apps) with **Scoped access** and **App folder**. mdread can then only read that one folder, `Apps/<your app>`, so keep your notes there. (**Full Dropbox** also works, and lets you choose any folder.)
2. Under **Permissions**, enable `files.metadata.read` and `files.content.read`.
3. Under **Settings**, add the redirect URI `http://localhost:5173/auth/callback`. For a hosted copy, also add `https://<your-host>/auth/callback`.
4. Copy `.env.example` to `.env.local` and fill in the **app key**. The app secret is not needed.
5. Run `pnpm install`, then `pnpm dev`, and open http://localhost:5173.

The app key is a public identifier and is visible in the built site. The access token can only read what the Dropbox app has access to; it is stored only in your browser.

## Edit with Claude

The ✎ button on a note opens a new [Claude Code](https://claude.ai/code) session with the note's path filled in. Add what to change and send it. Claude makes the edit through its own Dropbox connector, and mdread picks it up the next time it syncs, which includes every time you return to it.

The request is set in [`edit-link.ts`](src/ui/edit-link.ts). It names a personal `notes-wiki` skill, which tells Claude where the notes are in Dropbox. With app-folder access, the path starts below the app's folder.

## Commands

| Command | Does |
| --- | --- |
| `pnpm dev` | Runs the app for development (without offline support) |
| `pnpm build` then `pnpm preview` | Builds and serves the real app, including offline support |
| `pnpm test` | Runs the tests |

## Deploy to GitHub Pages

Every push to `main` tests, builds and publishes the site with [this workflow](.github/workflows/deploy.yml). In your own copy of the repo:

1. Under **Settings → Secrets and variables → Actions**, add a repository secret `VITE_DROPBOX_APP_KEY` with your app key.
2. Under **Settings → Pages**, set the source to **GitHub Actions**.
3. In the Dropbox App Console, add the redirect URI `https://<user>.github.io/<repo>/auth/callback`.

To serve the site from a subfolder elsewhere, set `BASE_PATH` when building, for example `BASE_PATH=/mdread pnpm build`.

## On an iPhone

Offline support and sign-in need HTTPS, so host the `dist` folder on any static host that serves `index.html` for unknown paths. Open it in Safari, choose **Add to Home Screen**, and sign in from inside the installed app.
