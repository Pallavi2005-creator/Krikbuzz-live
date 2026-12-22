import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the API and WebSocket run on :8080; Vite proxies them so the app uses one origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8080', ws: true },
    },
  },
});
