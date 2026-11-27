/// <reference types="vite/client" />

import type { Identity } from '@/lib/crypto';
declare global {
  interface Window {
    __daybookIdentity?: Identity;
    __daybookBuild?: string;
  }
}
