// The renderer CSP forbids inline scripts, so React Fast Refresh cannot rely on
// the inline preamble that @vitejs/plugin-react injects into index.html. Load
// the plugin's preamble module first instead. It is empty in production builds.
import '@vitejs/plugin-react/preamble';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Sitepull renderer root is missing.');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
