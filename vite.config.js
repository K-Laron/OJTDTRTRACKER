import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    // Modern syntax passes through untranspiled; targets every browser
    // that supports modules/fetch/EventSource, which this app requires.
    target: 'esnext',
  },
  worker: {
    // ES workers: the export worker imports code-split chunks (jsPDF/XLSX),
    // which the default IIFE worker format cannot emit.
    format: 'es',
  },
  server: {
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET || 'http://localhost:5000',
        changeOrigin: true,
      }
    }
  }
})
