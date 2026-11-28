/** Kurzes Feedback, wo das Gerät es kann (Android/Chrome). */
export function haptic(ms = 10): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* egal */
  }
}
