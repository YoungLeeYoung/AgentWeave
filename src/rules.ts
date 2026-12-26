// Static fixtures. Only the host chooses the expression used to render score.mjs.
export const rules = [
  { name: 'classic', task: '每次接星加 10 分', expression: 'points + 10' },
  { name: 'cap', task: '每次加 10 分，最高 50 分', expression: 'Math.min(50, points + 10)' },
  {
    name: 'bonus',
    task: '每次加 10 分，已有 30 分时改加 20 分',
    expression: 'points + (points >= 30 ? 20 : 10)'
  },
  {
    name: 'double',
    task: '首颗得 10 分，之后每次分数翻倍',
    expression: 'points === 0 ? 10 : points * 2'
  },
  {
    name: 'combo',
    task: '每次加 10 分，每累计到 30 的倍数额外加 5 分',
    expression: 'points + 10 + ((points + 10) % 30 === 0 ? 5 : 0)'
  },
  {
    name: 'slow',
    task: '前 20 分每次加 10 分，达到 20 后每次加 5 分',
    expression: 'points + (points < 20 ? 10 : 5)'
  }
] as const
export function selectRule(name: string | undefined) {
  const rule = rules.find((r) => r.name === (name ?? 'classic'))
  if (!rule) throw Error('unknown scoring rule')
  return rule
}
