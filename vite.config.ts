import basicSsl from '@vitejs/plugin-basic-ssl';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = 'http://localhost:3001';

export default defineConfig({
  root: 'client',
  plugins: [react(), tailwindcss(), ...(process.env.HTTPS === '1' ? [basicSsl()] : [])],
  server: {
    host: true,
    port: 5173,
    fs: { allow: ['..'] },
    proxy: {
      '/socket.io': { target: api, ws: true },
      '/api': api,
    },
  },
  preview: { host: true },
  build: { outDir: 'dist', emptyOutDir: true },
});
