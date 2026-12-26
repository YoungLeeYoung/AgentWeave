export function net(lines) {
  return lines.reduce((sum, cents) => sum + cents, 0)
}
