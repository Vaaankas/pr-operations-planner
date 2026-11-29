import type { AssetManifest, LayerData, MapMeta, Plan, Stage } from '../types'
import { dataUrl, formatTime, hasRoster, safeName } from './utils'
import { factionFlag } from './assets'
import { layerDisplayName } from './layerLabels'
import { buildRosterView, type RosterViewSquad } from './rosterView'
import { captureStageDataUrl } from './konvaExport'
import { stageSlideData } from './slide'
import { hasOrderTokens, ordersPlainText } from './orders'
import { renderOrdersImage } from './ordersImage'

export type ExportFormat = 'pptx' | 'pdf' | 'png'

export interface ExportOptions {
  format: ExportFormat
  resolution: 2048 | 3072
  stages: 'all' | 'active'
  includeRoster: boolean
  rosterOnly: boolean
  signal?: AbortSignal
}

interface Source {
  plan: Plan
  map: MapMeta
  layer: LayerData
  assets: AssetManifest
}

const PAGE_W = 13.333
const PAGE_H = 7.5

function orderedStages(plan: Plan): Stage[] {
  return plan.stages
}

async function imageDataUrl(path: string | undefined): Promise<string | undefined> {
  if (!path) return undefined
  try {
    const response = await fetch(dataUrl(path))
    const blob = await response.blob()
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
  } catch {
    return undefined
  }
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (next.length > maxChars && line) {
      lines.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 3)}...` : text
}

function layerConditions(layer: LayerData): string[] {
  return [...new Set([
    ...(layer.night ? ['NIGHT - reduced visibility'] : []),
    ...(layer.conditions ?? []).map((condition) => condition === 'night' ? 'NIGHT - reduced visibility' : condition.toUpperCase()),
  ])]
}

async function titleImages(src: Source) {
  const side = src.layer.factions[String(src.plan.side)]
  const enemy = src.layer.factions[String(src.plan.side === 1 ? 2 : 1)]
  const firstStage = src.plan.stages[0]
  const mapData = firstStage
    ? await captureStageDataUrl(src, firstStage, 1024, 'jpeg', {
        showVehicles: false,
        showAssets: false,
        showLabels: false,
        showMarkers: false,
        showDrawings: false,
        showVehiclePaths: false,
        showFlags: true,
        showProtection: true,
        showRestricted: true,
        visibleRoutes: firstStage.visibleRoutes ?? (src.layer.routes ?? []).map((route) => route.id),
        hiddenCps: firstStage.hiddenCps ?? [],
        hiddenVehicleIds: firstStage.hiddenVehicleIds ?? [],
        startingOnly: firstStage.startingOnly ?? false,
      })
    : undefined
  return {
    side,
    enemy,
    mapData,
    sideFlag: await imageDataUrl(side ? factionFlag(src.assets, side.key) : undefined),
    enemyFlag: await imageDataUrl(enemy ? factionFlag(src.assets, enemy.key) : undefined),
  }
}

function stageList(src: Source, opts: ExportOptions): Stage[] {
  if (opts.rosterOnly) return []
  const all = orderedStages(src.plan)
  return opts.stages === 'active' ? all.filter((s) => s.id === src.plan.activeStageId) : all
}

function textOn(hex: string): string {
  const c = hex.replace('#', '')
  const r = parseInt(c.slice(0, 2), 16)
  const g = parseInt(c.slice(2, 4), 16)
  const b = parseInt(c.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '0F172A' : 'FFFFFF'
}

function subtitle(src: Source): string {
  const side = src.layer.factions[String(src.plan.side)]
  return `${src.map.name} · ${layerDisplayName(src.layer)} · ${side?.name ?? `Team ${src.plan.side}`}`
}

async function renderAll(
  src: Source,
  opts: ExportOptions,
  onProgress?: (done: number, total: number, label: string) => void,
  format: 'jpeg' | 'png' = 'jpeg',
) {
  const stages = stageList(src, opts)
  const images: { stage: Stage; data: string }[] = []
  for (let i = 0; i < stages.length; i++) {
    if (opts.signal?.aborted) throw new DOMException('Export cancelled', 'AbortError')
    onProgress?.(i, stages.length, `Rendering ${stages[i].name}`)
    const data = await captureStageDataUrl(src, stages[i], opts.resolution, format)
    images.push({ stage: stages[i], data })
  }
  onProgress?.(stages.length, stages.length, 'Rendered')
  return images
}


function hexRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ]
}

function pptxRosterCard(pptx: any, slide: any, squad: RosterViewSquad, x: number, y: number, w: number, h: number): void {
  slide.addShape(pptx.ShapeType.rect, {
    x, y, w, h,
    fill: { color: 'FFFFFF' },
    line: { color: 'CBD5E1', width: 0.5 },
  })
  const headH = 0.28
  slide.addShape(pptx.ShapeType.rect, {
    x, y, w, h: headH,
    fill: { color: squad.color.replace('#', '') },
    line: { color: squad.color.replace('#', ''), width: 0.5 },
  })
  slide.addText(String(squad.number), {
    x: x + 0.05, y: y + 0.045, w: 0.22, h: 0.19,
    fontFace: 'Consolas', fontSize: 7.5, bold: true, color: textOn(squad.color), align: 'center', margin: 0,
  })
  slide.addText(squad.name, {
    x: x + 0.29, y: y + 0.03, w: w - 1.08, h: 0.22,
    fontFace: 'Segoe UI', fontSize: 9.5, bold: true, color: textOn(squad.color), margin: 0, fit: 'shrink',
  })
  const squadMeta = squad.kits.length ? squad.kits.join(' ') : ''
  if (squadMeta) slide.addText(squadMeta, {
    x: x + w - 1.18, y: y + 0.045, w: 0.62, h: 0.18,
    fontFace: 'Consolas', fontSize: 5.8, bold: true, color: textOn(squad.color), align: 'right', margin: 0, fit: 'shrink',
  })
  slide.addText(`${squad.members.length}${squad.hiddenMembers ? `+${squad.hiddenMembers}` : ''}/8`, {
    x: x + w - 0.52, y: y + 0.045, w: 0.46, h: 0.18,
    fontFace: 'Consolas', fontSize: 6.5, bold: true, color: textOn(squad.color), align: 'right', margin: 0,
  })
  const rowH = 0.165
  squad.members.forEach((member, index) => {
    const rowY = y + headH + 0.03 + index * rowH
    if (member.role) {
      slide.addText(member.role, {
        x: x + 0.04, y: rowY, w: 0.22, h: 0.15,
        fontFace: 'Consolas', fontSize: 6, bold: true, color: '475569', align: 'center', margin: 0,
      })
    }
    slide.addText(member.name, {
      x: x + 0.28, y: rowY, w: w - 0.63, h: 0.15,
      fontFace: 'Segoe UI', fontSize: 8, color: '0F172A', margin: 0, fit: 'shrink',
    })
    if (member.kit) {
      slide.addText(member.kit, {
        x: x + w - 0.34, y: rowY, w: 0.18, h: 0.15,
        fontFace: 'Consolas', fontSize: 5.8, bold: true, color: '64748B', align: 'right', margin: 0,
      })
    }
    if (member.state !== 'unknown') {
      slide.addText(member.state === 'confirmed' ? '✓' : '?', {
        x: x + w - 0.14, y: rowY, w: 0.1, h: 0.15,
        fontFace: 'Segoe UI', fontSize: 6, bold: true,
        color: member.state === 'confirmed' ? '059669' : 'D97706', align: 'right', margin: 0,
      })
    }
  })
  if (squad.members.length === 0) {
    slide.addText('Empty squad', {
      x: x + 0.06, y: y + headH + 0.08, w: w - 0.12, h: 0.18,
      fontFace: 'Segoe UI', fontSize: 7, italic: true, color: '94A3B8', margin: 0,
    })
  }
  const vehicle = squad.vehicles[0]
  if (vehicle) {
    slide.addText(`${vehicle.label}${vehicle.crew.length ? `  -  ${vehicle.crew.join(', ')}` : ''}`, {
      x: x + 0.05, y: y + h - 0.21, w: w - 0.1, h: 0.16,
      fontFace: 'Segoe UI', fontSize: 6, color: '475569', margin: 0, fit: 'shrink',
    })
  }
  if (squad.hiddenMembers) {
    slide.addText(`+${squad.hiddenMembers} more`, {
      x: x + 0.05, y: y + h - (vehicle ? 0.36 : 0.21), w: w - 0.1, h: 0.14,
      fontFace: 'Segoe UI', fontSize: 5.5, italic: true, color: '94A3B8', margin: 0,
    })
  }
}

function addPptxRoster(pptx: any, src: Source): void {
  const view = buildRosterView(src.plan, src.map, src.layer)
  const slide = pptx.addSlide()
  slide.background = { color: 'FFFFFF' }
  const amber = 'FBBF24'
  slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: PAGE_W, h: 0.08, fill: { color: amber } })
  slide.addText('Roster', { x: 0.45, y: 0.26, w: 5, h: 0.46, fontFace: 'Segoe UI', fontSize: 24, bold: true, color: '0F172A', charSpacing: 2, margin: 0 })
  slide.addText(
    [
      { text: `${view.total}/50 players`, options: { bold: true, color: '0F172A' } },
    ],
    { x: 9.2, y: 0.34, w: 3.68, h: 0.22, fontFace: 'Consolas', fontSize: 8, align: 'right', margin: 0 },
  )

  const x0 = 0.45
  const top = 1.04
  const gap = 0.08
  const cols = Math.max(4, Math.min(5, Math.ceil(view.squads.length / 2)))
  const rows = Math.max(1, Math.ceil(view.squads.length / cols))
  const cardW = (9.15 - gap * (cols - 1)) / cols
  const cardH = (5.85 - gap * (rows - 1)) / rows
  view.squads.forEach((squad, index) => {
    pptxRosterCard(pptx, slide, squad, x0 + (index % cols) * (cardW + gap), top + Math.floor(index / cols) * (cardH + gap), cardW, cardH)
  })

  const sideX = 9.78
  const sideW = 3.1
  const commanderY = top
  const commanderH = 0.82
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: commanderY, w: sideW, h: commanderH, fill: { color: 'FFFFFF' }, line: { color: 'CBD5E1', width: 0.5 } })
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: commanderY, w: sideW, h: 0.24, fill: { color: '111827' }, line: { color: '111827', width: 0 } })
  slide.addText('COMMANDER', { x: sideX + 0.06, y: commanderY + 0.055, w: sideW - 0.12, h: 0.14, fontFace: 'Consolas', fontSize: 7.5, bold: true, color: 'FDE68A', margin: 0 })
  slide.addText(view.commander?.name ?? 'Not assigned', { x: sideX + 0.06, y: commanderY + 0.32, w: sideW - 0.12, h: 0.2, fontFace: 'Segoe UI', fontSize: 10, bold: Boolean(view.commander), color: view.commander ? '0F172A' : '94A3B8', margin: 0, fit: 'shrink' })
  slide.addText(view.commander?.kit ? `${view.commander.kit}  ·  CMD` : 'CMD', { x: sideX + 0.06, y: commanderY + 0.55, w: sideW - 0.3, h: 0.16, fontFace: 'Consolas', fontSize: 6.5, color: '64748B', margin: 0 })
  if (view.commander && view.commander.state !== 'unknown') slide.addText(view.commander.state === 'confirmed' ? '✓' : '?', { x: sideX + sideW - 0.22, y: commanderY + 0.33, w: 0.14, h: 0.16, fontFace: 'Segoe UI', fontSize: 7, bold: true, color: view.commander.state === 'confirmed' ? '059669' : 'D97706', align: 'right', margin: 0 })

  const specY = commanderY + commanderH + 0.1
  const specH = 2.35
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: specY, w: sideW, h: specH, fill: { color: 'FFFFFF' }, line: { color: 'CBD5E1', width: 0.5 } })
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: specY, w: sideW, h: 0.24, fill: { color: '111827' }, line: { color: '111827', width: 0 } })
  slide.addText('SPECIALIST KITS', { x: sideX + 0.06, y: specY + 0.055, w: sideW - 0.12, h: 0.14, fontFace: 'Consolas', fontSize: 7.5, bold: true, color: 'FDE68A', margin: 0 })
  view.kits.forEach((kit, index) => {
    const y = specY + 0.31 + index * 0.235
    slide.addText(`${kit.short}  ${kit.name}`, { x: sideX + 0.06, y, w: sideW - 0.6, h: 0.18, fontFace: 'Segoe UI', fontSize: 7.2, color: '334155', margin: 0, fit: 'shrink' })
    slide.addText(`${kit.count}/${kit.limit}`, { x: sideX + sideW - 0.5, y, w: 0.42, h: 0.18, fontFace: 'Consolas', fontSize: 7, bold: true, color: kit.count > kit.limit ? 'E11D48' : kit.count ? 'B45309' : '94A3B8', align: 'right', margin: 0 })
  })

  const reserveY = specY + specH + 0.1
  const reserveH = 6.89 - reserveY
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: reserveY, w: sideW, h: reserveH, fill: { color: 'FFFFFF' }, line: { color: 'CBD5E1', width: 0.5 } })
  slide.addShape(pptx.ShapeType.rect, { x: sideX, y: reserveY, w: sideW, h: 0.24, fill: { color: '111827' }, line: { color: '111827', width: 0 } })
  slide.addText(`RESERVES  ${view.reserves.length}`, { x: sideX + 0.06, y: reserveY + 0.055, w: sideW - 0.12, h: 0.14, fontFace: 'Consolas', fontSize: 7.5, bold: true, color: 'FDE68A', margin: 0 })
  const reserves = view.reserves.slice(0, 12)
  reserves.forEach((member, index) => {
    slide.addText(member.name, { x: sideX + 0.06, y: reserveY + 0.3 + index * 0.17, w: sideW - 0.12, h: 0.14, fontFace: 'Segoe UI', fontSize: 7.4, color: '334155', margin: 0, fit: 'shrink' })
  })
  if (view.reserves.length === 0) {
    slide.addText('None', { x: sideX + 0.06, y: reserveY + 0.32, w: sideW - 0.12, h: 0.16, fontFace: 'Segoe UI', fontSize: 7.4, italic: true, color: '94A3B8', margin: 0 })
  } else if (view.reserves.length > reserves.length) {
    slide.addText(`+${view.reserves.length - reserves.length} more`, { x: sideX + 0.06, y: reserveY + 0.3 + reserves.length * 0.17, w: sideW - 0.12, h: 0.14, fontFace: 'Segoe UI', fontSize: 6.5, italic: true, color: '94A3B8', margin: 0 })
  }

  slide.addText(`${src.plan.operation} · ${view.meta}`, { x: 0.45, y: 7.15, w: 8, h: 0.18, fontFace: 'Segoe UI', fontSize: 8, color: '94A3B8', margin: 0 })
  slide.addText(view.extraSquads ? `+${view.extraSquads} squads not shown` : '', { x: 9.2, y: 7.15, w: 3.68, h: 0.18, fontFace: 'Consolas', fontSize: 7, color: '94A3B8', align: 'right', margin: 0 })
}

export async function buildPptx(src: Source, opts: ExportOptions, onProgress?: (done: number, total: number, label: string) => void): Promise<Blob> {
  const mod: any = await import('pptxgenjs')
  const PptxGenJS = mod.default ?? mod
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'PR Operations Planner'
  pptx.title = src.plan.operation
  pptx.subject = subtitle(src)

  const dark = '0B110D'
  const amber = 'FBBF24'
  const ink = '0F172A'

  // title
  if (!opts.rosterOnly) {
    const title = pptx.addSlide()
    title.background = { color: dark }
    const images = await titleImages(src)
    const sideName = images.side?.name ?? `Team ${src.plan.side}`
    const enemyName = images.enemy?.name ?? ''
    if (images.mapData) {
      title.addImage({ data: images.mapData, x: 7.15, y: 1.2, w: 5.6, h: 5.6 })
    }
    title.addText('PROJECT REALITY', { x: 0.55, y: 0.52, w: 5.5, h: 0.22, fontFace: 'Consolas', fontSize: 10, bold: true, color: '94A3B8', charSpacing: 3, margin: 0 })
    title.addText(src.plan.operation, { x: 0.55, y: 1.15, w: 6.25, h: 1.45, fontFace: 'Segoe UI', fontSize: 36, bold: true, color: 'F8FAFC', margin: 0, fit: 'shrink' })
    title.addText(`${src.map.name} - ${layerDisplayName(src.layer)}`, { x: 0.55, y: 3.15, w: 6.25, h: 0.34, fontFace: 'Segoe UI', fontSize: 14, color: 'E2E8F0', margin: 0, fit: 'shrink' })
    const sideW = Math.max(0.45, sideName.length * 0.075)
    const sideFlagX = 0.55 + sideW + 0.12
    const vsX = sideFlagX + 0.42
    const enemyFlagX = vsX + 0.38
    const enemyNameX = enemyFlagX + 0.42
    title.addText(sideName, { x: 0.55, y: 3.55, w: sideW + 0.1, h: 0.28, fontFace: 'Consolas', fontSize: 10, bold: true, color: 'CBD5E1', margin: 0 })
    if (images.sideFlag) title.addImage({ data: images.sideFlag, x: sideFlagX, y: 3.53, w: 0.3, h: 0.22 })
    if (images.enemy) {
      title.addText('vs', { x: vsX, y: 3.55, w: 0.28, h: 0.28, fontFace: 'Consolas', fontSize: 10, bold: true, color: '64748B', margin: 0 })
      if (images.enemyFlag) title.addImage({ data: images.enemyFlag, x: enemyFlagX, y: 3.53, w: 0.3, h: 0.22 })
      title.addText(enemyName, { x: enemyNameX, y: 3.55, w: 2.6, h: 0.28, fontFace: 'Consolas', fontSize: 10, bold: true, color: 'CBD5E1', margin: 0 })
    }
    const conditions = layerConditions(src.layer)
    let cursor = 4.05
    if (conditions.length > 0) {
      title.addText('SPECIAL CONDITIONS', { x: 0.55, y: cursor, w: 3.5, h: 0.18, fontFace: 'Consolas', fontSize: 8, bold: true, color: 'FBBF24', charSpacing: 1, margin: 0 })
      cursor += 0.24
      for (const condition of conditions) {
        title.addText(condition, { x: 0.55, y: cursor, w: 5.5, h: 0.2, fontFace: 'Consolas', fontSize: 9, color: 'CBD5E1', margin: 0 })
        cursor += 0.22
      }
    }
    title.addText('STAGES', { x: 0.55, y: 5.32, w: 2, h: 0.2, fontFace: 'Consolas', fontSize: 8, bold: true, color: 'FBBF24', charSpacing: 1, margin: 0 })
    orderedStages(src.plan).forEach((stage, index) => {
      const dot = stage.timeEnabled !== false ? `${formatTime(stage.time)}  ` : ''
      title.addText(`${dot}${stage.name}`, { x: 0.55, y: 5.62 + index * 0.24, w: 6.1, h: 0.2, fontFace: 'Consolas', fontSize: 9, color: 'CBD5E1', margin: 0, fit: 'shrink' })
    })
    title.addText(`${new Date(src.plan.createdAt).toLocaleDateString()}  PR OPERATIONS PLANNER`, { x: 0.55, y: 7.02, w: 6.5, h: 0.2, fontFace: 'Consolas', fontSize: 8, color: '64748B', margin: 0 })
  }

  // roster
  if ((opts.includeRoster || opts.rosterOnly) && hasRoster(src.plan)) addPptxRoster(pptx, src)

  const images = await renderAll(src, opts, onProgress)

  for (const { stage, data } of images) {
    const slideData = stageSlideData(src.plan, src.map, src.layer, stage)
    const slide = pptx.addSlide()
    slide.background = { color: 'FFFFFF' }
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: PAGE_W, h: 0.07, fill: { color: amber } })
    slide.addText(slideData.title, { x: 0.45, y: 0.32, w: 4.6, h: 0.55, fontFace: 'Segoe UI', fontSize: 24, bold: true, color: ink })
    if (stage.timeEnabled !== false) slide.addText(slideData.timeLabel, { x: 0.45, y: 0.9, w: 3, h: 0.3, fontFace: 'Consolas', fontSize: 12, bold: true, color: 'B45309' })

    const notes = slideData.notes
    const tokenizedOrders = Boolean(notes && hasOrderTokens(notes))
    if (tokenizedOrders) {
      slide.addImage({
        data: await renderOrdersImage(src.plan, stage, src.assets),
        x: 0.45, y: 1.78, w: 4.55, h: 4.9,
      })
    } else if (notes) {
      slide.addText(notes, {
        x: 0.45, y: 1.78, w: 4.55, h: 4.9, fontFace: 'Segoe UI', fontSize: 11, color: '334155',
        valign: 'top', breakLine: false, lineSpacingMultiple: 1.15, fit: 'shrink',
      })
    } else {
      slide.addText('No stage notes.', { x: 0.45, y: 1.78, w: 4.5, h: 0.4, fontFace: 'Segoe UI', fontSize: 10, italic: true, color: '94A3B8' })
    }

    const mapSize = 7.0
    slide.addImage({ data, x: PAGE_W - mapSize - 0.28, y: 0.25, w: mapSize, h: mapSize })
    slide.addText(slideData.footer, {
      x: 0.45, y: 7.3, w: 8.0, h: 0.16, fontFace: 'Segoe UI', fontSize: 7.5, color: '94A3B8',
    })
    if (notes) slide.addNotes(ordersPlainText(notes, src.plan))
  }

  return (await pptx.write({ outputType: 'blob' })) as Blob
}


function pdfRosterCard(doc: any, squad: RosterViewSquad, x: number, y: number, w: number, h: number): void {
  doc.setDrawColor(203, 213, 225)
  doc.setLineWidth(0.006)
  doc.setFillColor(255, 255, 255)
  doc.rect(x, y, w, h, 'FD')
  const [hr, hg, hb] = hexRgb(squad.color)
  doc.setFillColor(hr, hg, hb)
  doc.rect(x, y, w, 0.27, 'F')
  const [tr, tg, tb] = hexRgb(textOn(squad.color))
  doc.setTextColor(tr, tg, tb)
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(6.5)
  doc.text(String(squad.number), x + 0.06, y + 0.18)
  doc.setFont('SegoeUI', 'bold')
  doc.setFontSize(8.8)
  doc.text(clipText(squad.name, 24), x + 0.27, y + 0.18)
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(5.8)
  const kitText = squad.kits.length ? `${squad.kits.join(' ')} ` : ''
  doc.text(`${kitText}${squad.members.length}${squad.hiddenMembers ? `+${squad.hiddenMembers}` : ''}/8`, x + w - 0.95, y + 0.18)
  squad.members.forEach((member, index) => {
    const rowY = y + 0.3 + index * 0.16
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.004)
    doc.line(x + 0.04, rowY + 0.155, x + w - 0.04, rowY + 0.155)
    doc.setTextColor(71, 85, 105)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(6)
    if (member.role) doc.text(member.role, x + 0.04, rowY + 0.11)
    doc.setTextColor(15, 23, 42)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(7.4)
    doc.text(clipText(member.name, 22), x + 0.27, rowY + 0.11)
    if (member.kit) {
      doc.setTextColor(100, 116, 139)
      doc.setFont('Consolas', 'bold')
      doc.setFontSize(5.6)
      doc.text(member.kit, x + w - 0.31, rowY + 0.11)
    }
    if (member.state !== 'unknown') {
      const [sr, sg, sb] = member.state === 'confirmed' ? [5, 150, 105] : [217, 119, 6]
      doc.setFillColor(sr, sg, sb)
      doc.circle(x + w - 0.11, rowY + 0.08, 0.023, 'F')
    }
  })
  if (squad.members.length === 0) {
    doc.setTextColor(148, 163, 184)
    doc.setFont('SegoeUI', 'italic')
    doc.setFontSize(6.6)
    doc.text('Empty squad', x + 0.05, y + 0.43)
  }
  const vehicle = squad.vehicles[0]
  if (vehicle) {
    doc.setTextColor(71, 85, 105)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(5.7)
    doc.text(clipText(`${vehicle.label}${vehicle.crew.length ? `  -  ${vehicle.crew.join(', ')}` : ''}`, 32), x + 0.05, y + h - 0.1)
  }
  if (squad.hiddenMembers) {
    doc.setTextColor(148, 163, 184)
    doc.setFontSize(5.4)
    doc.text(`+${squad.hiddenMembers} more`, x + 0.05, y + h - (vehicle ? 0.24 : 0.1))
  }
}

function addPdfRoster(doc: any, src: Source): void {
  const view = buildRosterView(src.plan, src.map, src.layer)
  doc.setFillColor(255, 255, 255)
  doc.rect(0, 0, PAGE_W, PAGE_H, 'F')
  doc.setFillColor(251, 191, 36)
  doc.rect(0, 0, PAGE_W, 0.08, 'F')
  doc.setTextColor(15, 23, 42)
  doc.setFont('SegoeUI', 'bold')
  doc.setFontSize(22)
  doc.text('Roster', 0.45, 0.58)
  doc.setFont('SegoeUI', 'normal')
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(7)
  doc.setTextColor(71, 85, 105)
  doc.text(`${view.total}/50 players`, 9.15, 0.58, { align: 'right' })

  const x0 = 0.45
  const top = 1.02
  const gap = 0.08
  const cols = Math.max(4, Math.min(5, Math.ceil(view.squads.length / 2)))
  const rows = Math.max(1, Math.ceil(view.squads.length / cols))
  const cardW = (9.15 - gap * (cols - 1)) / cols
  const cardH = (5.85 - gap * (rows - 1)) / rows
  view.squads.forEach((squad, index) => {
    pdfRosterCard(doc, squad, x0 + (index % cols) * (cardW + gap), top + Math.floor(index / cols) * (cardH + gap), cardW, cardH)
  })

  const sideX = 9.78
  const sideW = 3.1
  const commanderY = top
  const commanderH = 0.82
  doc.setDrawColor(203, 213, 225)
  doc.setLineWidth(0.006)
  doc.setFillColor(255, 255, 255)
  doc.rect(sideX, commanderY, sideW, commanderH, 'FD')
  doc.setFillColor(17, 24, 39)
  doc.rect(sideX, commanderY, sideW, 0.24, 'F')
  doc.setTextColor(253, 230, 138)
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(7)
  doc.text('COMMANDER', sideX + 0.06, commanderY + 0.19)
  doc.setTextColor(15, 23, 42)
  doc.setFont('SegoeUI', view.commander ? 'bold' : 'italic')
  doc.setFontSize(9)
  doc.text(clipText(view.commander?.name ?? 'Not assigned', 22), sideX + 0.06, commanderY + 0.46)
  doc.setTextColor(100, 116, 139)
  doc.setFont('Consolas', 'normal')
  doc.setFontSize(6)
  doc.text(view.commander?.kit ? `${view.commander.kit}  -  CMD` : 'CMD', sideX + 0.06, commanderY + 0.65)
  if (view.commander?.state === 'confirmed' || view.commander?.state === 'uncertain') {
    const [cr, cg, cb] = view.commander.state === 'confirmed' ? [5, 150, 105] : [217, 119, 6]
    doc.setFillColor(cr, cg, cb)
    doc.circle(sideX + sideW - 0.12, commanderY + 0.46, 0.025, 'F')
  }

  const specY = commanderY + commanderH + 0.1
  const specH = 2.35
  doc.setDrawColor(203, 213, 225)
  doc.setFillColor(255, 255, 255)
  doc.rect(sideX, specY, sideW, specH, 'FD')
  doc.setFillColor(17, 24, 39)
  doc.rect(sideX, specY, sideW, 0.24, 'F')
  doc.setTextColor(253, 230, 138)
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(7)
  doc.text('SPECIALIST KITS', sideX + 0.06, specY + 0.19)
  view.kits.forEach((kit, index) => {
    const y = specY + 0.38 + index * 0.235
    doc.setTextColor(51, 65, 85)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(6.8)
    doc.text(clipText(`${kit.short}  ${kit.name}`, 26), sideX + 0.06, y)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(6.5)
    const [cr, cg, cb] = kit.count > kit.limit ? [225, 29, 72] : kit.count ? [180, 83, 9] : [148, 163, 184]
    doc.setTextColor(cr, cg, cb)
    doc.text(`${kit.count}/${kit.limit}`, sideX + sideW - 0.5, y)
  })

  const reserveY = specY + specH + 0.1
  const reserveH = 6.89 - reserveY
  doc.setDrawColor(203, 213, 225)
  doc.setFillColor(255, 255, 255)
  doc.rect(sideX, reserveY, sideW, reserveH, 'FD')
  doc.setFillColor(17, 24, 39)
  doc.rect(sideX, reserveY, sideW, 0.24, 'F')
  doc.setTextColor(253, 230, 138)
  doc.setFont('Consolas', 'bold')
  doc.setFontSize(7)
  doc.text(`RESERVES  ${view.reserves.length}`, sideX + 0.06, reserveY + 0.19)
  const reserves = view.reserves.slice(0, 12)
  reserves.forEach((member, index) => {
    doc.setTextColor(51, 65, 85)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(7)
    doc.text(clipText(member.name, 20), sideX + 0.06, reserveY + 0.45 + index * 0.17)
  })
  if (view.reserves.length === 0) {
    doc.setTextColor(148, 163, 184)
    doc.setFont('SegoeUI', 'italic')
    doc.setFontSize(7)
    doc.text('None', sideX + 0.06, reserveY + 0.45)
  } else if (view.reserves.length > reserves.length) {
    doc.setTextColor(148, 163, 184)
    doc.setFontSize(6.2)
    doc.text(`+${view.reserves.length - reserves.length} more`, sideX + 0.06, reserveY + 0.45 + reserves.length * 0.17)
  }

  doc.setTextColor(148, 163, 184)
  doc.setFont('SegoeUI', 'normal')
  doc.setFontSize(6.5)
  doc.text(`${src.plan.operation} - ${view.meta}`, 0.45, 7.22)
  if (view.extraSquads) doc.text(`+${view.extraSquads} squads not shown`, 9.78, 7.22, { align: 'right' })
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

async function registerPdfFonts(doc: any): Promise<void> {
  const files: Array<[string, string, string]> = [
    ['fonts/segoeui.ttf', 'SegoeUI.ttf', 'normal'],
    ['fonts/segoeuib.ttf', 'SegoeUIBold.ttf', 'bold'],
    ['fonts/segoeuii.ttf', 'SegoeUIItalic.ttf', 'italic'],
    ['fonts/consola.ttf', 'Consolas.ttf', 'normal'],
    ['fonts/consolab.ttf', 'ConsolasBold.ttf', 'bold'],
    ['fonts/consolai.ttf', 'ConsolasItalic.ttf', 'italic'],
  ]
  for (const [path, vfsName, style] of files) {
    const response = await fetch(`${import.meta.env.BASE_URL}${path}`)
    const buffer = await response.arrayBuffer()
    doc.addFileToVFS(vfsName, toBase64(buffer))
    const family = vfsName.startsWith('Segoe') ? 'SegoeUI' : 'Consolas'
    doc.addFont(vfsName, family, style)
  }
  doc.setFont('SegoeUI', 'normal')
}

export async function buildPdf(src: Source, opts: ExportOptions, onProgress?: (done: number, total: number, label: string) => void): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', unit: 'in', format: [PAGE_W, PAGE_H], compress: true })
  await registerPdfFonts(doc)
  let page = 0
  const newPage = () => {
    if (page > 0) doc.addPage([PAGE_W, PAGE_H], 'landscape')
    page++
  }

  // title
  if (!opts.rosterOnly) {
    newPage()
    doc.setFillColor(11, 17, 13)
    doc.rect(0, 0, PAGE_W, PAGE_H, 'F')
    const images = await titleImages(src)
    const sideName = images.side?.name ?? `Team ${src.plan.side}`
    const enemyName = images.enemy?.name ?? ''
    if (images.mapData) doc.addImage(images.mapData, 'JPEG', 7.15, 1.2, 5.6, 5.6)
    doc.setTextColor(148, 163, 184)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(8)
    doc.text('PROJECT REALITY', 0.55, 0.65)
    doc.setTextColor(248, 250, 252)
    doc.setFont('SegoeUI', 'bold')
    doc.setFontSize(28)
    doc.text(wrapText(src.plan.operation, 26), 0.55, 1.55)
    doc.setTextColor(226, 232, 240)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(13)
    doc.text(clipText(`${src.map.name} - ${layerDisplayName(src.layer)}`, 44), 0.55, 3.25)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(203, 213, 225)
    const sideW = Math.max(0.45, sideName.length * 0.075)
    const sideFlagX = 0.55 + sideW + 0.12
    const vsX = sideFlagX + 0.42
    const enemyFlagX = vsX + 0.38
    const enemyNameX = enemyFlagX + 0.42
    doc.text(sideName, 0.55, 3.65)
    if (images.sideFlag) doc.addImage(images.sideFlag, 'PNG', sideFlagX, 3.52, 0.3, 0.22)
    if (images.enemy) {
      doc.setTextColor(100, 116, 139)
      doc.text('vs', vsX, 3.65)
      if (images.enemyFlag) doc.addImage(images.enemyFlag, 'PNG', enemyFlagX, 3.52, 0.3, 0.22)
      doc.setTextColor(203, 213, 225)
      doc.text(enemyName, enemyNameX, 3.65)
    }
    const conditions = layerConditions(src.layer)
    let cursor = 4.1
    if (conditions.length > 0) {
      doc.setTextColor(251, 191, 36)
      doc.setFontSize(8)
      doc.text('SPECIAL CONDITIONS', 0.55, cursor)
      cursor += 0.24
      doc.setTextColor(203, 213, 225)
      doc.setFontSize(9)
      for (const condition of conditions) {
        doc.text(clipText(condition, 40), 0.55, cursor)
        cursor += 0.22
      }
    }
    doc.setTextColor(251, 191, 36)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(8)
    doc.text('STAGES', 0.55, 5.32)
    doc.setFont('Consolas', 'normal')
    doc.setTextColor(203, 213, 225)
    doc.setFontSize(9)
    orderedStages(src.plan).forEach((stage, index) => {
      const time = stage.timeEnabled !== false ? `${formatTime(stage.time)}  ` : ''
      doc.text(clipText(`${time}${stage.name}`, 42), 0.55, 5.62 + index * 0.24)
    })
    doc.setTextColor(100, 116, 139)
    doc.setFont('Consolas', 'normal')
    doc.setFontSize(8)
    doc.text(`${new Date(src.plan.createdAt).toLocaleDateString()}  PR OPERATIONS PLANNER`, 0.55, 7.02)
  }

  if ((opts.includeRoster || opts.rosterOnly) && hasRoster(src.plan)) {
    newPage()
    addPdfRoster(doc, src)
  }

  const images = await renderAll(src, opts, onProgress)
  for (const { stage, data } of images) {
    const slideData = stageSlideData(src.plan, src.map, src.layer, stage)
    newPage()
    doc.setFillColor(255, 255, 255)
    doc.rect(0, 0, PAGE_W, PAGE_H, 'F')
    doc.setFillColor(251, 191, 36)
    doc.rect(0, 0, PAGE_W, 0.07, 'F')
    doc.setTextColor(15, 23, 42)
    doc.setFont('SegoeUI', 'bold')
    doc.setFontSize(20)
    doc.text(slideData.title, 0.45, 0.6)
    doc.setFont('Consolas', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(180, 83, 9)
    if (stage.timeEnabled !== false) doc.text(slideData.timeLabel, 0.45, 1.0)
    doc.setFont('SegoeUI', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(100, 116, 139)

    if (slideData.notes) {
      if (hasOrderTokens(slideData.notes)) {
        doc.addImage(await renderOrdersImage(src.plan, stage, src.assets), 'PNG', 0.45, 1.65, 4.55, 4.9)
      } else {
        doc.setFontSize(10)
        doc.setTextColor(51, 65, 85)
        const lines = wrapText(slideData.notes, 56)
        doc.text(lines, 0.45, 1.65, { lineHeightFactor: 1.35 })
      }
    }
    const mapSize = 7.0
    doc.addImage(data, 'JPEG', PAGE_W - mapSize - 0.28, 0.25, mapSize, mapSize)
    doc.setFontSize(7)
    doc.setTextColor(148, 163, 184)
    doc.text(slideData.footer.replace(/·/g, '-'), 0.45, 7.32)
  }

  return doc.output('blob')
}

export async function buildPngZip(src: Source, opts: ExportOptions, onProgress?: (done: number, total: number, label: string) => void): Promise<{ blob: Blob; files: { name: string; data: string }[] }> {
  const JSZip = (await import('jszip')).default
  const zip = new JSZip()
  const images = await renderAll(src, opts, onProgress, 'png')
  const files: { name: string; data: string }[] = []
  for (const { stage, data } of images) {
    const base64 = data.split(',')[1]
    const name = `${safeName(src.plan.operation)}_${safeName(stage.name)}.png`
    zip.file(name, base64, { base64: true })
    files.push({ name, data })
  }
  zip.file('README.txt', `${src.plan.operation}\n${subtitle(src)}\nGenerated ${new Date().toISOString()}\n`)
  const blob = await zip.generateAsync({ type: 'blob' })
  return { blob, files }
}
