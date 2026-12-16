/** Höhe der Bildschirmtastatur, die das Layoutfenster verdeckt (0 = aus). */
export function keyboardCovered(
  innerHeight: number,
  viewport: { height: number; offsetTop: number },
  threshold = 120,
): number {
  const covered = Math.round(innerHeight - viewport.height - viewport.offsetTop);
  return covered > threshold ? covered : 0;
}
