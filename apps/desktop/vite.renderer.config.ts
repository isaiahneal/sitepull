import path from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const INLINE_REACT_REFRESH_PREAMBLE =
  /<script type="module">\s*import \{ injectIntoGlobalHook \} from "[^"]*@react-refresh";[\s\S]*?<\/script>\s*/;

/**
 * The renderer runs under a CSP without 'unsafe-inline', in development too.
 * @vitejs/plugin-react still injects its Fast Refresh preamble as an inline
 * script, which that CSP blocks; src/renderer/index.tsx loads the same preamble
 * from `@vitejs/plugin-react/preamble` instead. Drop the blocked inline copy so
 * the dev server does not log a CSP violation on every load.
 */
function dropInlineReactRefreshPreamble(): Plugin {
  return {
    name: 'sitepull:drop-inline-react-refresh-preamble',
    apply: 'serve',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => html.replace(INLINE_REACT_REFRESH_PREAMBLE, ''),
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss(), dropInlineReactRefreshPreamble()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    preserveSymlinks: false,
  },
  build: {
    emptyOutDir: true,
    outDir: path.resolve(import.meta.dirname, '.vite/renderer/main_window'),
  },
});
