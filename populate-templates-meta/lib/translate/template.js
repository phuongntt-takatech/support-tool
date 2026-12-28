import AdmZip from 'adm-zip'

export function textLayers(json) {
  if (!Array.isArray(json?.layers)) throw new Error('template JSON has no layers')
  const seen = new Set()
  return json.layers.filter(layer => layer?.type === 'Text').map(layer => {
    if (typeof layer.name !== 'string' || !layer.name) throw new Error('a text layer has no name')
    if (/[.#$[\]/]/.test(layer.name)) throw new Error(`layer name "${layer.name}" cannot be a Firebase key`)
    if (seen.has(layer.name)) throw new Error(`duplicate text layer name "${layer.name}"`)
    seen.add(layer.name)
    return { id: layer.name, fontName: layer.fontName || '', text: String(layer.text ?? '').replace(/\r\n?/g, '\n') }
  })
}

export function readTemplateZip(buffer) {
  const entries = new AdmZip(buffer).getEntries()
  const jsonEntry = entries.find(entry => entry.entryName.toLowerCase().endsWith('.json'))
  if (!jsonEntry) throw new Error('no JSON in zip')
  const previewEntry = entries.find(entry => /preview\.webp$/i.test(entry.entryName))
    ?? entries.find(entry => /\.webp$/i.test(entry.entryName))
  return {
    layers: textLayers(JSON.parse(jsonEntry.getData().toString('utf8'))),
    preview: previewEntry ? previewEntry.getData() : null,
  }
}

export async function downloadTemplate(bucket, categoryTitle, zipName) {
  const [buffer] = await bucket.file(`poster-maker/templates/${categoryTitle}/${zipName}`).download()
  return readTemplateZip(buffer)
}
