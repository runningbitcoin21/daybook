import path from "node:path";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

function appVersion(): string {
  const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "package.json"), "utf8")) as { version: string };
  const base = pkg.version;
  try {
    const exact = execSync("git describe --tags --exact-match HEAD 2>/dev/null || true", { encoding: "utf8", shell: "/bin/bash" }).trim();
    if (exact === `v${base}`) return base; // stable build on its tag
    const latest = execSync("git describe --tags --abbrev=0", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const n = execSync(`git rev-list --count ${latest}..HEAD`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const sha = execSync("git rev-parse --short=7 HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return `${base}-dev.${n}+${sha}`;
  } catch {
    return base;
  }
}

// https://vitejs.dev/config/
export default defineConfig(() => ({
  define: { __DAYBOOK_VERSION__: JSON.stringify(appVersion()) },
  // Alte gehashte Assets NICHT wegräumen: gecachtes index.html (Browser/SW/
  // Proxy) zeigt sonst nach einem Deploy auf eine 404-CSS → ungestylte Seite.
  build: {
    emptyOutDir: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@lexical')) return 'lexical';
          if (id.includes('nostr-tools') || id.includes('@nostrify') || id.includes('@noble')) return 'nostr';
          if (id.includes('recharts') || id.includes('d3-')) return 'charts';
          if (id.includes('react')) return 'react';
          return undefined;
        },
      },
    },
  },
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    tailwindcss(),
    { name: 'strip-lazy-preload', transformIndexHtml(html) {
      return html.replace(/\s*<link rel="modulepreload"[^>]*\/lexical-[^>]*>/g, '');
    } },
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/{vite,eslint}.config.*',
      '.agents/**',
      'e2e/**',
      'test-results/**',
      'legacy/**',
      'legacy-scripts/**',
    ],
    onConsoleLog(log) {
      return !log.includes("React Router Future Flag Warning");
    },
    env: {
      DEBUG_PRINT_LIMIT: '0', // Suppress DOM output that exceeds AI context windows
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
}));