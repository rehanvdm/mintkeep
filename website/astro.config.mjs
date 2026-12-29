// @ts-check
import starlight from '@astrojs/starlight';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

export default defineConfig({
  // The canonical links, the share image and the sitemap need it.
  site: 'https://mintkeep.dev',
  integrations: [
    vue(),
    // The docs live at /docs/ (src/content/docs/docs/). The home page stays src/pages/index.astro.
    starlight({
      title: 'MintKeep',
      logo: { src: './src/assets/shield.png' },
      favicon: '/favicon.png',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/rehanvdm/mintkeep' }],
      // The docs' share image. The other pages have it in Layout.astro.
      head: [{ tag: 'meta', attrs: { property: 'og:image', content: 'https://mintkeep.dev/og.png' } }],
      customCss: ['./src/styles/docs.css'],
      // The website is dark only.
      components: { ThemeProvider: './src/components/docs/DarkTheme.astro', ThemeSelect: './src/components/docs/Empty.astro' },
      sidebar: [
        { label: 'Overview', link: '/docs/overview/' },
        { label: 'Getting credentials', link: '/docs/getting-credentials/' },
        { label: 'Security', link: '/docs/security/' },
        { label: 'Agents', link: '/docs/agents/' },
        { label: 'CLI tools', link: '/docs/cli-tools/' },
        { label: 'CLI and MCP reference', link: '/docs/cli-and-mcp/' },
        { label: 'Import and leave', link: '/docs/compare-and-move/' },
        { label: 'FAQ', link: '/docs/faq/' },
      ],
    }),
  ],
  redirects: { '/docs': '/docs/overview/' },
  devToolbar: { enabled: false },
  // The demos import the app's mock types and the video's story from the repo root.
  vite: { plugins: [tailwindcss()], server: { fs: { allow: ['..'] } } },
});
