// Owner: Bhavaneeth. Single-origin PWA; /api is never cached by the service worker.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/*.png'],
      manifest: {
        name: 'SealVault',
        short_name: 'SealVault',
        start_url: '/',
        display: 'standalone',
        background_color: '#05070b',
        theme_color: '#05070b',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,ico,woff,woff2}'],
        // Keep three.js and the 3D chart chunks out of the precache: they load on demand on the
        // console only (charts fall back to flat bars offline), so phones and centers skip ~0.6 MB.
        globIgnores: [
          '**/assets/three.module-*.js',
          '**/assets/Bars3D-*.js',
          '**/assets/Difficulty3DCanvas-*.js',
          '**/assets/Similarity3DCanvas-*.js',
        ],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
      },
    }),
  ],
  build: {
    // three.js (~540 kB) is its own lazy chunk, loaded only when a 3D chart scrolls into view.
    chunkSizeWarningLimit: 600,
  },
  server: {
    proxy: { '/api': 'http://localhost:8000' },
  },
  test: {
    environment: 'node',
  },
})
