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
        name: 'GHOST PAPER',
        short_name: 'GHOST PAPER',
        start_url: '/',
        display: 'standalone',
        background_color: '#07090c',
        theme_color: '#07090c',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,ico,woff,woff2}'],
        // Keep the HQ-only three.js chart chunk out of the phone/center precache (flat chart fallback offline).
        globIgnores: ['**/assets/Bars3D-*.js'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
      },
    }),
  ],
  build: {
    // The only chunk past 500 kB is the lazy three.js chart (about 136 kB gzipped), loaded on the HQ console only.
    chunkSizeWarningLimit: 600,
  },
  server: {
    proxy: { '/api': 'http://localhost:8000' },
  },
  test: {
    environment: 'node',
  },
})
