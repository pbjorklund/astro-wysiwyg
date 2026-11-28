import path from 'node:path';
import mdx from '@astrojs/mdx';
import { defineConfig } from 'astro/config';
import istanbul from 'vite-plugin-istanbul';

const isE2e = process.env.ASTRO_WYSIWYG_E2E === 'true';
const coverage = process.env.VITE_COVERAGE === 'true';
const { default: wysiwyg } = isE2e
  ? await import('astro-wysiwyg')
  : await import('../src/index.ts');

export default defineConfig({
  integrations: [mdx(), wysiwyg({
    saveDelay: 500,
    htmlSources: ['src/data/trusted-policy.html'],
    iframeOrigins: ['self', 'https://data-embed.example.test'],
    contentBindings: {
      'inline-definition': {
        file: 'src/data/inline-component.json',
        fields: [{ label: 'Definition', path: ['definition'], kind: 'text' }],
      },
      'example-embed': {
        file: 'src/data/bound-content.json',
        fields: [
          { label: 'Embed URL', path: ['embed', 'src'], kind: 'iframe-url' },
          { label: 'Accessible title', path: ['embed', 'title'], kind: 'iframe-title' },
        ],
      },
      'example-quote': {
        file: 'src/data/bound-content.json',
        fields: [
          { label: 'Quote', path: ['quote'], kind: 'text' },
          { label: 'Attribution', path: ['attribution'], kind: 'text' },
        ],
      },
      'example-title': {
        file: 'src/data/bound-content.json',
        fields: [{ label: 'Title', path: ['sections', 0, 'title'], kind: 'text' }],
      },
      'example-link': {
        file: 'src/data/bound-content.json',
        fields: [
          { label: 'Link label', path: ['sections', 0, 'label'], kind: 'text' },
          { label: 'Destination', path: ['sections', 0, 'destination'], kind: 'link' },
        ],
      },
      'example-image': {
        file: 'src/data/bound-content.json',
        fields: [
          { label: 'Image', path: ['sections', 0, 'image'], kind: 'media' },
          { label: 'Alt text', path: ['sections', 0, 'alt'], kind: 'text' },
        ],
      },
    },
  })],
  vite: {
    optimizeDeps: {
      exclude: ['astro-wysiwyg', 'astro-wysiwyg/client', 'astro-wysiwyg/toolbar-app'],
    },
    plugins: coverage ? [istanbul({
      cwd: path.resolve('../..'),
      include: ['dist/client.js', 'dist/preferences.js', 'dist/toolbar-app.js'],
      exclude: [],
      requireEnv: false,
    })] : [],
  },
});
