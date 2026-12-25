import { autoBackupMaybe } from '@/lib/backup/service';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Toaster } from '@/components/ui/toaster';
import './legacy.css';
import { startDomI18n } from '@/lib/domI18n';
import { startTheme } from '@/lib/theme';

if (location.pathname.startsWith('/next')) {
  // Next channel PWA: own manifest/icons (N badge) + title; badge reload below.
  document.title = `Next · ${document.title}`;
  const setLink = (sel: string, href: string) => {
    const el = document.querySelector<HTMLLinkElement>(sel);
    if (el) el.href = href;
  };
  setLink('link[rel="manifest"]', '/next/manifest-next.webmanifest');
  setLink('link[rel="apple-touch-icon"]', '/next/next-icon-180.png?v=2');
  setLink('link[rel="icon"]', '/next/next-icon-192.png?v=2');
}

window.__daybookVersion = __DAYBOOK_VERSION__;

// Auto encrypted backup: on open (after settle), every 5 min while open, and when hidden.
window.setTimeout(() => { void autoBackupMaybe(); }, 45_000);
window.setInterval(() => { void autoBackupMaybe(); }, 5 * 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void autoBackupMaybe(); });

startTheme();
startDomI18n();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <Toaster />
  </React.StrictMode>,
);

// Next channel = same app under /next/ (reload to test fixes; badge shows build + tap to reload).
if (location.pathname.startsWith('/next')) {
  window.setTimeout(() => { document.title = document.title.startsWith('Next · ') ? document.title : `Next · ${document.title}`; }, 0);
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.textContent = 'NEXT';
  badge.title = 'Next build — tap to reload';
  Object.assign(badge.style, {
    position: 'fixed', left: '8px', bottom: '72px', zIndex: '9999', padding: '4px 8px', borderRadius: '999px',
    border: '1px solid rgba(139,233,193,0.6)', background: 'rgba(11,15,14,0.85)', color: '#8be9c1',
    font: '600 10px ui-monospace, monospace', letterSpacing: '0.04em', opacity: '0.85',
  } as CSSStyleDeclaration);
  badge.addEventListener('click', () => location.reload());
  document.body.appendChild(badge);
  const syncBadge = () => {
    const b = (window as unknown as { __daybookBuild?: string }).__daybookBuild;
    if (b) {
      const v = window.__daybookVersion ?? '';
      badge.textContent = `Next v${v.split('+')[0]} ↑`;
      badge.title = `Daybook ${v} · build ${b} — tap to reload`;
    } else window.setTimeout(syncBadge, 300);
  };
  syncBadge();
} else if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}
