import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.daybook',
  appName: 'Daybook',
  webDir: 'dist',
  backgroundColor: '#0b0f0e',
  android: {
    backgroundColor: '#0b0f0e',
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
