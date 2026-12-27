const el = (id) => document.getElementById(id)
const board = el('board')
let cells, score, turn, previous, point
function spawn() {
  const empty = cells.flatMap((v, i) => (v ? [] : [i]))
  if (empty.length) cells[empty[Math.floor(Math.random() * empty.length)]] = Math.random() < 0.88 ? 2 : 4
}
function slide(direction) {
  const next = cells.slice()
  let gain = 0
  function pack(indices) {
    const values = indices.map((i) => cells[i]).filter(Boolean)
    const row = []
    for (let j = 0; j < values.length; j++) {
      let n = values[j]
      if (n === values[j + 1]) {
        n *= 2
        gain += n
        j++
      }
      row.push(n)
    }
    indices.forEach((i, j) => (next[i] = row[j] || 0))
  }
  for (let line = 0; line < 5; line++) {
    let indices = []
    for (let k = 0; k < 5; k++) {
      const pos = direction % 2 ? 4 - k : k
      const index = direction < 2 ? line * 5 + pos : pos * 5 + line
      if (index === 12) {
        pack(indices)
        indices = []
      } else indices.push(index)
    }
    pack(indices)
  }
  return next.some((v, i) => v !== cells[i]) ? { next, gain } : null
}
function draw() {
  board.replaceChildren(
    ...cells.map((n) => {
      const tile = document.createElement('i')
      tile.textContent = n === -1 ? '✦' : n || ''
      if (n === -1) tile.className = 'star'
      if (n > 0) {
        tile.style.background = [
          '#a1f7e3',
          '#78d2ff',
          '#b0acf9',
          '#ffa9cd',
          '#ffc087',
          '#fff196',
          '#50ebb6'
        ][(Math.log2(n) - 1) % 7]
        if (n >= 1000) tile.className = 'long'
      }
      return tile
    })
  )
  el('score').textContent = score
  el('undo').disabled = !previous
  el('state').textContent =
    Math.max(...cells) >= 4096
      ? '抵达 4096！'
      : ![0, 1, 2, 3].some(slide)
        ? '无路可走'
        : '第 ' + turn + ' 步'
}
function move(d) {
  const result = slide(d)
  if (!result) return
  previous = { cells, score, turn }
  cells = result.next
  score += result.gain
  turn++
  spawn()
  draw()
}
function reset() {
  cells = Array(25).fill(0)
  cells[12] = -1
  cells[6] = cells[8] = 2
  cells[17] = 4
  spawn()
  turn = score = 0
  previous = null
  draw()
}
function activate(id, action) {
  const button = el(id)
  button.onpointerup = (event) => {
    if (
      event.pointerType === 'touch' &&
      event.isPrimary &&
      document.elementFromPoint(event.clientX, event.clientY) === button
    )
      action()
  }
  button.onclick = (event) => {
    if (event.pointerType !== 'touch') action()
  }
}
activate('reset', reset)
activate('undo', () => {
  if (previous) {
    ;({ cells, score, turn } = previous)
    previous = null
    draw()
  }
})
window.addEventListener('keydown', (e) => {
  const d = ['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'a', 'd', 'w', 's'].indexOf(
    e.key.toLowerCase()
  )
  if (d >= 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()
    move(d % 4)
  }
})
board.onpointerdown = (e) => {
  board.setPointerCapture(e.pointerId)
  point = [e.clientX, e.clientY]
}
board.onpointercancel = () => (point = null)
board.onpointerup = (e) => {
  if (!point) return
  const x = e.clientX - point[0],
    y = e.clientY - point[1]
  point = null
  if (Math.max(Math.abs(x), Math.abs(y)) > 18)
    move(Math.abs(x) > Math.abs(y) ? (x < 0 ? 0 : 1) : y < 0 ? 2 : 3)
}
reset()
