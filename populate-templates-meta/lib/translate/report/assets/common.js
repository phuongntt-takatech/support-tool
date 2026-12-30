const DATA = JSON.parse(document.getElementById('data').textContent)
const STORE = DATA.trial ? `poster-translate@${DATA.trial}:` : 'poster-translate:'

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'style') Object.assign(node.style, value)
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key in node && key !== 'list') node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false && child !== ''))
  return node
}

const badge = (text, kind = '') => el('span', { class: `badge ${kind}` }, text)

const memory = {}
const storage = (() => {
  try {
    localStorage.setItem(`${STORE}test`, '1')
    localStorage.removeItem(`${STORE}test`)
    return {
      get: key => localStorage.getItem(key),
      set: (key, value) => localStorage.setItem(key, value),
      remove: key => localStorage.removeItem(key),
      keys: () => Object.keys(localStorage),
    }
  } catch {
    return {
      get: key => memory[key] ?? null,
      set: (key, value) => { memory[key] = value },
      remove: key => { delete memory[key] },
      keys: () => Object.keys(memory),
    }
  }
})()

const countEdits = saved => Object.values(saved.edits).reduce((sum, layers) => sum + Object.keys(layers).length, Object.keys(saved.checked ?? {}).length + Object.keys(saved.decor ?? {}).length)

function allEdits() {
  return storage.keys().filter(key => key.startsWith(STORE)).map(key => JSON.parse(storage.get(key))).filter(countEdits)
}

function downloadEdits() {
  const templates = allEdits().map(({ categoryKey, zipKey, edits, checked = {}, decor = {} }) => ({ categoryKey, zipKey, edits, checked, decor }))
  const blob = new Blob([JSON.stringify({ kind: 'translate-corrections', version: 1, ...(DATA.trial ? { trial: DATA.trial } : {}), templates }, null, 2)], { type: 'application/json' })
  const now = new Date()
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(value => String(value).padStart(2, '0')).join('')
  const link = el('a', { href: URL.createObjectURL(blob), download: `ban-sua-${DATA.trial ? `${DATA.trial}-` : ''}${stamp}.json` })
  document.body.append(link)
  link.click()
  link.remove()
}

const downloadButton = el('button', { class: 'primary', onclick: downloadEdits })
function refreshDownload() {
  const total = allEdits().reduce((sum, saved) => sum + countEdits(saved), 0)
  downloadButton.textContent = `Tải bản sửa (${total})`
  downloadButton.disabled = !total
}
refreshDownload()
window.addEventListener('pageshow', refreshDownload)

const shorten = text => {
  const line = text.replace(/\s*\n\s*/g, ' / ').trim()
  return line.length > 40 ? `${line.slice(0, 40)}…` : line
}
