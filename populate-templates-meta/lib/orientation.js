// Suy ra orientation từ JSON của template. Ưu tiên `info.widthWeigth/heightWeigth`
// (đã là ratio tối giản); fallback về `posterAtDesignInfo.editorWidth/editorHeight`.
// Ngưỡng ±5% coi là square để không phân loại nhầm 1.05:1 thành landscape.
export function orientationFromTemplateJson(json) {
  const w = json?.info?.widthWeigth ?? json?.posterAtDesignInfo?.editorWidth
  const h = json?.info?.heightWeigth ?? json?.posterAtDesignInfo?.editorHeight
  if (!w || !h) return null

  const ratio = w / h
  if (Math.abs(ratio - 1) <= 0.05) return 'square'
  return ratio > 1 ? 'landscape' : 'portrait'
}
