import { access, copyFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashText } from '../context.js'
import { fontsUsed, indexData, pageId, renderPage, templateData } from './build.js'

const ASSETS = ['report.css', 'common.js', 'index-page.js', 'template-page.js']
const assetDir = fileURLToPath(new URL('./assets/', import.meta.url))

export const exists = path => access(path).then(() => true, () => false)
export const imageFile = (directory, draft) => join(directory, 'images', `${pageId(draft)}.webp`)

/** { <font file name>: <path> } of every font module in the PosterMaker project. */
export async function findFontFiles(posterMakerDir) {
  const files = {}
  let modules
  try {
    modules = await readdir(posterMakerDir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const module of modules.filter(entry => entry.isDirectory() && entry.name.startsWith('asset_'))) {
    const folder = join(posterMakerDir, module.name, 'src', 'main', 'assets', 'fonts')
    for (const name of await readdir(folder).catch(() => [])) files[name] ??= join(folder, name)
  }
  return files
}

export async function writeReport({ directory, drafts, fontPaths, trial = null, createdAt = new Date().toISOString() }) {
  for (const folder of ['assets', 'fonts', 'images', 'templates']) await mkdir(join(directory, folder), { recursive: true })
  for (const name of ASSETS) await copyFile(join(assetDir, name), join(directory, 'assets', name))

  const fontFiles = {}
  for (const name of new Set(drafts.flatMap(fontsUsed))) {
    if (!fontPaths[name]) continue
    const target = `${hashText(name)}${extname(name).toLowerCase()}`
    const path = join(directory, 'fonts', target)
    if (!await exists(path)) await copyFile(fontPaths[name], path)
    fontFiles[name] = target
  }

  const pages = []
  for (const draft of drafts) {
    const image = await exists(imageFile(directory, draft)) ? `images/${pageId(draft)}.webp` : null
    const page = templateData(draft, { image, fontFiles, trial })
    pages.push(page)
    await writeFile(join(directory, 'templates', `${page.id}.html`), renderPage({
      title: `${draft.category} / ${draft.zip}`, script: 'template-page.js', data: page, root: '../',
    }))
  }
  const file = join(directory, 'index.html')
  await writeFile(file, renderPage({ title: 'Báo cáo bản dịch', script: 'index-page.js', data: indexData(pages, createdAt, trial), root: '' }))
  return { file, missingFonts: [...new Set(pages.flatMap(page => page.fontsMissing))] }
}
