export function normalizeLimit(value: number): number {
  return Math.min(4, Math.max(0, Math.floor(value)))
}
