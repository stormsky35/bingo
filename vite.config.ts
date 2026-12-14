import basicSsl from '@vitejs/plugin-basic-ssl';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const api = 'http://localhost:3001';
/** No HTML único não há arquivos ao lado: ícone vira data URI, sem manifest. */
function inlineHead(): Plugin {
  const svg = readFileSync('client/public/icon.svg', 'utf8');
  const icon = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  return {
    name: 'inline-head',
    transformIndexHtml: (html) =>
      html
        .replace(/\s*<link rel="manifest"[^>]*>/, '')
        .replace(/href="\/icon\.svg"/, `href="${icon}"`)
        .replace(/href="\/icon-192\.png"/, `href="${icon}"`),
  };
}

// `vite build --mode single` gera um único bingo.html (versão P2P, sem servidor).
export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    root: 'client',
    define: single ? { 'import.meta.env.VITE_P2P': JSON.stringify('1') } : {},
    plugins: [
      react(),
      tailwindcss(),
      ...(single ? [viteSingleFile(), inlineHead()] : []),
      ...(process.env.HTTPS === '1' ? [basicSsl()] : []),
    ],
    publicDir: single ? false : 'public',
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
    build: single
      ? { outDir: '../dist-single', emptyOutDir: true }
      : { outDir: 'dist', emptyOutDir: true },
  };
});
