import preact from '@astrojs/preact';
import react from '@astrojs/react';
import solid from '@astrojs/solid-js';
import svelte from '@astrojs/svelte';
import { defineConfig } from 'astro/config';

export default defineConfig({
  integrations: [
    react({ include: ['**/react.jsx'] }),
    preact({ include: ['**/preact.jsx'] }),
    solid({ include: ['**/solid.jsx'] }),
    svelte()
  ]
});
