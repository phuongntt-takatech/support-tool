import AdmZip from 'adm-zip'
import { phraseDoubt } from './brief.js'
import { languageName } from './languages.js'
import { describeIssue, ISSUES } from './verify.js'

const HEADER = ['Category', 'Template', 'Mã', 'Ngôn ngữ', 'Layer', 'Chữ gốc', 'Bản dịch', 'Dịch ngược', 'Lỗi chặn publish', 'Cảnh báo', 'AI kiểm tra', 'Font gốc', 'Font mới', 'Model dịch']
const WIDTHS = [14, 26, 9, 20, 10, 36, 36, 36, 26, 26, 40, 22, 22, 18]

export function exportRows(drafts) {
  const rows = []
  for (const draft of drafts) {
    for (const [language, entry] of Object.entries(draft.languages)) {
      const ids = Object.keys(draft.source).filter(id => entry.layers[id] || entry.issues.some(issue => issue.layer === id))
      for (const id of ids) {
        const layer = entry.layers[id]
        const doubt = phraseDoubt(draft, language, id)
        const issues = entry.issues.filter(issue => issue.layer === id)
        const pick = level => issues.filter(issue => issue.level === level).map(describeIssue)
        const warnings = [...pick('warning'), ...(draft.sensitive.length ? [`${ISSUES.sensitive} (${draft.sensitive.join(', ')})`] : [])]
        rows.push([
          draft.category, draft.zip, language, languageName(language), id, draft.source[id].text, layer?.text ?? '',
          layer?.review?.back ?? '', pick('error').join('; '), warnings.join('; '),
          doubt ? `Đọc liền "${doubt.text}": ${doubt.review.issue}` : layer?.edited ? 'Người sửa' : layer?.review ? (layer.review.ok ? 'Đạt' : layer.review.issue || 'Nghi có lỗi') : 'Chưa kiểm tra',
          draft.source[id].fontName, layer?.font ?? '', layer?.model ?? '',
        ])
      }
    }
  }
  return rows
}

const escapeXml = text => String(text)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const column = index => (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : '') + String.fromCharCode(65 + (index % 26))

export function buildWorkbook(rows) {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  const row = (cells, y, style) => `<row r="${y}">${cells.map((value, x) => (value === '' ? '' : `<c r="${column(x)}${y}" s="${style(x)}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`)).join('')}</row>`
  const body = rows.map((cells, index) => row(cells, index + 2, x => (x === 8 ? 2 : (x === 9 || (x === 10 && !['Đạt', 'Người sửa'].includes(cells[10]))) ? 3 : 1)))
  const fill = color => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/></patternFill></fill>`
  const style = (font, fillId) => `<xf numFmtId="0" fontId="${font}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${content}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${content}.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${content}.worksheet+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${relations}"><sheets><sheet name="Bản dịch" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relations}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relations}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FF1F4E78')}${fill('FFF8CBAD')}${fill('FFFFF2CC')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4">${style(1, 2)}${style(0, 0)}${style(0, 3)}${style(0, 4)}</cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${WIDTHS.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${row(HEADER, 1, () => 0)}${body.join('')}</sheetData><autoFilter ref="A1:${column(HEADER.length - 1)}${rows.length + 1}"/></worksheet>`,
  }
  const zip = new AdmZip()
  for (const [name, text] of Object.entries(files)) zip.addFile(name, Buffer.from(xml + text, 'utf8'))
  return zip.toBuffer()
}
