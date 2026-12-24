/// <reference types="vite/client" />

import type { Identity } from '@/lib/crypto';

declare global {
  const __DAYBOOK_VERSION__: string;
  interface Window {
    __daybookIdentity?: Identity;
    __daybookBuild?: string;
    __daybookVersion?: string;
  }
}
