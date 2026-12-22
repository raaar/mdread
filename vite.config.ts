import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

/** Notes are untrusted content next to a Dropbox token: run only our own code and talk only to Dropbox. */
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build', // The dev server needs inline scripts.
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: [
          "default-src 'self'",
          "connect-src 'self' https://api.dropboxapi.com https://content.dropboxapi.com",
          "img-src 'self' blob: data: https:",
          "style-src 'self' 'unsafe-inline'",
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; '),
      },
    },
  ],
}

/** Set when the site is not served from the top of its domain, e.g. `/mdread` on GitHub Pages. */
const base = `${process.env.BASE_PATH ?? ''}/`

export default defineConfig({
  base,
  plugins: [
    react(),
    contentSecurityPolicy,
    VitePWA({
      registerType: 'autoUpdate',
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png}'], navigateFallback: 'index.html' },
      manifest: {
        name: 'mdread',
        short_name: 'mdread',
        description: 'Read your Dropbox markdown wiki, even offline.',
        display: 'standalone',
        start_url: base,
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  worker: { format: 'es' },
  // The port is part of the redirect URI registered with Dropbox, so it must not drift.
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  test: { environment: 'jsdom', setupFiles: ['src/test-setup.ts'] },
})
