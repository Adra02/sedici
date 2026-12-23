import { defineConfig } from 'vite';
import {
  APP_NAME, APP_THEME_COLOR,
} from './src/branding';

const escapeXml = (s: string) => s.replace(/[<>&'"]/g, c =>
  ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));

export default defineConfig({
  // Render DSP in Web Worker module (code-splitting con production).
  worker: { format: 'es' },
  test: { exclude: ['**/node_modules/**', 'online/**'], testTimeout: 120000 },
  plugins: [{
    name: 'zeno-branding-html',
    transformIndexHtml(html) {
      const favicon = `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><defs><linearGradient id="s" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".62" stop-color="#8f96a3"/><stop offset="1" stop-color="#f4f5f7"/></linearGradient><linearGradient id="l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b7ff2e"/><stop offset="1" stop-color="#42ff9e"/></linearGradient></defs><rect width="500" height="500" rx="112" fill="#07080a"/><path d="M118 118 H392 L392 176 L205 338 H392 V392 H108 V334 L295 172 H118 Z" fill="url(#s)"/><path d="M92 255 H176 L198 214 L226 300 L252 255 H408" fill="none" stroke="#050505" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><path d="M92 255 H176 L198 214 L226 300 L252 255 H408" fill="none" stroke="url(#l)" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><circle cx="408" cy="255" r="10" fill="#b7ff2e"/></svg>`,
      )}`;
      return html
        .replace(/<title>.*?<\/title>/, `<title>${escapeXml(APP_NAME)}</title>`)
        .replace(/<meta name="theme-color" content="[^"]*">/, `<meta name="theme-color" content="${APP_THEME_COLOR}">`)
        .replace(/<link rel="icon" href="[^"]*">/, `<link rel="icon" href="${favicon}">`);
    },
  }],
});
