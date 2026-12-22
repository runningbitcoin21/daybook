const FLAG = 'daybook:onboarded';
export function onboardingDone(): boolean {
  try { return localStorage.getItem(FLAG) === '1'; } catch { return false; }
}
export function closeOnboarding(): void {
  try { localStorage.setItem(FLAG, '1'); } catch { /* ignore */ }
}
