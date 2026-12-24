import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Toaster } from '@/components/ui/toaster';
import './legacy.css';
import { startDomI18n } from '@/lib/domI18n';
import { startTheme } from '@/lib/theme';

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
  document.title = `Next · ${document.title}`;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.textContent = 'NEXT';
  badge.title = 'Next build — tap to reload';
  Object.assign(badge.style, {
    position: 'fixed', right: '8px', bottom: '8px', zIndex: '9999', padding: '4px 8px', borderRadius: '999px',
    border: '1px solid rgba(139,233,193,0.6)', background: 'rgba(11,15,14,0.85)', color: '#8be9c1',
    font: '600 10px ui-monospace, monospace', letterSpacing: '0.04em', opacity: '0.85',
  } as CSSStyleDeclaration);
  badge.addEventListener('click', () => location.reload());
  document.body.appendChild(badge);
  const syncBadge = () => {
    const b = (window as unknown as { __daybookBuild?: string }).__daybookBuild;
    if (b) badge.textContent = `NEXT ${b.slice(0, 7)} ↑`;
    else window.setTimeout(syncBadge, 300);
  };
  syncBadge();
} else if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}
