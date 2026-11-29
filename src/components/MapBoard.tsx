import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, Lock, Minus, Plus } from 'lucide-react'
import { Stage, Layer, Image as KonvaImage, Line, Rect, Ellipse, Text, Group, Arrow, Circle, Shape, Transformer } from 'react-konva'
import Konva from 'konva'
import type { KonvaEventObject } from 'konva/lib/Node'

// Middle mouse is reserved for map panning; it must never start a Konva drag.
Konva.dragButtons = [0]
import type { ControlPoint, DrawElement, LayerData, MapMeta, Plan, Point, Stage as PlanStage, StageFrame, UIState, VehicleSpawn } from '../types'
import { usePlanner, useUI } from '../store'
import { affiliationColor, clamp, dataUrl, formatTime, isDepotVehicle, isHiddenVehicle, isRallyExpired, isStaticAssetVehicle, isSupportAsset, isVehicleHiddenByBounds, SQUAD_COLORS, vehicleDelayRemaining, vehicleReady } from '../lib/utils'
import { glyphFor, iconImage } from '../icons'
import { vehicleColor } from '../lib/render'
import { cpFlag, factionFlag, useAssets, vehicleIconPath } from '../lib/assets'
import { captureTeam, isCapturable, teamName } from '../lib/flags'
import { displayNormToWorld, mirrorNorm, unmirrorNorm, vehicleSpriteRotation, worldToDisplayNorm } from '../lib/coords'
import { assetImage, GameIcon, preloadAsset, tintedAssetImage } from '../lib/gameIcons'
import { routeColor } from './RoutesPanel'
import { groupRoute } from '../lib/routes'
import { CACHE_ICON_PX, FLAG_ICON_PX, MAP_TEXT_FILL, MAP_TEXT_OUTLINE, MAP_TEXT_OUTLINE_PX, MARKER_ICON_PX, SQUAD_ICON_PX, VEHICLE_ICON_SCALE, VEHICLE_TEXT_SCALE, vehicleIconPx } from '../lib/mapStyle'
import { assignedKits } from '../lib/kits'

interface Props {
  map: MapMeta
  layer: LayerData
  plan: Plan
  stage: PlanStage
  preview?: boolean
  screenScale?: number
  iconSize?: number
  uiOverride?: Partial<UIState>
}

const isIconElement = (el: DrawElement) => el.type === 'icon' || el.type === 'unit' || el.type === 'squad'
const isMarkerTool = (tool: string) => tool === 'marker' || tool === 'marker_friendly' || tool === 'marker_enemy'
const markerAffiliation = (tool: string): 'friendly' | 'enemy' | undefined =>
  tool === 'marker_enemy' ? 'enemy' : tool === 'marker_friendly' ? 'friendly' : undefined

interface Draft {
  kind: 'pen' | 'line' | 'rect' | 'ellipse'
  points: Point[]
}

type ShapeKind = 'line' | 'ruler' | 'rect' | 'ellipse'

interface ShapeDraft {
  kind: ShapeKind
  points: Point[]
}

function useMapImage(url: string | null) {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    if (!url) return
    const img = new Image()
    img.src = url
    let alive = true
    img.onload = () => alive && setImage(img)
    return () => {
      alive = false
    }
  }, [url])
  return image
}

function IconGlyph({
  icon, color, size, x, y, rotation = 0,
}: { icon: string; color: string; size: number; x: number; y: number; rotation?: number }) {
  const img = iconImage(glyphFor('marker', icon), color)
  return <KonvaImage image={img} x={x - size / 2} y={y - size / 2} width={size} height={size} rotation={rotation} offsetX={0} offsetY={0} listening={false} />
}

function MarkerGlyph({ icon, size, color }: { icon: string; size: number; color: string }) {
  const assets = useAssets()
  const path = icon.startsWith('order_') ? assets.orders[icon.slice(6)] : assets.markers[icon]
  if (path) {
    return <KonvaImage image={assetImage(path)} x={-size / 2} y={-size / 2} width={size} height={size} listening={false} />
  }
  return <IconGlyph icon={glyphFor('marker', icon)} color={color} size={size} x={0} y={0} />
}

// Measured paradrop lifetimes, used to interpolate rather than hardcode a map.
const PARADROP_LIFETIME_SAMPLES = [
  { distance: 2500, seconds: 45 }, // Korbach AAS Large
  { distance: 3400, seconds: 56 }, // Silent Eagle AAS Alternative, RU
]

function paradropTravelSeconds(distance: number | null | undefined): number | null {
  if (typeof distance !== 'number' || distance <= 0) return null
  if (PARADROP_LIFETIME_SAMPLES.length === 1) return PARADROP_LIFETIME_SAMPLES[0].seconds
  const first = PARADROP_LIFETIME_SAMPLES[0]
  const last = PARADROP_LIFETIME_SAMPLES[PARADROP_LIFETIME_SAMPLES.length - 1]
  const slope = (last.seconds - first.seconds) / (last.distance - first.distance)
  return first.seconds + (distance - first.distance) * slope
}

const PENCIL = '#f8fafc'
const FLAG_ANCHOR_X = 0.148
const FLAG_ANCHOR_Y = 0.727
const labelCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null

function labelFontStyle(bold: boolean, italic: boolean): string {
  return [bold ? 'bold' : '', italic ? 'italic' : ''].filter(Boolean).join(' ') || 'normal'
}

function measureLabel(text: string, fontSize: number, bold = true, italic = false): number {
  const context = labelCanvas?.getContext('2d')
  if (!context) return text.length * fontSize * 0.55
  context.font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${fontSize}px Inter, "Segoe UI", sans-serif`
  return context.measureText(text).width
}

function withAlpha(color: string, alpha: number): string {
  const hex = color.replace('#', '')
  if (hex.length !== 6) return color
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}


function restrictedHoles(areas: LayerData['restrictedAreas'] | undefined, world: number): number {
  let count = 0
  for (const area of areas ?? []) {
    if (area.points.length < 3) continue
    const points = area.points.map((point) => worldToDisplayNorm(point.x, point.z, world))
    const minX = Math.min(...points.map((point) => point.x))
    const maxX = Math.max(...points.map((point) => point.x))
    const minY = Math.min(...points.map((point) => point.y))
    const maxY = Math.max(...points.map((point) => point.y))
    const fullMap = area.points.length === 4 && minX <= 0.001 && maxX >= 0.999 && minY <= 0.001 && maxY >= 0.999
    if (fullMap && (areas ?? []).length > 1) continue
    if (maxX > 0 && minX < 1 && maxY > 0 && minY < 1) count += 1
  }
  return count
}

function restrictedOutside(
  areas: LayerData['restrictedAreas'] | undefined,
  world: number,
): Array<Array<{ x: number; y: number }>> {
  const outside: Array<Array<{ x: number; y: number }>> = []
  for (const area of areas ?? []) {
    if (area.points.length < 3) continue
    const points = area.points.map((point) => worldToDisplayNorm(point.x, point.z, world))
    const minX = Math.min(...points.map((point) => point.x))
    const maxX = Math.max(...points.map((point) => point.x))
    const minY = Math.min(...points.map((point) => point.y))
    const maxY = Math.max(...points.map((point) => point.y))
    if (maxX < 0 || minX > 1 || maxY < 0 || minY > 1) outside.push(points)
  }
  return outside
}

function restrictedFrame(layer: LayerData): StageFrame {
  const points = (layer.restrictedAreas ?? []).flatMap((area) => area.points)
  if (points.length < 3) return { x: 0, y: 0, size: 1 }
  const normalized = points.map((point) => worldToDisplayNorm(point.x, point.z, layer.world))
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const point of normalized) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  const padding = 0.015
  const size = clamp(Math.max(maxX - minX, maxY - minY) + padding * 2, 0.03, 1)
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2
  return {
    x: clamp(centerX - size / 2, 0, 1 - size),
    y: clamp(centerY - size / 2, 0, 1 - size),
    size,
  }
}

export function MapBoard({ map, layer, plan, stage, preview = false, screenScale = 1, iconSize: iconSizeOverride, uiOverride }: Props) {
  const uiStore = useUI()
  const ui = uiOverride ? { ...uiStore, ...uiOverride } : uiStore
  const hoverVehicleId = ui.hoveredVehicleId
  const assets = useAssets()
  const planner = usePlanner()
  const wrapRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<Konva.Stage>(null)
  const [previewRotation, setPreviewRotation] = useState<number | null>(null)
  const [hoveredCache, setHoveredCache] = useState<number | null>(null)
  const [dragVehicle, setDragVehicle] = useState<{ id: string; x: number; z: number; rotation: number; screenX: number; screenY: number } | null>(null)
  const [dragTurn, setDragTurn] = useState<{ vehicleId: string; index: number; x: number; z: number } | null>(null)
  const [dragNewTurn, setDragNewTurn] = useState<{ vehicleId: string; index: number; x: number; z: number } | null>(null)
  const dragNewTurnRef = useRef<{ vehicleId: string; index: number; x: number; z: number } | null>(null)
  const multiDragRef = useRef<{ primaryId: string; starts: { id: string; x: number; z: number; rotation: number }[] } | null>(null)
  const multiRotateRef = useRef<{ pivotX: number; pivotZ: number; starts: { id: string; x: number; z: number; rotation: number }[] } | null>(null)
  const allowedFrame = useMemo(() => restrictedFrame(layer), [layer.restrictedAreas, layer.world])
  const [frameDraft, setFrameDraft] = useState<StageFrame>(stage.frame ?? allowedFrame)
  const frameDraftRef = useRef<StageFrame>(stage.frame ?? allowedFrame)
  const [frameDrag, setFrameDrag] = useState<{ mode: string; startX: number; startY: number; frame: StageFrame } | null>(null)
  const [frameSelected, setFrameSelected] = useState(false)
  const rotateStart = useRef<{ angle: number; rotation: number } | null>(null)
  const [box, setBox] = useState({ w: 800, h: 600 })
  const [boxReady, setBoxReady] = useState(false)
  const viewBoxRef = useRef({ w: 800, h: 600 })
  const [view, setView] = useState({ scale: 0.4, x: 0, y: 0 })
  const [draft, setDraft] = useState<Draft | null>(null)
  const [pending, setPending] = useState<ShapeDraft | null>(null)
  const pendingRef = useRef<ShapeDraft | null>(null)
  const setPendingShape = (value: ShapeDraft | null) => {
    pendingRef.current = value
    setPending(value)
  }
  const pointerDown = useRef(false)
  const erasing = useRef(false)
  const panStart = useRef<{ px: number; py: number; wx: number; wy: number } | null>(null)
  const panMoved = useRef(false)
  const panMiddle = useRef(false)
  const suppressClick = useRef(false)
  const [panning, setPanning] = useState(false)
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const marqueeRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const stopPanning = useCallback(() => {
    if (!panStart.current) return
    panStart.current = null
    panMoved.current = false
    panMiddle.current = false
    setPanning(false)
  }, [])
  useEffect(() => {
    window.addEventListener('pointerup', stopPanning)
    window.addEventListener('blur', stopPanning)
    return () => {
      window.removeEventListener('pointerup', stopPanning)
      window.removeEventListener('blur', stopPanning)
    }
  }, [stopPanning])
  const [polygon, setPolygon] = useState<Point[]>([])
  const polygonRef = useRef<Point[]>([])
  const pendingText = useRef<Point | null>(null)
  const [textAt, setTextAt] = useState<Point | null>(null)
  const [textValue, setTextValue] = useState('')
  const [caretOn, setCaretOn] = useState(true)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!textAt) {
      setCaretOn(true)
      return
    }
    setCaretOn(true)
    const timer = setInterval(() => setCaretOn((on) => !on), 530)
    return () => clearInterval(timer)
  }, [textAt, textValue])
  const [hoverFlag, setHoverFlag] = useState<{ cp: ControlPoint; x: number; y: number } | null>(null)
  const [hoverCrew, setHoverCrew] = useState<{ id: string; x: number; y: number } | null>(null)
  const [hoverSquad, setHoverSquad] = useState<{ id: string; x: number; y: number } | null>(null)
  const [pinnedSquadId, setPinnedSquadId] = useState<string | null>(null)
  const fitted = useRef<string>('')

  const routes = layer.routes ?? []
  const visibleRoutes = routes.filter((r) => ui.visibleRoutes.includes(r.id))
  const cpsById = new Map(layer.controlPoints.map((cp) => [cp.id, cp]))
  const visibleCps = visibleRoutes.flatMap((r) => r.cps)
  const deploymentCps = layer.controlPoints
    .filter((cp) => cp.radius <= 5)
    .map((cp) => cp.id)
  const activeCps = [...new Set([...visibleCps, ...deploymentCps])]
    .map((id) => cpsById.get(id))
    .filter(Boolean)

  const imageUrl = map.images ? dataUrl(`maps/${map.images.image}`) : null
  const image = useMapImage(imageUrl)
  const mapW = map.images?.width ?? 2048
  const mapH = map.images?.height ?? 2048
  const stageFrame = stage.frame ?? allowedFrame
  const clockOn = stage.timeEnabled !== false
  const frameView = (frame: StageFrame) => {
    const size = clamp(frame.size, 0.03, 1)
    const scale = Math.min(box.w / (mapW * size), box.h / (mapH * size))
    return {
      scale,
      x: box.w / 2 - (frame.x + size / 2) * mapW * scale,
      y: box.h / 2 - (frame.y + size / 2) * mapH * scale,
    }
  }
  const fullMapFit = Math.min(box.w / mapW, box.h / mapH)
  const minZoom = Math.max(0.02, fullMapFit * 0.4)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setBox({ w: Math.max(320, r.width), h: Math.max(240, r.height) })
      setBoxReady(true)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (!boxReady) return
    const key = `${map.id}:${preview ? 'preview' : 'edit'}:${layer.protectionAreas?.length ?? 0}`
    const previousBox = viewBoxRef.current
    if (fitted.current === key) {
      if (previousBox.w !== box.w || previousBox.h !== box.h) {
        setView((current) => {
          const centerX = (previousBox.w / 2 - current.x) / (mapW * current.scale)
          const centerY = (previousBox.h / 2 - current.y) / (mapH * current.scale)
          return {
            scale: current.scale,
            x: box.w / 2 - centerX * mapW * current.scale,
            y: box.h / 2 - centerY * mapH * current.scale,
          }
        })
        viewBoxRef.current = box
      }
      return
    }
    fitted.current = key
    viewBoxRef.current = box
    const frame = stage.frame ?? allowedFrame
    const isDefaultFrame = frame.x === 0 && frame.y === 0 && frame.size === 1
    const protectionPoints = isDefaultFrame && !preview
      ? (layer.protectionAreas ?? []).flatMap((area) => area.points)
      : []
    const normalized = protectionPoints.map((point) => worldToDisplayNorm(point.x, point.z, layer.world))
    const outside = normalized.some((point) => point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)
    if (!outside) {
      setView(frameView(frame))
      return
    }
    const minX = Math.min(0, ...normalized.map((point) => point.x))
    const maxX = Math.max(1, ...normalized.map((point) => point.x))
    const minY = Math.min(0, ...normalized.map((point) => point.y))
    const maxY = Math.max(1, ...normalized.map((point) => point.y))
    const scale = Math.min(box.w / ((maxX - minX) * mapW), box.h / ((maxY - minY) * mapH))
    setView({
      scale,
      x: box.w / 2 - ((minX + maxX) / 2) * mapW * scale,
      y: box.h / 2 - ((minY + maxY) / 2) * mapH * scale,
    })
  }, [box, boxReady, map.id, mapW, mapH, preview, stage.frame, layer.protectionAreas, layer.restrictedAreas, allowedFrame.x, allowedFrame.y, allowedFrame.size])

  // Warm the base game-icon cache once per layer/assets change. Per-plan
  // tinted variants are loaded lazily when rendered; they must not force a
  // full icon sweep on every roster or vehicle edit.
  useEffect(() => {
    const jobs: Promise<void>[] = []
    for (const faction of Object.values(layer.factions)) {
      const path = cpFlag(assets, faction.key)
      if (path) jobs.push(preloadAsset(path))
    }
    const neutralFlag = cpFlag(assets, undefined)
    if (neutralFlag) jobs.push(preloadAsset(neutralFlag))
    for (const v of layer.vehicles) {
      const path = vehicleIconPath(assets, v)
      if (path) jobs.push(preloadAsset(path))
    }
    for (const path of Object.values(assets.markers)) jobs.push(preloadAsset(path))
    for (const path of Object.values(assets.orders)) jobs.push(preloadAsset(path))
    let alive = true
    Promise.all(jobs).then(() => alive && setTick((t) => t + 1))
    return () => {
      alive = false
    }
  }, [assets, layer])

  const mapCoords = useCallback((clientX?: number, clientY?: number) => {
    const st = stageRef.current
    if (!st) return { x: 0, y: 0 }
    let p = st.getPointerPosition()
    if (clientX !== undefined && clientY !== undefined) {
      const rect = st.container().getBoundingClientRect()
      p = { x: clientX - rect.left, y: clientY - rect.top }
    }
    if (!p) return { x: 0, y: 0 }
    return { x: (p.x - view.x) / view.scale, y: (p.y - view.y) / view.scale }
  }, [view])

  // Screen-normalized pointer -> world-normalized plan coordinate.
  const toNorm = useCallback((p: { x: number; y: number }): Point => unmirrorNorm({ x: p.x / mapW, y: p.y / mapH }), [mapW, mapH])
  const normToScreen = useCallback((p: Point): Point => {
    const r = mirrorNorm(p)
    return { x: r.x * mapW, y: r.y * mapH }
  }, [mapW, mapH])

  const clientToFrameNorm = useCallback((clientX: number, clientY: number): Point => {
    const p = mapCoords(clientX, clientY)
    return { x: p.x / mapW, y: p.y / mapH }
  }, [mapCoords, mapW, mapH])

  useEffect(() => {
    const next = stage.frame ?? allowedFrame
    frameDraftRef.current = next
    setFrameDraft(next)
  }, [stage.id, stage.frame?.x, stage.frame?.y, stage.frame?.size, allowedFrame.x, allowedFrame.y, allowedFrame.size])

  useEffect(() => {
    if (!frameDrag) return
    const move = (e: PointerEvent) => {
      const p = clientToFrameNorm(e.clientX, e.clientY)
      const s = frameDrag.frame
      const dx = p.x - frameDrag.startX
      const dy = p.y - frameDrag.startY
      const min = 0.03
      let x = s.x
      let y = s.y
      let size = s.size
      const right = s.x + s.size
      const bottom = s.y + s.size
      if (frameDrag.mode === 'move') {
        x = clamp(s.x + dx, 0, 1 - s.size)
        y = clamp(s.y + dy, 0, 1 - s.size)
      } else if (frameDrag.mode === 'e') {
        size = clamp(s.size + dx, min, 1 - s.x)
      } else if (frameDrag.mode === 'w') {
        x = clamp(s.x + dx, 0, right - min)
        size = right - x
      } else if (frameDrag.mode === 's') {
        size = clamp(s.size + dy, min, 1 - s.y)
      } else if (frameDrag.mode === 'n') {
        y = clamp(s.y + dy, 0, bottom - min)
        size = bottom - y
      } else if (frameDrag.mode === 'se') {
        size = clamp(s.size + Math.max(dx, dy), min, Math.min(1 - s.x, 1 - s.y))
      } else if (frameDrag.mode === 'nw') {
        size = clamp(s.size + Math.max(-dx, -dy), min, Math.min(right, bottom))
        x = right - size
        y = bottom - size
      } else if (frameDrag.mode === 'ne') {
        size = clamp(s.size + Math.max(dx, -dy), min, Math.min(1 - s.x, bottom))
        y = bottom - size
      } else if (frameDrag.mode === 'sw') {
        size = clamp(s.size + Math.max(-dx, dy), min, Math.min(right, 1 - s.y))
        x = right - size
      }
      const next = { x, y, size }
      frameDraftRef.current = next
      setFrameDraft(next)
    }
    const up = () => {
      planner.updateStage(stage.id, { frame: frameDraftRef.current })
      setFrameDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [frameDrag, clientToFrameNorm, planner, stage.id])

  const commit = useCallback((el: DrawElement) => {
    planner.addElement(el)
    useUI.getState().setSelected(null, null)
  }, [planner])

  const base = useCallback(() => {
    const state = useUI.getState()
    return {
      id: `el_${Math.random().toString(36).slice(2, 9)}`,
      color: state.color,
      width: state.width,
      opacity: state.opacity,
      dash: state.dash,
      outline: state.drawOutline,
      fillOpacity: state.fillOpacity,
    }
  }, [])

  const onWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault()
    suppressClick.current = true
    const st = stageRef.current
    if (!st) return
    const pointer = st.getPointerPosition()
    if (!pointer) return
    const dir = e.evt.deltaY > 0 ? 0.9 : 1.1
    setView((current) => {
      const old = current.scale
      const next = clamp(old * dir, minZoom, 20)
      const wx = (pointer.x - current.x) / old
      const wy = (pointer.y - current.y) / old
      return { scale: next, x: pointer.x - wx * next, y: pointer.y - wy * next }
    })
  }

  const zoomBy = (factor: number) => {
    const old = view.scale
    const next = clamp(old * factor, minZoom, 20)
    const cx = box.w / 2
    const cy = box.h / 2
    const wx = (cx - view.x) / old
    const wy = (cy - view.y) / old
    setView({ scale: next, x: cx - wx * next, y: cy - wy * next })
  }

  const resetView = () => {
    setView(frameView(stage.frame ?? allowedFrame))
  }

  const commitShape = (kind: ShapeKind, a: Point, b: Point) => {
    const state = useUI.getState()
    if (kind === 'ruler') {
      commit({ ...base(), type: 'ruler', a, b } as DrawElement)
    } else if (kind === 'line') {
      commit({
        ...base(),
        type: 'line',
        a,
        b,
        arrow: state.tool === 'arrow' ? (state.arrowBoth ? 'both' : 'end') : 'none',
        dash: state.dash,
      } as DrawElement)
    } else {
      commit({
        ...base(),
        type: kind,
        a,
        b,
        fill: state.fillShapes,
        fillOpacity: state.fillOpacity,
      } as DrawElement)
    }
  }

  const eraseAtPointer = () => {
    const st = stageRef.current
    const pointer = st?.getPointerPosition()
    if (!st || !pointer) return
    let node: Konva.Node | null = st.getIntersection(pointer)
    while (node && node !== st) {
      const id = node.id()
      if (id.startsWith('veh_')) {
        planner.clearVehicleMove(id.slice(4))
        return
      }
      if (stage.elements.some((element) => element.id === id)) {
        planner.removeElement(id)
        useUI.getState().setSelected(null, null)
        return
      }
      node = node.getParent()
    }
  }

  const cancelDrawing = () => {
    setDraft(null)
    setPendingShape(null)
    pointerDown.current = false
    polygonRef.current = []
    setPolygon([])
    pendingText.current = null
    setTextAt(null)
    setTextValue('')
    addingText.current = false
    erasing.current = false
  }

  const onStageDown = (e: KonvaEventObject<MouseEvent>) => {
    if (e.evt.button === 2) return
    suppressClick.current = false
    const st = stageRef.current
    if (!st) return
    if (e.evt.button === 1) {
      e.evt.preventDefault()
      const p = st.getPointerPosition()
      if (!p) return
      panStart.current = { px: p.x, py: p.y, wx: (p.x - view.x) / view.scale, wy: (p.y - view.y) / view.scale }
      panMoved.current = false
      panMiddle.current = true
      setPanning(false)
      return
    }
    const state = useUI.getState()
    const tool = state.tool
    if (tool === 'select' && e.evt.shiftKey && e.evt.button === 0) {
      // Shift-drag on an already-selected vehicle is a route drag, not a
      // marquee. Let the vehicle's native drag establish the route from its
      // move-start position.
      const selectedHit = vehicleAt(e.evt.clientX, e.evt.clientY)
      if (selectedHit && state.selectedIds.includes(`veh_${selectedHit.id}`)) return
      const p = st.getPointerPosition()
      if (!p) return
      const box = { x1: p.x, y1: p.y, x2: p.x, y2: p.y }
      marqueeRef.current = box
      setMarquee(box)
      return
    }
    if (tool === 'select') {
      if (e.target !== st) return
      const p = st.getPointerPosition()
      if (!p) return
      panStart.current = { px: p.x, py: p.y, wx: (p.x - view.x) / view.scale, wy: (p.y - view.y) / view.scale }
      panMoved.current = false
      setPanning(false)
      return
    }
    if (tool === 'erase') {
      erasing.current = true
      state.setSelected(null, null)
      eraseAtPointer()
      return
    }
    const pos = mapCoords()
    if (tool === 'text') {
      pendingText.current = toNorm(pos)
      return
    }
    if (isMarkerTool(tool)) {
      commit({
        ...base(),
        type: 'icon',
        at: toNorm(pos),
        icon: tool === 'marker_enemy' ? state.enemyMarkerIcon : state.markerIcon,
        rotation: 0,
        size: 0.022,
        affiliation: markerAffiliation(tool),
      } as DrawElement)
      return
    }
    if (tool === 'polygon') {
      const n = toNorm(pos)
      const current = polygonRef.current
      if (current.length > 2) {
        const first = current[0]
        if (Math.hypot(first.x - n.x, first.y - n.y) < 0.012) {
          finishPolygon()
          return
        }
      }
      const previous = current[current.length - 1]
      if (previous && Math.hypot(previous.x - n.x, previous.y - n.y) < 0.003) return
      const next = [...current, n]
      polygonRef.current = next
      setPolygon(next)
      return
    }
    if (tool === 'pen') {
      setDraft({ kind: 'pen', points: [toNorm(pos)] })
      pointerDown.current = true
      return
    }
    if (['line', 'arrow', 'ruler', 'rect', 'ellipse'].includes(tool)) {
      const kind: ShapeKind = tool === 'rect' ? 'rect' : tool === 'ellipse' ? 'ellipse' : tool === 'ruler' ? 'ruler' : 'line'
      const current = pendingRef.current
      if (current) {
        const a = current.points[0]
        const b = toNorm(pos)
        commitShape(current.kind, a, b)
        setPendingShape(null)
        setDraft(null)
        pointerDown.current = false
        return
      }
      const start = toNorm(pos)
      setPendingShape({ kind, points: [start, start] })
      pointerDown.current = true
    }
  }

  const onStageMove = (e: KonvaEventObject<MouseEvent>) => {
    if (marqueeRef.current) {
      const st = stageRef.current
      const p = st?.getPointerPosition()
      if (!st || !p) return
      const box = { ...marqueeRef.current, x2: p.x, y2: p.y }
      marqueeRef.current = box
      setMarquee(box)
      if (Math.abs(box.x2 - box.x1) >= 3 && Math.abs(box.y2 - box.y1) >= 3) {
        const ids = vehiclesInMarquee(box)
        const current = useUI.getState().selectedIds
        if (ids.length !== current.length || ids.some((id) => !current.includes(id))) {
          useUI.getState().selectMany(ids, 'vehicle')
        }
      }
      return
    }
    if (!preview && ui.tool === 'select' && !panStart.current && !pendingRef.current && !draft) {
      const hit = vehicleAt(e.evt.clientX, e.evt.clientY)
      const nextId = hit?.id ?? null
      const nextSource = nextId ? 'map' : null
      const current = useUI.getState()
      if (current.hoveredVehicleId !== nextId || current.hoveredVehicleSource !== nextSource) {
        current.setHoveredVehicle(nextId, nextSource)
      }
    }
    if (erasing.current) {
      eraseAtPointer()
      return
    }
    if (panStart.current) {
      const st = stageRef.current
      const p = st?.getPointerPosition()
      if (!st || !p) return
      const dx = p.x - panStart.current.px
      const dy = p.y - panStart.current.py
      if (Math.abs(dx) + Math.abs(dy) > 2) {
        panMoved.current = true
        suppressClick.current = true
        setPanning(true)
      }
      setView((v) => ({
        ...v,
        x: p.x - panStart.current!.wx * v.scale,
        y: p.y - panStart.current!.wy * v.scale,
      }))
      return
    }
    if (pendingRef.current) {
      const current = pendingRef.current
      const n = toNorm(mapCoords())
      let end = n
      if (e.evt.shiftKey) {
        const start = current.points[0]
        const dx = n.x - start.x
        const dy = n.y - start.y
        if (current.kind === 'rect' || current.kind === 'ellipse') {
          const size = Math.max(Math.abs(dx), Math.abs(dy))
          end = {
            x: start.x + (dx < 0 ? -size : size),
            y: start.y + (dy < 0 ? -size : size),
          }
        } else {
          const length = Math.hypot(dx, dy)
          const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
          end = { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length }
        }
      }
      setPendingShape({ ...current, points: [current.points[0], end] })
      return
    }
    if (!draft) return
    const n = toNorm(mapCoords())
    if (draft.kind === 'pen' && pointerDown.current) {
      const last = draft.points[draft.points.length - 1]
      const minStep = 1.2 / (mapW * view.scale)
      if (Math.hypot(n.x - last.x, n.y - last.y) > minStep) {
        setDraft({ ...draft, points: [...draft.points, n] })
      }
    }
  }

  const onStageUp = (e?: KonvaEventObject<MouseEvent>) => {
    if (e?.evt.button === 2) {
      cancelDrawing()
      return
    }
    erasing.current = false
    if (marqueeRef.current) {
      const box = marqueeRef.current
      marqueeRef.current = null
      setMarquee(null)
      const width = Math.abs(box.x2 - box.x1)
      const height = Math.abs(box.y2 - box.y1)
      if (width < 3 || height < 3) {
        const hit = e ? vehicleAt(e.evt.clientX, e.evt.clientY) : null
        const id = hit ? `veh_${hit.id}` : null
        if (id && useUI.getState().selectedIds.includes(id)) useUI.getState().setPrimarySelected(id, 'vehicle')
        return
      }
      useUI.getState().selectMany(vehiclesInMarquee(box), 'vehicle')
      return
    }
    if (panStart.current) {
      const moved = panMoved.current
      const middle = panMiddle.current
      panStart.current = null
      panMoved.current = false
      panMiddle.current = false
      setPanning(false)
      if (!moved && !middle) useUI.getState().setSelected(null, null)
      return
    }
    if (pendingText.current && useUI.getState().tool === 'text') {
      const pos = pendingText.current
      pendingText.current = null
      setTextAt(pos)
      setTextValue('')
      return
    }
    if (pendingRef.current) {
      const current = pendingRef.current
      const [a, b] = current.points
      if (Math.hypot(a.x - b.x, a.y - b.y) > 0.006) {
        commitShape(current.kind, a, b)
        setPendingShape(null)
        setDraft(null)
      }
      pointerDown.current = false
      return
    }
    if (!draft) return
    if (draft.kind === 'pen' && draft.points.length > 2) {
      commit({ ...base(), type: 'pen', points: draft.points } as DrawElement)
    }
    setDraft(null)
    pointerDown.current = false
  }

  const finishPolygon = () => {
    const points = polygonRef.current
    if (points.length <= 2) return
    commit({ ...base(), type: 'polygon', points, fill: ui.fillShapes } as DrawElement)
    polygonRef.current = []
    setPolygon([])
  }

  const addingText = useRef(false)
  const addText = () => {
    if (addingText.current) return
    addingText.current = true
    if (!textAt || !textValue.trim()) {
      setTextAt(null)
      addingText.current = false
      return
    }
    commit({
      ...base(),
      type: 'text',
      at: textAt,
      text: textValue.trim(),
      fontSize: ui.textSize / mapW,
      bold: ui.textBold,
      italic: ui.textItalic,
      underline: ui.textUnderline,
      outline: ui.textOutline,
    } as DrawElement)
    setTextAt(null)
    setTextValue('')
    setTimeout(() => { addingText.current = false }, 50)
  }

  useEffect(() => {
    setPendingShape(null)
    setDraft(null)
    pointerDown.current = false
    if (ui.tool !== 'polygon' && polygonRef.current.length) {
      polygonRef.current = []
      setPolygon([])
    }
    if (ui.tool !== 'text') {
      pendingText.current = null
      setTextAt(null)
    }
  }, [ui.tool])

  useEffect(() => {
    setDraft(null)
    setPendingShape(null)
    pointerDown.current = false
    polygonRef.current = []
    setPolygon([])
    pendingText.current = null
    setTextAt(null)
  }, [stage.id])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      if (typing) return
      if (e.key === 'Escape') {
        cancelDrawing()
        useUI.getState().setSelected(null, null)
      }
      if (e.key === 'Enter' && ui.tool === 'polygon') finishPolygon()
      if ((e.key === 'Delete' || e.key === 'Backspace') && ui.selectedId) {
        if (ui.selectedKind === 'element') {
          planner.removeElement(ui.selectedId)
          useUI.getState().setSelected(null, null)
          setHoverSquad(null)
          setHoverFlag(null)
          setPinnedSquadId(null)
        } else if (ui.selectedKind === 'vehicle') {
          const plan = usePlanner.getState().plan
          const current = plan?.stages.find((s) => s.id === plan.activeStageId)
          const vehicleId = ui.selectedId.replace(/^veh_/, '')
          const turns = current?.turns?.[vehicleId] ?? []
          if (turns.length) planner.setVehicleTurns(vehicleId, turns.slice(0, -1))
          else {
            planner.clearVehicleMove(vehicleId)
            useUI.getState().setSelected(null, null)
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) planner.redo()
        else planner.undo()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        planner.redo()
      }
    }
    window.addEventListener('keydown', down)
    return () => {
      window.removeEventListener('keydown', down)
    }
  }, [ui.tool, ui.selectedId, ui.selectedKind, planner, polygon])

  const stageIndex = plan.stages.findIndex((s) => s.id === stage.id)
  const baseVehiclePos = (v: VehicleSpawn) => {
    for (let i = stageIndex - 1; i >= 0; i--) {
      const move = plan.stages[i].moves[v.id]
      if (move) return move
    }
    return { x: v.x, z: v.z, rotation: v.rotation }
  }
  const vehiclePosition = (v: VehicleSpawn) => stage.moves[v.id] ?? baseVehiclePos(v)

  const selectedVehicle = useMemo(() => {
    if (ui.selectedKind !== 'vehicle') return null
    return layer.vehicles.find((v) => `veh_${v.id}` === ui.selectedId) ?? null
  }, [layer.vehicles, ui.selectedId, ui.selectedKind])

  const selectedSquadId = useMemo(() => {
    if (ui.selectedKind !== 'element') return null
    const element = stage.elements.find(
      (item): item is Extract<DrawElement, { type: 'squad' }> => item.id === ui.selectedId && item.type === 'squad',
    )
    return element?.squadId ?? null
  }, [stage.elements, ui.selectedId, ui.selectedKind])

  const selectedElement = useMemo(() => {
    if (ui.selectedKind !== 'element') return null
    return stage.elements.find((element) => element.id === ui.selectedId) ?? null
  }, [stage.elements, ui.selectedId, ui.selectedKind])

  const transformerRef = useRef<Konva.Transformer>(null)
  const rotateConnectorRef = useRef<Konva.Line>(null)
  const transformMode = useRef<'rotate' | 'resize'>('resize')
  const liveRotation = useRef(0)
  const [rotateConnector, setRotateConnector] = useState<number[]>([])

  const updateRotateConnector = (syncState = false) => {
    const transformer = transformerRef.current
    const node = transformer?.nodes()[0] as Konva.Rect | undefined
    if (!node) {
      if (syncState) setRotateConnector([])
      return
    }
    const width = node.width() * Math.abs(node.scaleX())
    const height = node.height() * Math.abs(node.scaleY())
    const rad = (node.rotation() * Math.PI) / 180
    const sin = Math.sin(rad)
    const cos = Math.cos(rad)
    const topX = node.x() + sin * (height / 2)
    const topY = node.y() - cos * (height / 2)
    const offset = 27 / view.scale
    const points = [
      topX,
      topY,
      topX + sin * offset,
      topY - cos * offset,
    ]
    rotateConnectorRef.current?.points(points)
    rotateConnectorRef.current?.getLayer()?.batchDraw()
    if (syncState) setRotateConnector(points)
  }

  useEffect(() => {
    const transformer = transformerRef.current
    if (!transformer) return
    const stage = stageRef.current
    const node = !preview && ui.tool === 'select' && selectedElement && !isIconElement(selectedElement)
      ? stage?.findOne(`#${selectedElement.id}`)
      : null
    transformer.nodes(node ? [node] : [])
    transformer.getLayer()?.batchDraw()
    if (node && selectedElement?.type === 'rect') {
      requestAnimationFrame(() => updateRotateConnector(true))
    } else {
      setRotateConnector([])
    }
  }, [preview, selectedElement, ui.tool, stage.elements, view.scale, view.x, view.y])

  const selectedVehiclePos = selectedVehicle ? vehiclePosition(selectedVehicle) : null

  const selectedScreen = selectedVehiclePos
    ? (() => {
        const p = worldToDisplayNorm(selectedVehiclePos.x, selectedVehiclePos.z, layer.world)
        return { x: p.x * mapW * view.scale + view.x, y: p.y * mapH * view.scale + view.y }
      })()
    : null

  const pointerAngle = useCallback((clientX: number, clientY: number) => {
    const el = wrapRef.current
    if (!el || !selectedVehiclePos) return 0
    const rect = el.getBoundingClientRect()
    const p = worldToDisplayNorm(selectedVehiclePos.x, selectedVehiclePos.z, layer.world)
    // The app shell is CSS-scaled; convert internal view coordinates to client pixels.
    const k = rect.width / (el.clientWidth || rect.width)
    const cx = rect.left + (p.x * mapW * view.scale + view.x) * k
    const cy = rect.top + (p.y * mapH * view.scale + view.y) * k
    return (Math.atan2(clientY - cy, clientX - cx) * 180) / Math.PI + 90
  }, [selectedVehiclePos, layer.world, mapW, mapH, view])

  const rotateFromPointer = useCallback((clientX: number, clientY: number, individual = false) => {
    if (!selectedVehicle || !selectedVehiclePos || !rotateStart.current) return
    let delta = pointerAngle(clientX, clientY) - rotateStart.current.angle
    while (delta > 180) delta -= 360
    while (delta < -180) delta += 360
    const rotation = (rotateStart.current.rotation + delta + 720) % 360
    setPreviewRotation(rotation)
    const multi = multiRotateRef.current
    if (multi && multi.starts.length > 1 && individual) {
      for (const start of multi.starts) {
        planner.moveVehicle(start.id, {
          x: start.x,
          z: start.z,
          rotation: (start.rotation + delta + 720) % 360,
        })
      }
      return
    }
    if (multi && multi.starts.length > 1) {
      const radians = (delta * Math.PI) / 180
      const cos = Math.cos(radians)
      const sin = Math.sin(radians)
      for (const start of multi.starts) {
        const x = start.x - multi.pivotX
        const z = start.z - multi.pivotZ
        planner.moveVehicle(start.id, {
          x: multi.pivotX + x * cos + z * sin,
          z: multi.pivotZ - x * sin + z * cos,
          rotation: (start.rotation + delta + 720) % 360,
        })
      }
      return
    }
    planner.moveVehicle(selectedVehicle.id, {
      x: selectedVehiclePos.x,
      z: selectedVehiclePos.z,
      rotation,
    })
  }, [selectedVehicle, selectedVehiclePos, pointerAngle, planner])

  const vehicleVisible = (v: VehicleSpawn) => {
    if (isHiddenVehicle(v.template)) return false
    if (ui.hiddenVehicleIds.includes(v.id)) return false
    if (isRallyExpired(v, stage.time)) return false
    if (v.requiredTeam) {
      const cp = layer.controlPoints.find((item) => item.id === v.cp)
      if (!cp || captureTeam(plan, cp) !== v.requiredTeam) return false
    }
    if (isVehicleHiddenByBounds(v, layer.world)) return false
    if (ui.startingOnly && !v.atStart) return false
    if (v.category !== 'objective' && v.team !== null && v.team !== plan.side && !ui.showEnemy) return false
    if (isStaticAssetVehicle(v) && !ui.showAssets) return false

    return ui.showVehicles
  }

  const iconSize = iconSizeOverride ?? ui.iconSize
  const iconScale = (1 / view.scale) * screenScale
  const strokeScale = screenScale / Math.sqrt(Math.max(view.scale, 0.01))
  function vehicleAt(clientX: number, clientY: number): VehicleSpawn | null {
    const p = mapCoords(clientX, clientY)
    let best: VehicleSpawn | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    let bestDepth = -1
    for (const vehicle of layer.vehicles.filter(vehicleVisible)) {
      const pos = vehiclePosition(vehicle)
      const d = worldToDisplayNorm(pos.x, pos.z, layer.world)
      const s = vehicle.category === 'objective' ? CACHE_ICON_PX * iconScale * iconSize : vehicleIconPx(vehicle.category) * iconScale * iconSize * VEHICLE_ICON_SCALE * (vehicle.category === 'kit' ? 0.5 : 1)
      const dx = p.x - d.x * mapW
      const dy = p.y - d.y * mapH
      const distance = Math.hypot(dx, dy)
      const radius = Math.max(6 / view.scale, s * 0.55)
      if (distance > radius) continue
      const depth = d.y * mapW + d.x
      if (distance < bestDistance - 0.5 || (Math.abs(distance - bestDistance) <= 0.5 && depth > bestDepth)) {
        best = vehicle
        bestDistance = distance
        bestDepth = depth
      }
    }
    return best
  }

  const vehiclesInMarquee = (box: { x1: number; y1: number; x2: number; y2: number }): string[] => {
    const left = Math.min(box.x1, box.x2)
    const right = Math.max(box.x1, box.x2)
    const top = Math.min(box.y1, box.y2)
    const bottom = Math.max(box.y1, box.y2)
    const ids: string[] = []
    for (const vehicle of layer.vehicles.filter(vehicleVisible)) {
      const pos = vehiclePosition(vehicle)
      const point = worldToDisplayNorm(pos.x, pos.z, layer.world)
      const x = point.x * mapW * view.scale + view.x
      const y = point.y * mapH * view.scale + view.y
      if (x >= left && x <= right && y >= top && y <= bottom) ids.push(`veh_${vehicle.id}`)
    }
    return ids
  }

  const stageCursor = panning ? 'grabbing' : ui.tool === 'select' ? 'default' : 'crosshair'

  const commitElementTransform = (node: Konva.Node, el: DrawElement) => {
    const transform = node.getTransform()
    const point = (x: number, y: number): Point => {
      const mapped = transform.point({ x, y })
      return toNorm({ x: mapped.x, y: mapped.y })
    }
    let patch: Partial<DrawElement> = {}
    let finalPosition: Point = { x: 0, y: 0 }
    if (el.type === 'pen') {
      patch = { points: el.points.map((p) => { const s = normToScreen(p); return point(s.x, s.y) }) }
    } else if (el.type === 'polygon') {
      patch = { points: el.points.map((p) => { const s = normToScreen(p); return point(s.x, s.y) }) }
    } else if (el.type === 'line' || el.type === 'ruler') {
      const a = normToScreen(el.a)
      const b = normToScreen(el.b)
      patch = { a: point(a.x, a.y), b: point(b.x, b.y) }
    } else if (el.type === 'rect') {
      const rect = node as Konva.Rect
      const center = toNorm({ x: node.x(), y: node.y() })
      const width = rect.width() * Math.abs(node.scaleX())
      const height = rect.height() * Math.abs(node.scaleY())
      const halfW = width / mapW / 2
      const halfH = height / mapH / 2
      const rotation = transformMode.current === 'rotate' ? liveRotation.current : (el.rotation ?? node.rotation())
      patch = {
        a: { x: center.x - halfW, y: center.y - halfH },
        b: { x: center.x + halfW, y: center.y + halfH },
        rotation,
      }
      finalPosition = normToScreen(center)
    } else if (el.type === 'ellipse') {
      const ellipse = node as Konva.Ellipse
      const center = point(0, 0)
      const rx = (ellipse.radiusX() * Math.abs(node.scaleX())) / mapW
      const ry = (ellipse.radiusY() * Math.abs(node.scaleY())) / mapH
      const rotation = transformMode.current === 'rotate' ? liveRotation.current : (el.rotation ?? node.rotation())
      patch = {
        a: { x: center.x - rx, y: center.y - ry },
        b: { x: center.x + rx, y: center.y + ry },
        rotation,
      }
      finalPosition = normToScreen(center)
    } else if (el.type === 'text') {
      const boxH = Math.max(10, el.fontSize * mapW) * 2
      patch = {
        at: toNorm({
          x: node.x(),
          y: el.box ? node.y() + boxH / 2 : node.y(),
        }),
        scaleX: node.scaleX(),
        scaleY: node.scaleY(),
      }
      finalPosition = normToScreen(patch.at ?? el.at)
    }
    node.position(finalPosition)
    node.scaleX(1)
    node.scaleY(1)
    node.rotation('rotation' in patch ? patch.rotation ?? 0 : 0)
    planner.updateElement(el.id, patch)
  }

  const drawElementNode = (el: DrawElement, outlineOnly = false) => {
    const selected = !outlineOnly && !preview && ui.selectedIds.includes(el.id)
    const color = outlineOnly ? '#000000' : selected ? '#fbbf24' : el.color
    const sw = Math.max(0.25, (el.width + (outlineOnly ? 2.4 : 0)) * strokeScale)
    const outline = el.type === 'text' ? el.outline !== false : el.outline === true
    const common = {
      id: outlineOnly ? `${el.id}__outline` : el.id,
      draggable: !outlineOnly && ui.tool === 'select',
      listening: !outlineOnly && (ui.tool === 'select' || ui.tool === 'erase' || (isMarkerTool(ui.tool) && el.type === 'icon')),
      opacity: outlineOnly ? Math.min(1, el.opacity) : el.opacity,
      onMouseDown: (e: KonvaEventObject<MouseEvent>) => {
        if (isMarkerTool(ui.tool) && el.type === 'icon') e.cancelBubble = true
      },
      onContextMenu: (e: KonvaEventObject<MouseEvent>) => {
        if (isMarkerTool(ui.tool) && el.type === 'icon') {
          e.evt.preventDefault()
          e.cancelBubble = true
          planner.removeElement(el.id)
        }
      },
      onClick: (e: KonvaEventObject<MouseEvent>) => {
        if (e.evt.button !== 0) return
        if (ui.tool !== 'select' && ui.tool !== 'erase') return
        e.cancelBubble = true
        if (ui.tool === 'erase') {
          planner.removeElement(el.id)
          useUI.getState().setSelected(null, null)
        } else if (e.evt.altKey && ui.selectedIds.includes(el.id)) {
          useUI.getState().setPrimarySelected(el.id, 'element')
        } else if (e.evt.ctrlKey || e.evt.metaKey) {
          useUI.getState().toggleSelected(el.id, 'element')
        } else {
          useUI.getState().setSelected(el.id, 'element')
        }
      },
      onTransformEnd: (e: KonvaEventObject<Event>) => {
        if (!isIconElement(el)) commitElementTransform(e.target, el)
      },
      onDragEnd: (e: KonvaEventObject<DragEvent>) => {
        const node = e.target
        let dx = node.x() / mapW
        let dy = node.y() / mapH
        if (el.type === 'text' || el.type === 'icon' || el.type === 'unit' || el.type === 'squad') {
          const at = normToScreen(el.at)
          dx = (node.x() - at.x) / mapW
          dy = (node.y() - at.y) / mapH
        } else if (el.type === 'rect') {
          const a = normToScreen(el.a)
          const b = normToScreen(el.b)
          dx = (node.x() - (a.x + b.x) / 2) / mapW
          dy = (node.y() - (a.y + b.y) / 2) / mapH
        } else if (el.type === 'ellipse') {
          const a = normToScreen(el.a)
          const b = normToScreen(el.b)
          dx = (node.x() - (a.x + b.x) / 2) / mapW
          dy = (node.y() - (a.y + b.y) / 2) / mapH
        }
        const worldDx = dx
        const worldDy = -dy
        const patch = (() => {
          if (el.type === 'text' || el.type === 'icon' || el.type === 'unit' || el.type === 'squad') {
            return { at: { x: el.at.x + worldDx, y: el.at.y + worldDy } }
          }
          if (el.type === 'line' || el.type === 'ruler' || el.type === 'rect' || el.type === 'ellipse') {
            return {
              a: { x: el.a.x + worldDx, y: el.a.y + worldDy },
              b: { x: el.b.x + worldDx, y: el.b.y + worldDy },
            }
          }
          if (el.type === 'pen' || el.type === 'polygon') {
            return { points: el.points.map((p) => ({ x: p.x + worldDx, y: p.y + worldDy })) }
          }
          return {}
        })()
        node.position({ x: 0, y: 0 })
        planner.updateElement(el.id, patch)
      },
    }

    switch (el.type) {
      case 'pen':
        return (
          <Line
            key={el.id}
            {...common}
            points={el.points.flatMap((p) => { const s = normToScreen(p); return [s.x, s.y] })}
            stroke={color}
            strokeWidth={sw}
            lineCap="round"
            lineJoin="round"
            tension={0.35}
            hitStrokeWidth={14}
          />
        )
      case 'line': {
        const a = normToScreen(el.a)
        const b = normToScreen(el.b)
        const dx = b.x - a.x
        const dy = b.y - a.y
        const len = Math.hypot(dx, dy) || 1
        const ux = dx / len
        const uy = dy / len
        const px = -uy
        const py = ux
        const capThickness = 1.2 * strokeScale
        const cap = (x: number, y: number, direction: number) => {
          const cx = x + ux * direction * capThickness / 2
          const cy = y + uy * direction * capThickness / 2
          return (
            <Line
              points={[cx - px * sw / 2, cy - py * sw / 2, cx + px * sw / 2, cy + py * sw / 2]}
              stroke="#000000"
              strokeWidth={capThickness}
              lineCap="butt"
              listening={false}
            />
          )
        }
        return (
          <Group key={el.id} {...common}>
            <Arrow
              points={[a.x, a.y, b.x, b.y]}
              stroke={color}
              fill={color}
              strokeWidth={sw}
              lineCap={outlineOnly ? 'butt' : undefined}
              pointerLength={el.arrow === 'none' ? 0 : el.width * 5 * strokeScale}
              pointerWidth={el.arrow === 'none' ? 0 : el.width * 4.4 * strokeScale}
              pointerAtBeginning={el.arrow === 'both'}
              pointerAtEnding={el.arrow !== 'none'}
              dash={el.dash ? [sw * 3, sw * 2.4] : undefined}
              hitStrokeWidth={16}
            />
            {outlineOnly && el.arrow !== 'both' && cap(a.x, a.y, -1)}
            {outlineOnly && el.arrow === 'none' && cap(b.x, b.y, 1)}
          </Group>
        )
      }
      case 'ruler': {
        const a = normToScreen(el.a)
        const b = normToScreen(el.b)
        const dx = b.x - a.x
        const dy = b.y - a.y
        const len = Math.hypot(dx, dy) || 1
        const nx = (-dy / len) * 7 * strokeScale
        const ny = (dx / len) * 7 * strokeScale
        const meters = Math.round(Math.hypot(el.b.x - el.a.x, el.b.y - el.a.y) * layer.world)
        return (
          <Group key={el.id} {...common}>
            <Line
              points={[a.x, a.y, b.x, b.y]}
              stroke={color}
              strokeWidth={Math.max(1, sw * 0.8)}
              lineCap={outlineOnly ? 'square' : undefined}
              dash={el.dash ? [sw * 3, sw * 2.4] : undefined}
            />
            <Line points={[a.x - nx, a.y - ny, a.x + nx, a.y + ny]} stroke={color} strokeWidth={sw} />
            <Line points={[b.x - nx, b.y - ny, b.x + nx, b.y + ny]} stroke={color} strokeWidth={sw} />
            <Text
              x={(a.x + b.x) / 2 - 50 * iconScale}
              y={(a.y + b.y) / 2 - 18 * iconScale}
              width={100 * iconScale}
              align="center"
              text={`${meters} m`}
              fontSize={10 * iconScale}
              fontFamily="Inter, Segoe UI, sans-serif"
              fontStyle="bold"
              fill={color}
              stroke="rgba(2,6,4,0.92)"
              strokeWidth={3 * iconScale}
              fillAfterStrokeEnabled
              listening={false}
            />
          </Group>
        )
      }
      case 'rect': {
        const a = normToScreen(el.a)
        const b = normToScreen(el.b)
        const width = Math.abs(b.x - a.x)
        const height = Math.abs(b.y - a.y)
        return (
          <Rect
            key={el.id}
            {...common}
            x={(a.x + b.x) / 2}
            y={(a.y + b.y) / 2}
            offsetX={width / 2}
            offsetY={height / 2}
            width={width}
            height={height}
            rotation={el.rotation ?? 0}
            stroke={color}
            strokeWidth={sw}
            dash={el.dash ? [sw * 3, sw * 2.4] : undefined}
            fill={el.fill ? withAlpha(color, el.fillOpacity ?? 1) : undefined}
          />
        )
      }
      case 'ellipse': {
        const a = normToScreen(el.a)
        const b = normToScreen(el.b)
        return (
          <Ellipse
            key={el.id}
            {...common}
            x={(a.x + b.x) / 2}
            y={(a.y + b.y) / 2}
            radiusX={Math.abs(b.x - a.x) / 2}
            radiusY={Math.abs(b.y - a.y) / 2}
            rotation={el.rotation ?? 0}
            stroke={color}
            strokeWidth={sw}
            dash={el.dash ? [sw * 3, sw * 2.4] : undefined}
            fill={el.fill ? withAlpha(color, el.fillOpacity ?? 1) : undefined}
          />
        )
      }
      case 'polygon':
        return (
          <Line
            key={el.id}
            {...common}
            points={el.points.flatMap((p) => { const s = normToScreen(p); return [s.x, s.y] })}
            closed
            stroke={color}
            strokeWidth={sw}
            fill={el.fill ? withAlpha(color, el.fillOpacity ?? 1) : undefined}
            dash={el.dash ? [sw * 3, sw * 2.4] : undefined}
            hitStrokeWidth={14}
          />
        )
      case 'text': {
        const at = normToScreen(el.at)
        const fontSize = Math.max(10, el.fontSize * mapW)
        const bold = el.bold ?? true
        const italic = el.italic ?? false
        const fontStyle = labelFontStyle(bold, italic)
        if (el.box) {
          const lines = el.text.split('\n')
          const lineHeight = fontSize * 1.25
          const boxW = Math.max(120, Math.max(...lines.map((line) => measureLabel(line, fontSize, bold, italic))) + 18)
          const boxH = Math.max(fontSize * 2, lineHeight * lines.length + fontSize * 0.75)
          return (
            <Group key={el.id} {...common} x={at.x} y={at.y - boxH / 2} scaleX={el.scaleX ?? 1} scaleY={el.scaleY ?? 1}>
              <Rect
                width={boxW}
                height={boxH}
                fill={withAlpha(el.color, 0.16)}
                stroke={el.color}
                strokeWidth={sw}
                cornerRadius={3}
              />
              <Text
                x={9}
                y={boxH / 2}
                width={boxW - 18}
                text={el.text}
                fontSize={fontSize}
                fontFamily="Inter, Segoe UI, sans-serif"
                fontStyle={fontStyle}
                textDecoration={el.underline ? 'underline' : undefined}
                lineHeight={1.25}
                fill={el.color}
                stroke={outline ? 'rgba(3,7,5,0.85)' : undefined}
                strokeWidth={outline ? Math.max(1.5, fontSize * 0.09) : 0}
                fillAfterStrokeEnabled
                offsetY={(lineHeight * lines.length) / 2}
                perfectDrawEnabled={false}
              />
            </Group>
          )
        }
        return (
          <Text
            key={el.id}
            {...common}
            x={at.x}
            y={at.y}
            text={el.text}
            fontSize={fontSize}
            fontFamily="Inter, Segoe UI, sans-serif"
            fontStyle={fontStyle}
            textDecoration={el.underline ? 'underline' : undefined}
            fill={color}
            stroke={outline ? 'rgba(3,7,5,0.85)' : undefined}
            strokeWidth={outline ? Math.max(2, el.fontSize * mapW * 0.12) : 0}
            fillAfterStrokeEnabled
            offsetY={(el.fontSize * mapW) / 2}
            scaleX={el.scaleX ?? 1}
            scaleY={el.scaleY ?? 1}
            perfectDrawEnabled={false}
          />
        )
      }
      case 'squad': {
        const at = normToScreen(el.at)
        const r = (SQUAD_ICON_PX / 2) * iconScale * iconSize
        const commander = el.squadNumber === 0
        const liveIndex = plan.roster.squads.findIndex((squad) => squad.id === el.squadId)
        const squadNumber = commander ? 0 : liveIndex >= 0 ? liveIndex + 1 : el.squadNumber
        const squadColor = commander ? '#2563eb' : liveIndex >= 0 ? plan.roster.squads[liveIndex].color : el.squadColor
        const icon = commander ? assets.commander : assets.squads[String(squadNumber)]
        return (
          <Group
            key={el.id}
            {...common}
            opacity={1}
            x={at.x}
            y={at.y}
            onMouseEnter={() => setHoverSquad({ id: el.squadId, x: at.x, y: at.y })}
            onMouseMove={() => {
              const pointer = stageRef.current?.getPointerPosition()
              if (pointer) setHoverSquad({ id: el.squadId, x: pointer.x, y: pointer.y })
            }}
            onMouseLeave={() => setHoverSquad(null)}
          >
            <Circle radius={r} fill="rgba(0,0,0,0.001)" />
            {!(commander && icon) && (
              <Circle
                radius={r * 0.82}
                fill={commander ? '#2563eb' : '#07110a'}
                stroke="#07110a"
                strokeWidth={1.2 * iconScale}
                listening={false}
              />
            )}
            {icon ? (
              commander ? (
                <KonvaImage image={assetImage(icon)} x={-r} y={-r} width={r * 2} height={r * 2} listening={false} />
              ) : (
                <KonvaImage image={tintedAssetImage(icon, squadColor)} x={-r} y={-r} width={r * 2} height={r * 2} listening={false} />
              )
            ) : (
              <Text
                text={commander ? '★' : String(squadNumber)}
                x={-r}
                y={-r * 0.66}
                width={r * 2}
                align="center"
                fontSize={r * 1.1}
                fontFamily="Inter, Segoe UI, sans-serif"
                fontStyle="bold"
                fill={commander ? '#facc15' : '#f8fafc'}
                listening={false}
              />
            )}
            {selected && (
              <Circle radius={r} stroke="#fbbf24" strokeWidth={3 * iconScale} listening={false} />
            )}
          </Group>
        )
      }
      case 'icon': {
        const at = normToScreen(el.at)
        const markerPx = MARKER_ICON_PX * iconScale * iconSize
        return (
          <Group
            key={el.id}
            {...common}
            x={at.x}
            y={at.y}
            rotation={el.rotation}
            onTransformEnd={(e) => {
              const node = e.target
              const rotation = node.rotation()
              node.rotation(0)
              node.scaleX(1)
              node.scaleY(1)
              planner.updateElement(el.id, { rotation })
            }}
          >
            <Circle radius={markerPx * 0.62} fill="rgba(0,0,0,0.001)" />
            {selected && (
              <Rect
                x={-markerPx / 2 - 3 * iconScale}
                y={-markerPx / 2 - 3 * iconScale}
                width={markerPx + 6 * iconScale}
                height={markerPx + 6 * iconScale}
                stroke="#fbbf24"
                strokeWidth={2 * iconScale}
                cornerRadius={2 * iconScale}
                listening={false}
              />
            )}
            <MarkerGlyph icon={el.icon} color={color} size={markerPx} />
          </Group>
        )
      }
      case 'unit': {
        const uColor = selected ? '#fbbf24' : affiliationColor(el.affiliation)
        const at = normToScreen(el.at)
        return (
          <Group key={el.id} {...common} x={at.x} y={at.y} rotation={el.affiliation === 'hostile' ? 45 : 0}>
            <Circle radius={el.size * mapW * 0.62} fill="rgba(0,0,0,0.001)" />
            <IconGlyph icon={glyphFor('marker', el.unit)} color={uColor} size={el.size * mapW} x={0} y={0} />
          </Group>
        )
      }
      default:
        return null
    }
  }

  const draftNode = () => {
    if (!draft) return null
    const sw = Math.max(0.25, ui.width * strokeScale)
    if (draft.kind === 'pen') {
      return (
        <Line
          points={draft.points.flatMap((p) => { const s = normToScreen(p); return [s.x, s.y] })}
          stroke={ui.color}
          strokeWidth={sw}
          lineCap="round"
          tension={0.35}
          opacity={0.85}
        />
      )
    }
    if (draft.points.length < 2) return null
    const [a0, b0] = draft.points
    const a = normToScreen(a0)
    const b = normToScreen(b0)
    if (draft.kind === 'line') {
      return (
        <Arrow
          points={[a.x, a.y, b.x, b.y]}
          stroke={ui.color}
          fill={ui.color}
          strokeWidth={sw}
          pointerLength={ui.tool === 'arrow' ? ui.width * 5 * strokeScale : 0}
          pointerWidth={ui.tool === 'arrow' ? ui.width * 4.4 * strokeScale : 0}
          pointerAtBeginning={ui.tool === 'arrow' && ui.arrowBoth}
          dash={ui.dash ? [sw * 3, sw * 2] : undefined}
          opacity={0.85}
        />
      )
    }
    if (draft.kind === 'rect') {
      return (
        <Rect
          x={Math.min(a.x, b.x)}
          y={Math.min(a.y, b.y)}
          width={Math.abs(b.x - a.x)}
          height={Math.abs(b.y - a.y)}
          stroke={ui.color}
          strokeWidth={sw}
          dash={[6, 4]}
          opacity={0.85}
        />
      )
    }
    return (
      <Ellipse
        x={(a.x + b.x) / 2}
        y={(a.y + b.y) / 2}
        radiusX={Math.abs(b.x - a.x) / 2}
        radiusY={Math.abs(b.y - a.y) / 2}
        stroke={ui.color}
        strokeWidth={sw}
        dash={[6, 4]}
        opacity={0.85}
      />
    )
  }

  const pendingNode = () => {
    if (!pending) return null
    const [a0, b0] = pending.points
    const a = normToScreen(a0)
    const b = normToScreen(b0)
    const sw = Math.max(0.25, ui.width * strokeScale)
    if (pending.kind === 'line') {
      return (
        <Arrow
          points={[a.x, a.y, b.x, b.y]}
          stroke={ui.color}
          fill={ui.color}
          strokeWidth={sw}
          pointerLength={ui.tool === 'arrow' ? ui.width * 5 * strokeScale : 0}
          pointerWidth={ui.tool === 'arrow' ? ui.width * 4.4 * strokeScale : 0}
          pointerAtBeginning={ui.tool === 'arrow' && ui.arrowBoth}
          dash={ui.dash ? [sw * 3, sw * 2] : undefined}
          opacity={0.85}
          listening={false}
        />
      )
    }
    if (pending.kind === 'ruler') {
      return (
        <Group listening={false}>
          <Line
            points={[a.x, a.y, b.x, b.y]}
            stroke={ui.color}
            strokeWidth={sw}
            opacity={0.85}
            dash={ui.dash ? [sw * 3, sw * 2.4] : undefined}
          />
          <Text
            x={(a.x + b.x) / 2 - 50 * iconScale}
            y={(a.y + b.y) / 2 - 18 * iconScale}
            width={100 * iconScale}
            align="center"
            text={`${Math.round(Math.hypot(b0.x - a0.x, b0.y - a0.y) * layer.world)} m`}
            fontSize={10 * iconScale}
            fontFamily="Inter, Segoe UI, sans-serif"
            fontStyle="bold"
            fill={ui.color}
            listening={false}
          />
        </Group>
      )
    }
    if (pending.kind === 'rect') {
      return (
        <Rect
          x={Math.min(a.x, b.x)}
          y={Math.min(a.y, b.y)}
          width={Math.abs(b.x - a.x)}
          height={Math.abs(b.y - a.y)}
          stroke={ui.color}
          fill={ui.fillShapes ? withAlpha(ui.color, ui.fillOpacity) : undefined}
          strokeWidth={sw}
          dash={[6, 4]}
          opacity={0.85}
          listening={false}
        />
      )
    }
    return (
      <Ellipse
        x={(a.x + b.x) / 2}
        y={(a.y + b.y) / 2}
        radiusX={Math.abs(b.x - a.x) / 2}
        radiusY={Math.abs(b.y - a.y) / 2}
        stroke={ui.color}
        fill={ui.fillShapes ? withAlpha(ui.color, ui.fillOpacity) : undefined}
        strokeWidth={sw}
        dash={[6, 4]}
        opacity={0.85}
        listening={false}
      />
    )
  }

  const squadColors = plan.roster.squads.map((s) => ({ id: s.id, color: s.color }))


  const addVehicleTurn = (vehicle: VehicleSpawn, world: { x: number; z: number }): number | null => {
    const move = stage.moves[vehicle.id]
    if (!move) return null
    const existing = stage.turns?.[vehicle.id] ?? []
    const path = [baseVehiclePos(vehicle), ...existing, move]
    let bestIndex = existing.length
    let bestDistance = Number.POSITIVE_INFINITY
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i]
      const b = path[i + 1]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const lengthSq = dx * dx + dz * dz || 1
      const t = Math.max(0, Math.min(1, ((world.x - a.x) * dx + (world.z - a.z) * dz) / lengthSq))
      const px = a.x + t * dx
      const pz = a.z + t * dz
      const distance = Math.hypot(world.x - px, world.z - pz)
      if (distance < bestDistance) {
        bestDistance = distance
        bestIndex = i
      }
    }
    planner.checkpoint()
    planner.setVehicleTurns(vehicle.id, [
      ...existing.slice(0, bestIndex),
      world,
      ...existing.slice(bestIndex),
    ])
    return bestIndex
  }

  const updateVehicleTurn = (vehicleId: string, index: number, world: { x: number; z: number }) => {
    const existing = [...(stage.turns?.[vehicleId] ?? [])]
    existing[index] = world
    planner.setVehicleTurns(vehicleId, existing)
  }

  useEffect(() => {
    if (!dragNewTurn) return
    const move = (event: PointerEvent) => {
      const point = mapCoords(event.clientX, event.clientY)
      const world = displayNormToWorld({ x: point.x / mapW, y: point.y / mapH }, layer.world)
      const next = { ...dragNewTurnRef.current!, x: world.x, z: world.z }
      dragNewTurnRef.current = next
      setDragNewTurn(next)
    }
    const finish = () => {
      const current = dragNewTurnRef.current
      if (current) updateVehicleTurn(current.vehicleId, current.index, { x: current.x, z: current.z })
      dragNewTurnRef.current = null
      setDragNewTurn(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
  }, [dragNewTurn?.vehicleId, dragNewTurn?.index, mapCoords, mapW, mapH, layer.world])

  return (
    <div
      ref={wrapRef}
      className="relative h-full w-full overflow-hidden bg-[#080c0a]"
      style={{ cursor: preview ? 'default' : stageCursor, pointerEvents: preview ? 'none' : undefined }}
      onPointerDown={() => {
        setFrameSelected(false)
        setPinnedSquadId(null)
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/pr-squad')) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(e) => {
        const squadId = e.dataTransfer.getData('text/pr-squad')
        if (!squadId) return
        e.preventDefault()
        const st = stageRef.current
        const commander = squadId === 'commander'
        const index = plan.roster.squads.findIndex((s) => s.id === squadId)
        const squad = commander ? null : plan.roster.squads[index]
        if (!st || (!commander && !squad)) return
        st.setPointersPositions(e.nativeEvent)
        const pointer = st.getPointerPosition()
        if (!pointer) return
        const norm = toNorm({
          x: (pointer.x - view.x) / view.scale,
          y: (pointer.y - view.y) / view.scale,
        })
        const el = {
          ...base(),
          type: 'squad',
          at: norm,
          squadId,
          squadNumber: commander ? 0 : index + 1,
          squadColor: commander ? '#2563eb' : squad!.color,
          size: 0.012,
        } as DrawElement
        planner.addElement(el)
        useUI.getState().setSelected(el.id, 'element')
      }}
    >
      <Stage
        ref={stageRef}
        width={box.w}
        height={box.h}
        listening={!preview}
        scaleX={view.scale}
        scaleY={view.scale}
        x={view.x}
        y={view.y}
        onWheel={onWheel}
        onMouseDown={onStageDown}
        onMouseMove={(e) => onStageMove(e)}
        onMouseUp={onStageUp}
        onClick={(e) => {
          if (e.evt.button !== 0 || preview || ui.tool !== 'select' || e.evt.shiftKey) return
          if (suppressClick.current) {
            suppressClick.current = false
            return
          }
          const st = stageRef.current
          let node: Konva.Node | null = e.target
          let vehicleNode = false
          while (node && node !== st) {
            if (node.id().startsWith('veh_')) { vehicleNode = true; break }
            node = node.getParent()
          }
          if (vehicleNode) {
            const hit = vehicleAt(e.evt.clientX, e.evt.clientY)
            if (hit) {
              if (e.evt.altKey && ui.selectedIds.includes(`veh_${hit.id}`)) useUI.getState().setPrimarySelected(`veh_${hit.id}`, 'vehicle')
              else if (e.evt.ctrlKey || e.evt.metaKey) useUI.getState().toggleSelected(`veh_${hit.id}`, 'vehicle')
              else useUI.getState().setSelected(`veh_${hit.id}`, 'vehicle')
              useUI.getState().setRightTab('assets')
              return
            }
          }
          if (e.target === st) useUI.getState().setSelected(null, null)
        }}
        onMouseLeave={() => {
          erasing.current = false
          stopPanning()
          marqueeRef.current = null
          setMarquee(null)
          ui.setHoveredVehicle(null, null)
        }}
        onContextMenu={(e) => {
          e.evt.preventDefault()
          cancelDrawing()
        }}
      >
        <Layer listening={false}>
          {image ? (
            <KonvaImage image={image} width={mapW} height={mapH} />
          ) : (
            <Rect width={mapW} height={mapH} fill="#0d1410" />
          )}
        </Layer>

        <Layer listening={false}>
          {ui.showProtection && (layer.protectionAreas ?? []).map((area, index) => {
            if (area.points.length < 3) return null
            const points = area.points.flatMap((point) => {
              const p = worldToDisplayNorm(point.x, point.z, layer.world)
              return [p.x * mapW, p.y * mapH]
            })
            const color = area.team === plan.side ? '#ef4444' : area.team === 1 || area.team === 2 ? '#38bdf8' : '#fbbf24'
            return (
              <Line
                key={`protection-${index}`}
                points={points}
                closed
                fill={withAlpha(color, 0.22)}
                stroke={withAlpha(color, 0.85)}
                strokeWidth={1.5 * iconScale}
                listening={false}
              />
            )
          })}
          {ui.showRestricted && restrictedHoles(layer.restrictedAreas, layer.world) > 0 && (
            <Shape
              listening={false}
              sceneFunc={(context) => {
                const ctx = (context as unknown as { _context: CanvasRenderingContext2D })._context
                ctx.save()
                ctx.beginPath()
                ctx.rect(0, 0, mapW, mapH)
                for (const area of layer.restrictedAreas ?? []) {
                  if (area.points.length < 3) continue
                  const points = area.points.map((point) => worldToDisplayNorm(point.x, point.z, layer.world))
                  const minX = Math.min(...points.map((point) => point.x))
                  const maxX = Math.max(...points.map((point) => point.x))
                  const minY = Math.min(...points.map((point) => point.y))
                  const maxY = Math.max(...points.map((point) => point.y))
                  // A full-map boundary area is the outer playable bounds, not a
                  // restriction. Adding it after the base rect would invert the fill.
                  if ((layer.restrictedAreas ?? []).length > 1
                    && area.points.length === 4
                    && minX <= 0.001 && maxX >= 0.999 && minY <= 0.001 && maxY >= 0.999) continue
                  points.forEach((point, index) => {
                    if (index === 0) ctx.moveTo(point.x * mapW, point.y * mapH)
                    else ctx.lineTo(point.x * mapW, point.y * mapH)
                  })
                  ctx.closePath()
                }
                ctx.fillStyle = 'rgba(0, 0, 0, 0.48)'
                ctx.fill('evenodd')
                ctx.restore()
              }}
            />
          )}
          {ui.showRestricted && restrictedOutside(layer.restrictedAreas, layer.world).map((points, index) => (
            <Shape
              key={`restricted-outside-${index}`}
              listening={false}
              sceneFunc={(context) => {
                const ctx = (context as unknown as { _context: CanvasRenderingContext2D })._context
                ctx.save()
                ctx.beginPath()
                points.forEach((point, pointIndex) => {
                  if (pointIndex === 0) ctx.moveTo(point.x * mapW, point.y * mapH)
                  else ctx.lineTo(point.x * mapW, point.y * mapH)
                })
                ctx.closePath()
                ctx.fillStyle = 'rgba(0, 0, 0, 0.48)'
                ctx.fill()
                ctx.restore()
              }}
            />
          ))}
        </Layer>

        <Layer>
          {ui.showDrawings && stage.elements
            .filter((el) => ['pen', 'line', 'ruler', 'rect', 'ellipse', 'polygon'].includes(el.type) && (el as { outline?: boolean }).outline)
            .map((el) => drawElementNode(el, true))}
          {ui.showDrawings && stage.elements.filter((el) => !isIconElement(el)).map((el) => drawElementNode(el))}
          {polygon.length > 0 && (
            <Line
              points={polygon.flatMap((p) => { const s = normToScreen(p); return [s.x, s.y] })}
              stroke={ui.color}
              strokeWidth={Math.max(0.25, ui.width * iconScale)}
              dash={[8, 5]}
              closed={false}
              listening={false}
            />
          )}
          {polygon.length > 0 && (() => {
            const first = normToScreen(polygon[0])
            return (
              <Circle
                x={first.x}
                y={first.y}
                radius={5 * iconScale}
                fill="#fbbf24"
                stroke="#07110a"
                strokeWidth={2 * iconScale}
                listening={false}
              />
            )
          })()}
          {draftNode()}
          {pendingNode()}
          {selectedElement?.type === 'rect' && (
            <Line
              ref={rotateConnectorRef}
              points={rotateConnector}
              stroke="#fbbf24"
              strokeWidth={2 * iconScale}
              listening={false}
            />
          )}
          <Transformer
            ref={transformerRef}
            rotateEnabled={selectedElement?.type !== 'text'}
            flipEnabled={false}
            borderEnabled={selectedElement?.type !== 'rect'}
            borderStroke="#fbbf24"
            borderStrokeWidth={2 * iconScale}
            anchorStroke="#fde68a"
            anchorStrokeWidth={1 * iconScale}
            anchorFill="#fbbf24"
            anchorSize={12 * iconScale}
            anchorCornerRadius={2 * iconScale}
            padding={3 * iconScale}
            rotateAnchorOffset={24 * iconScale}
            onTransform={() => {
              if (transformMode.current === 'rotate') {
                liveRotation.current = transformerRef.current?.nodes()[0]?.rotation() ?? 0
              }
              updateRotateConnector(false)
            }}
            onTransformStart={() => {
              transformMode.current = transformerRef.current?.getActiveAnchor() === 'rotater' ? 'rotate' : 'resize'
              liveRotation.current = selectedElement && 'rotation' in selectedElement
                ? selectedElement.rotation ?? 0
                : 0
            }}
          />
        </Layer>

        <Layer listening={ui.tool === 'select'}>
          {ui.showFlags && layer.mode !== 'gpm_insurgency' && visibleRoutes.flatMap((route) => {
            const routeIndex = routes.findIndex((item) => item.id === route.id)
            const color = routeColor(routeIndex)
            const groups = groupRoute(layer, route)
              .map((group) => group.cps.filter((cp) => !ui.hiddenCps.includes(cp.id)))
              .filter((group) => group.length > 0)
            const points = groups.map((group) => group.length === 1
              ? group[0]
              : {
                  x: group.reduce((sum, cp) => sum + cp.x, 0) / group.length,
                  z: group.reduce((sum, cp) => sum + cp.z, 0) / group.length,
                })
            const lines: React.ReactNode[] = []
            for (let i = 1; i < points.length; i++) {
              const a = worldToDisplayNorm(points[i - 1].x, points[i - 1].z, layer.world)
              const b = worldToDisplayNorm(points[i].x, points[i].z, layer.world)
              lines.push(
                <Line
                  key={`lane-${route.id}-${i}`}
                  points={[a.x * mapW, a.y * mapH, b.x * mapW, b.y * mapH]}
                  stroke={color}
                  strokeWidth={2.5 * iconScale}
                  opacity={0.45}
                  lineJoin="round"
                  lineCap="round"
                  listening={false}
                />,
              )
            }
            if (layer.mode === 'gpm_cq') {
              groups.forEach((group, groupIndex) => {
                if (group.length < 2) return
                const hub = points[groupIndex]
                const b = worldToDisplayNorm(hub.x, hub.z, layer.world)
                group.forEach((cp) => {
                  const a = worldToDisplayNorm(cp.x, cp.z, layer.world)
                  lines.push(
                    <Line
                      key={`parallel-${route.id}-${groupIndex}-${cp.id}`}
                      points={[a.x * mapW, a.y * mapH, b.x * mapW, b.y * mapH]}
                      stroke={color}
                      strokeWidth={1.5 * iconScale}
                      opacity={0.85}
                      dash={[6 * iconScale, 4 * iconScale]}
                      lineCap="round"
                      listening={false}
                    />,
                  )
                })
              })
            }
            return lines
          })}
          {ui.showFlags && (layer.caches ?? []).map((cache, i) => {
            const icon = assets.markers.cache_objective
            if (!icon) return null
            const p = worldToDisplayNorm(cache.x, cache.z, layer.world)
            const size = CACHE_ICON_PX * 0.5 * iconScale * iconSize
            const outline = size + 4 * iconScale
            const hovered = hoveredCache === i
            return (
              <Group
                key={`cache-${i}`}
                x={p.x * mapW}
                y={p.y * mapH}
                listening
                onMouseEnter={() => setHoveredCache(i)}
                onMouseLeave={() => setHoveredCache(null)}
              >
                <KonvaImage
                  image={tintedAssetImage(icon, '#07110a')}
                  x={-outline / 2}
                  y={-outline / 2}
                  width={outline}
                  height={outline}
                />
                <KonvaImage
                  image={tintedAssetImage(icon, '#ff1a1a')}
                  x={-size / 2}
                  y={-size / 2}
                  width={size}
                  height={size}
                />

              </Group>
            )
          })}
          {ui.showFlags && activeCps.map((cp) => {
            if (!cp || ui.hiddenCps.includes(cp.id)) return null
            const p = worldToDisplayNorm(cp.x, cp.z, layer.world)
            const radius = (cp.radius / layer.world) * mapW
            const team = captureTeam(plan, cp)
            const key = team ? layer.factions[String(team)]?.key : undefined
            const flagPath = cpFlag(assets, key)
            const img = flagPath ? assetImage(flagPath) : null
            const w = FLAG_ICON_PX * iconScale * iconSize
            const ratio = img && img.width && img.height ? img.height / img.width : 1
            const h = w * Math.min(1, Math.max(0.4, ratio))
            const index = routes.findIndex((route) => route.cps.includes(cp.id))
            const color = routeColor(Math.max(0, index))
            const hovered = ui.hoveredCpId === cp.id
            return (
              <Group
                key={cp.id}
                x={p.x * mapW}
                y={p.y * mapH}
                onClick={(e) => {
                  if (ui.tool !== 'select' || !isCapturable(cp)) return
                  e.cancelBubble = true
                  planner.cycleFlagTeam(cp.id, team)
                }}
                onMouseEnter={() => {
                  ui.setHoveredCp(cp.id, 'map')
                  setHoverFlag({
                    cp,
                    x: p.x * mapW * view.scale + view.x,
                    y: p.y * mapH * view.scale + view.y,
                  })
                }}
                onMouseLeave={() => {
                  ui.setHoveredCp(null)
                  setHoverFlag(null)
                }}
              >
                <Circle radius={w * 0.55} fill="rgba(0,0,0,0.001)" />
                <Rect
                  x={-w * FLAG_ANCHOR_X}
                  y={-h * FLAG_ANCHOR_Y}
                  width={w}
                  height={h}
                  fill="rgba(0,0,0,0.001)"
                />
                {radius > 0 && (
                  <Circle
                    radius={radius}
                    fill={withAlpha(color, 0.08)}
                    stroke={withAlpha(color, 0.45)}
                    strokeWidth={1.5 * iconScale}
                    listening={false}
                  />
                )}
                {hovered && ui.hoveredCpSource === 'routes' && radius > 0 && (
                  <Circle
                    radius={radius}
                    fill={withAlpha('#fbbf24', 0.2)}
                    stroke="#fbbf24"
                    strokeWidth={2.5 * iconScale}
                    listening={false}
                  />
                )}

              </Group>
            )
          })}
        </Layer>

        <Layer imageSmoothingEnabled={false}>
          {(() => {
            const visibleVehicles = layer.vehicles.filter(vehicleVisible).slice().sort((a, b) => {
              const activeA = ui.selectedIds.includes(`veh_${a.id}`) || hoverVehicleId === a.id ? 1 : 0
              const activeB = ui.selectedIds.includes(`veh_${b.id}`) || hoverVehicleId === b.id ? 1 : 0
              if (activeA !== activeB) return activeA - activeB
              const pa = dragVehicle?.id === a.id ? dragVehicle : vehiclePosition(a)
              const pb = dragVehicle?.id === b.id ? dragVehicle : vehiclePosition(b)
              const da = worldToDisplayNorm(pa.x, pa.z, layer.world)
              const db = worldToDisplayNorm(pb.x, pb.z, layer.world)
              return da.y - db.y || da.x - db.x
            })
            const denseLabels = visibleVehicles.length > 12 && (preview || view.scale < 0.9)
            const labelCandidates = visibleVehicles.map((v) => {
              const pos = vehiclePosition(v)
              const p = worldToDisplayNorm(pos.x, pos.z, layer.world)
              const dragged = dragVehicle?.id === v.id
              const dp = dragged ? worldToDisplayNorm(dragVehicle.x, dragVehicle.z, layer.world) : p
              const nodeId = `veh_${v.id}`
              const selected = !preview && ui.selectedIds.includes(nodeId)
              if (isDepotVehicle(v.template)) return null
              const activeLabel = selected || hoverVehicleId === v.id
              // Crate and static-asset labels are map clutter; reveal them only
              // on hover or selection instead of stacking them at dense spawns.
              if ((v.category === 'crate' || v.category === 'asset' || v.category === 'objective') && !activeLabel) return null
              const baseShowName = activeLabel
                || (ui.showVehicleNames && (preview || view.scale >= 0.55) && (!denseLabels || Boolean(plan.claims[v.id])))
              if (!baseShowName) return null
              const s = v.category === 'objective' ? CACHE_ICON_PX * iconScale * iconSize : vehicleIconPx(v.category) * iconScale * iconSize * VEHICLE_ICON_SCALE * (v.category === 'kit' ? 0.5 : 1) * (v.template.startsWith('rallypoint_') ? 0.5 : 1) * (v.category === 'crate' ? 0.75 : 1)
              const labelSize = 9 * iconScale * VEHICLE_TEXT_SCALE * iconSize
              const commanderClaim = plan.claims[v.id] === 'commander'
              const claimIndex = plan.roster.squads.findIndex((q) => q.id === plan.claims[v.id])
              const prefix = commanderClaim ? '[★] ' : claimIndex >= 0 ? `[${claimIndex + 1}] ` : ''
              const nameWidth = Math.max(1, measureLabel(v.label, labelSize))
              const prefixWidth = prefix ? measureLabel(prefix, labelSize) : 0
              const labelLeft = (dp.x * mapW - (nameWidth + prefixWidth) / 2) * view.scale
              const labelLift = v.template.startsWith('paradrop') ? s * 0.2 : 0
              const labelTop = (dp.y * mapH + s * 0.56 - labelSize - labelLift) * view.scale
              const labelRight = labelLeft + (nameWidth + prefixWidth + 3 * iconScale) * view.scale
              const labelBottom = labelTop + labelSize * 1.35 * view.scale
                + (!vehicleReady(v, stage.time, clockOn) ? 14 * iconScale * view.scale : 0)
              const centerX = dp.x * mapW * view.scale
              const centerY = dp.y * mapH * view.scale
              const iconHalf = (s / 2) * view.scale
              const labelY = dp.y * mapH + s * 0.56 - labelLift
              const nameX = dp.x * mapW - nameWidth / 2
              const prefixX = nameX - prefixWidth - 2 * iconScale * VEHICLE_TEXT_SCALE * iconSize
              const ready = vehicleReady(v, stage.time, clockOn)
              const delayRemaining = vehicleDelayRemaining(v, stage.time, clockOn)
              const labelColor = selected || (ui.hoveredVehicleSource === 'assets' && hoverVehicleId === v.id) ? (ready ? '#fbbf24' : '#94a3b8') : vehicleColor(v, plan, squadColors)
              const node = activeLabel ? null : (
                <Group key={`vehicle-label-${v.id}`} listening={false}>
                  {!ready && (
                    <Text
                      text={formatTime(delayRemaining)}
                      fontSize={10 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      fontFamily="Inter, Segoe UI, sans-serif"
                      fontStyle="bold"
                      fill="#94a3b8"
                      stroke="rgba(2,6,4,0.92)"
                      strokeWidth={3 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      fillAfterStrokeEnabled
                      y={labelY + 11 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      width={100 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      align="center"
                      x={dp.x * mapW - 50 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                    />
                  )}
                  {prefix && (
                    <Text
                      text={prefix}
                      fontSize={labelSize}
                      fontFamily="Inter, Segoe UI, sans-serif"
                      fontStyle="bold"
                      fill={labelColor}
                      stroke={MAP_TEXT_OUTLINE}
                      strokeWidth={MAP_TEXT_OUTLINE_PX * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      fillAfterStrokeEnabled
                      y={labelY}
                      x={prefixX}
                    />
                  )}
                  <Text
                    text={v.label}
                    fontSize={labelSize}
                    fontFamily="Inter, Segoe UI, sans-serif"
                    fontStyle="bold"
                    fill={labelColor}
                    stroke={MAP_TEXT_OUTLINE}
                    strokeWidth={MAP_TEXT_OUTLINE_PX * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                    fillAfterStrokeEnabled
                    y={labelY}
                    x={nameX}
                    width={nameWidth}
                  />
                </Group>
              )
              return {
                id: v.id,
                left: Math.min(labelLeft, centerX - iconHalf),
                top: Math.min(labelTop, centerY - iconHalf),
                right: Math.max(labelRight, centerX + iconHalf),
                bottom: Math.max(labelBottom, centerY + iconHalf),
                priority: hoverVehicleId === v.id ? 0 : selected ? 1 : 2,
                node,
              }
            }).filter(Boolean) as { id: string; left: number; top: number; right: number; bottom: number; priority: number; node: React.ReactNode }[]
            labelCandidates.sort((a, b) => a.priority - b.priority)
            const acceptedLabels: typeof labelCandidates = []
            const labelVisible = new Set<string>()
            for (const candidate of labelCandidates) {
              const overlaps = (other: typeof candidate) =>
                candidate.left < other.right && candidate.right > other.left
                && candidate.top < other.bottom && candidate.bottom > other.top
              const sameOrderCollision = labelCandidates.some((other) =>
                other !== candidate && other.priority === candidate.priority && overlaps(other),
              )
              if (sameOrderCollision || acceptedLabels.some(overlaps)) continue
              acceptedLabels.push(candidate)
              labelVisible.add(candidate.id)
            }
            const vehicleNodes = visibleVehicles.map((v) => {
            const pos = vehiclePosition(v)
            const p = worldToDisplayNorm(pos.x, pos.z, layer.world)
            const move = stage.moves[v.id]
            const color = vehicleColor(v, plan, squadColors)
            const s = v.category === 'objective' ? CACHE_ICON_PX * iconScale * iconSize : vehicleIconPx(v.category) * iconScale * iconSize * VEHICLE_ICON_SCALE * (v.category === 'kit' ? 0.5 : 1) * (v.template.startsWith('rallypoint_') ? 0.5 : 1) * (v.category === 'crate' ? 0.75 : 1)
            const nodeId = `veh_${v.id}`
            const selected = !preview && ui.selectedIds.includes(nodeId)
            const commanderClaim = plan.claims[v.id] === 'commander'
            const claimIndex = plan.roster.squads.findIndex((q) => q.id === plan.claims[v.id])
            const claimPrefix = commanderClaim ? '[★] ' : claimIndex >= 0 ? `[${claimIndex + 1}] ` : ''
            const turns = stage.turns?.[v.id] ?? []
            const base = baseVehiclePos(v)
            const drag = dragVehicle?.id === v.id ? dragVehicle : null
            const ready = vehicleReady(v, stage.time, clockOn)
            const delayRemaining = vehicleDelayRemaining(v, stage.time, clockOn)
            const endpoint = drag ? { x: drag.x, z: drag.z } : move
            const routeTurns = turns.map((turn, index) => {
              if (dragTurn?.vehicleId === v.id && dragTurn.index === index) return { x: dragTurn.x, z: dragTurn.z }
              if (dragNewTurn?.vehicleId === v.id && dragNewTurn.index === index) return { x: dragNewTurn.x, z: dragNewTurn.z }
              return turn
            })
            if (dragNewTurn?.vehicleId === v.id && dragNewTurn.index >= routeTurns.length) {
              routeTurns.push({ x: dragNewTurn.x, z: dragNewTurn.z })
            }
            const displayedTurns = routeTurns
            const route = (move || drag) && endpoint
              ? [base, ...routeTurns, endpoint].map((q) => {
                  const d = worldToDisplayNorm(q.x, q.z, layer.world)
                  return [d.x * mapW, d.y * mapH] as [number, number]
                })
              : []
            const dp = drag ? worldToDisplayNorm(drag.x, drag.z, layer.world) : p
            return (
              <Group
                key={v.id}
                onMouseEnter={() => {
                  const pointer = stageRef.current?.getPointerPosition()
                  if (pointer) setHoverCrew({ id: v.id, x: pointer.x, y: pointer.y })
                }}
                onMouseLeave={() => {
                  setHoverCrew(null)
                }}
                onContextMenu={(e) => {
                  e.evt.preventDefault()
                  e.cancelBubble = true
                  const multi = multiDragRef.current
                  if (multi) {
                    for (const start of multi.starts) {
                      planner.moveVehicle(start.id, { x: start.x, z: start.z, rotation: start.rotation })
                    }
                    multiDragRef.current = null
                    setDragVehicle(null)
                    ;(e.target as Konva.Node).stopDrag()
                    return
                  }
                  const selectedVehicleIds = ui.selectedIds.filter((id) => id.startsWith('veh_'))
                  const targetIds = selectedVehicleIds.length > 1 && selectedVehicleIds.includes(`veh_${v.id}`)
                    ? selectedVehicleIds
                    : [`veh_${v.id}`]
                  for (const targetId of targetIds) {
                    planner.clearVehicleMove(targetId.slice(4))
                  }
                }}
              >
                {route.length > 1 && ui.showVehiclePaths && !ui.hiddenVehiclePaths.includes(v.id) && (
                  <Line
                    points={route.flatMap(([x, y]) => [x, y])}
                    stroke={selected ? '#fbbf24' : color}
                    strokeWidth={(selected ? 3 : 2) * iconScale}
                    opacity={selected ? 1 : 0.82}
                    lineCap="round"
                    lineJoin="round"
                    hitStrokeWidth={20 * iconScale}
                    listening={ui.tool === 'select' && ready && selected}
                    onMouseDown={(e) => {
                      if (e.evt.button !== 0) return
                      if (ui.tool !== 'select' || !ready) return
                      e.cancelBubble = true
                      const m = mapCoords()
                      const world = displayNormToWorld({ x: m.x / mapW, y: m.y / mapH }, layer.world)
                      const index = addVehicleTurn(v, world)
                      if (index === null) return
                      const next = { vehicleId: v.id, index, x: world.x, z: world.z }
                      dragNewTurnRef.current = next
                      setDragNewTurn(next)
                    }}
                  />
                )}
                {selected && ui.showVehiclePaths && !ui.hiddenVehiclePaths.includes(v.id) && displayedTurns.map((turn, i) => {
                  const d = worldToDisplayNorm(turn.x, turn.z, layer.world)
                  return (
                    <Circle
                      key={`turn-${i}`}
                      x={d.x * mapW}
                      y={d.y * mapH}
                      radius={5 * iconScale}
                      fill="#fbbf24"
                      stroke="#07110a"
                      strokeWidth={1.5 * iconScale}
                      draggable={ready}
                      onDragStart={() => planner.checkpoint()}
                      onDragMove={(e) => {
                        const node = e.target
                        const world = displayNormToWorld({ x: node.x() / mapW, y: node.y() / mapH }, layer.world)
                        setDragTurn({ vehicleId: v.id, index: i, x: world.x, z: world.z })
                      }}
                      onDragEnd={(e) => {
                        const node = e.target
                        updateVehicleTurn(v.id, i, displayNormToWorld({ x: node.x() / mapW, y: node.y() / mapH }, layer.world))
                        setDragTurn(null)
                      }}
                      onContextMenu={(e) => {
                        e.evt.preventDefault()
                        e.cancelBubble = true
                        planner.checkpoint()
                        planner.setVehicleTurns(v.id, turns.filter((_, index) => index !== i))
                      }}
                    />
                  )
                })}
                <Group
                  id={nodeId}
                  x={p.x * mapW}
                  y={p.y * mapH}
                  rotation={isDepotVehicle(v.template) || v.category === 'crate' || v.category === 'objective' || v.category === 'kit' || v.template.startsWith('rallypoint_') || v.template.startsWith('paradrop') ? 0 : vehicleSpriteRotation(dragVehicle?.id === v.id ? vehiclePosition(v).rotation : pos.rotation)}
                  draggable={ui.tool === 'select' && ready && !isStaticAssetVehicle(v)}
                  listening={ui.tool === 'select' || ui.tool === 'erase'}
                  opacity={1}
                  onClick={(e) => {
                    if (e.evt.button !== 0) return
                    if (ui.tool === 'erase') {
                      e.cancelBubble = true
                      planner.clearVehicleMove(v.id)
                    } else if (e.evt.shiftKey && selected) {
                      e.cancelBubble = true
                      ui.setPrimarySelected(nodeId, 'vehicle')
                    }
                  }}
                  onDragStart={(e) => {
                    if (marqueeRef.current) {
                      marqueeRef.current = null
                      setMarquee(null)
                    }
                    planner.checkpoint()
                    if (e.evt.shiftKey) {
                      const ids = ui.selectedIds.filter((id) => id.startsWith('veh_'))
                      const targets = ids.length ? ids : [`veh_${v.id}`]
                      for (const id of targets) {
                        const selectedVehicle = layer.vehicles.find((item) => `veh_${item.id}` === id)
                        if (!selectedVehicle || isStaticAssetVehicle(selectedVehicle) || !vehicleReady(selectedVehicle, stage.time, clockOn)) continue
                        const start = vehiclePosition(selectedVehicle)
                        const existingTurns = stage.turns?.[selectedVehicle.id] ?? []
                        planner.setVehicleTurns(selectedVehicle.id, [
                          ...existingTurns,
                          { x: start.x, z: start.z },
                        ])
                      }
                    }
                    const ids = ui.selectedIds.filter((id) => id.startsWith('veh_'))
                    if (ids.includes(nodeId) && ids.length > 1) {
                      const starts = ids.flatMap((id) => {
                        const vehicle = layer.vehicles.find((item) => `veh_${item.id}` === id)
                        if (!vehicle || isStaticAssetVehicle(vehicle) || !vehicleReady(vehicle, stage.time, clockOn)) return []
                        const p = vehiclePosition(vehicle)
                        return [{ id: vehicle.id, x: p.x, z: p.z, rotation: p.rotation }]
                      })
                      multiDragRef.current = { primaryId: v.id, starts }
                    } else {
                      multiDragRef.current = null
                    }
                  }}
                  onDragMove={(e) => {
                    const node = e.target
                    const world = displayNormToWorld({ x: node.x() / mapW, y: node.y() / mapH }, layer.world)
                    const multi = multiDragRef.current
                    if (multi) {
                      const start = multi.starts.find((item) => item.id === v.id)
                      if (start) {
                        const dx = world.x - start.x
                        const dz = world.z - start.z
                        for (const other of multi.starts) {
                          if (other.id === v.id) continue
                          planner.moveVehicle(other.id, { x: other.x + dx, z: other.z + dz, rotation: other.rotation })
                        }
                      }
                    }
                    setDragVehicle({
                      id: v.id,
                      x: world.x,
                      z: world.z,
                      rotation: pos.rotation,
                      screenX: node.x() * view.scale + view.x,
                      screenY: node.y() * view.scale + view.y,
                    })
                  }}
                  onDragEnd={(e) => {
                    const node = e.target
                    const world = displayNormToWorld({ x: node.x() / mapW, y: node.y() / mapH }, layer.world)
                    const multi = multiDragRef.current
                    if (multi) {
                      const start = multi.starts.find((item) => item.id === v.id)
                      if (start) {
                        const dx = world.x - start.x
                        const dz = world.z - start.z
                        for (const item of multi.starts) {
                          planner.moveVehicle(item.id, { x: item.x + dx, z: item.z + dz, rotation: item.rotation })
                        }
                      }
                      multiDragRef.current = null
                    } else {
                      planner.moveVehicle(v.id, { x: world.x, z: world.z, rotation: pos.rotation })
                    }
                    setDragVehicle(null)
                  }}
                  onTransformEnd={(e) => {
                    const node = e.target
                    const rotation = ((node.rotation() % 360) + 360) % 360
                    node.rotation(0)
                    node.scaleX(1)
                    node.scaleY(1)
                    planner.moveVehicle(v.id, { x: pos.x, z: pos.z, rotation: (rotation + 360) % 360 })
                  }}
                >
                  {v.template.startsWith('paradrop') && v.paradropDistance ? (
                    <Arrow
                      points={[0, 0, 0, -(v.paradropDistance / layer.world) * mapH]}
                      rotation={vehicleSpriteRotation(dragVehicle?.id === v.id ? vehiclePosition(v).rotation : pos.rotation)}
                      stroke={color}
                      fill={color}
                      strokeWidth={1.5 * iconScale}
                      dash={[6 * iconScale, 6 * iconScale]}
                      pointerLength={7 * iconScale}
                      pointerWidth={6 * iconScale}
                      opacity={0.8}
                      listening={false}
                    />
                  ) : null}
                  <Circle radius={s * 0.42} fill="rgba(0,0,0,0.001)" />
                  {(() => {
                    const iconPath = vehicleIconPath(assets, v)
                    const selectedColor = selected || (ui.hoveredVehicleSource === 'assets' && hoverVehicleId === v.id) ? (ready ? '#fbbf24' : '#94a3b8') : color
                    if (!iconPath) {
                      return <IconGlyph icon={glyphFor('vehicle', v.category)} color={selectedColor} size={s} x={0} y={0} />
                    }
                    if (v.category === 'objective') {
                      const outline = s + 4 * iconScale
                      return (
                        <>
                          <KonvaImage
                            image={tintedAssetImage(iconPath, '#07110a')}
                            x={-outline / 2}
                            y={-outline / 2}
                            width={outline}
                            height={outline}
                            listening={false}
                          />
                          <KonvaImage
                            image={tintedAssetImage(iconPath, '#ff1a1a')}
                            x={-s / 2}
                            y={-s / 2}
                            width={s}
                            height={s}
                            listening={false}
                          />
                        </>
                      )
                    }
                    if (v.template.startsWith('paradrop')) {
                      const outline = s + 4 * iconScale
                      const y = -s * (45 / 64)
                      return (
                        <>
                          <KonvaImage
                            image={tintedAssetImage(iconPath, '#07110a')}
                            x={-outline / 2}
                            y={y - 2 * iconScale}
                            width={outline}
                            height={outline}
                            listening={false}
                          />
                          <KonvaImage
                            image={tintedAssetImage(iconPath, selectedColor)}
                            x={-s / 2}
                            y={y}
                            width={s}
                            height={s}
                            listening={false}
                          />
                        </>
                      )
                    }
                    return (
                      <KonvaImage
                        image={tintedAssetImage(iconPath, selectedColor)}
                        x={-s / 2}
                        y={v.template.startsWith('paradrop') ? -s * (45 / 64) : -s / 2}
                        width={s}
                        height={s}
                        listening={false}
                      />
                    )
                  })()}
                  {route.length > 1 && selected && ui.showVehiclePaths && !ui.hiddenVehiclePaths.includes(v.id) && (
                    <Line
                      points={route.flatMap(([x, y]) => [x, y])}
                      stroke="rgba(0,0,0,0.001)"
                      strokeWidth={1}
                      hitStrokeWidth={24 * iconScale}
                      listening={ui.tool === 'select' && ready}
                      onMouseDown={(e) => {
                        if (e.evt.button !== 0) return
                        if (ui.tool !== 'select' || !ready) return
                        e.cancelBubble = true
                        const m = mapCoords()
                        const world = displayNormToWorld({ x: m.x / mapW, y: m.y / mapH }, layer.world)
                        const index = addVehicleTurn(v, world)
                        if (index === null) return
                        const next = { vehicleId: v.id, index, x: world.x, z: world.z }
                        dragNewTurnRef.current = next
                        setDragNewTurn(next)
                      }}
                    />
                  )}
                </Group>
              </Group>
            )
            })
            return [...vehicleNodes, ...acceptedLabels.map((candidate) => candidate.node)]
          })()}
        </Layer>

        <Layer imageSmoothingEnabled={false}>
          {ui.showMarkers && stage.elements.filter(isIconElement).map((el) => drawElementNode(el))}
        </Layer>

        <Layer listening={false}>
          {textAt && (() => {
            const at = normToScreen(textAt)
            const fontSize = Math.max(10, ui.textSize)
            const fontStyle = labelFontStyle(ui.textBold, ui.textItalic)
            const caretWidth = Math.max(1, fontSize * 0.07)
            const caretHeight = fontSize * 1.05
            const caretOpacity = caretOn ? 1 : 0
            const caretX = at.x + measureLabel(textValue, fontSize, ui.textBold, ui.textItalic)
            return (
              <>
                {textValue && (
                  <Text
                    x={at.x}
                    y={at.y}
                    text={textValue}
                    fontSize={fontSize}
                    fontFamily="Inter, Segoe UI, sans-serif"
                    fontStyle={fontStyle}
                    textDecoration={ui.textUnderline ? 'underline' : undefined}
                    fill={ui.color}
                    stroke={ui.textOutline ? 'rgba(3,7,5,0.85)' : undefined}
                    strokeWidth={ui.textOutline ? Math.max(2, ui.textSize * 0.12) : 0}
                    fillAfterStrokeEnabled
                    offsetY={fontSize / 2}
                    perfectDrawEnabled={false}
                  />
                )}
                <Rect
                  x={caretX}
                  y={at.y - fontSize / 2}
                  width={caretWidth}
                  height={caretHeight}
                  fill={ui.color}
                  opacity={caretOpacity}
                />
              </>
            )
          })()}
        </Layer>
        <Layer listening={false}>
          {ui.showFlags && activeCps.map((cp) => {
            if (!cp || ui.hiddenCps.includes(cp.id)) return null
            const p = worldToDisplayNorm(cp.x, cp.z, layer.world)
            const team = captureTeam(plan, cp)
            const key = team ? layer.factions[String(team)]?.key : undefined
            const flagPath = cpFlag(assets, key)
            const img = flagPath ? assetImage(flagPath) : null
            const w = FLAG_ICON_PX * iconScale * iconSize
            const ratio = img && img.width && img.height ? img.height / img.width : 1
            const h = w * Math.min(1, Math.max(0.4, ratio))
            const index = routes.findIndex((route) => route.cps.includes(cp.id))
            const color = routeColor(Math.max(0, index))
            return (
              <Group key={`top-flag-${cp.id}`} x={p.x * mapW} y={p.y * mapH} listening={false}>
                {img ? (
                  <KonvaImage
                    image={img}
                    x={-w * FLAG_ANCHOR_X}
                    y={-h * FLAG_ANCHOR_Y}
                    width={w}
                    height={h}
                    listening={false}
                    shadowColor="#020604"
                    shadowBlur={3 * iconScale}
                    shadowOpacity={0.85}
                  />
                ) : (
                  <IconGlyph icon="flag" color={color} size={w} x={0} y={0} />
                )}
              </Group>
            )
          })}
          {ui.showFlags && ui.showLabels && activeCps.map((cp) => {
            if (!cp || ui.hiddenCps.includes(cp.id)) return null
            const p = worldToDisplayNorm(cp.x, cp.z, layer.world)
            const w = FLAG_ICON_PX * iconScale * iconSize
            return (
              <Text
                key={`flag-label-${cp.id}`}
                text={cp.name}
                fontSize={12 * iconScale * iconSize}
                fontFamily="Inter, Segoe UI, sans-serif"
                fontStyle="bold"
                fill={MAP_TEXT_FILL}
                stroke={MAP_TEXT_OUTLINE}
                strokeWidth={MAP_TEXT_OUTLINE_PX * iconScale * iconSize}
                fillAfterStrokeEnabled
                y={p.y * mapH + w * 0.55 - 12 * iconScale * iconSize}
                width={180 * iconScale * iconSize}
                align="center"
                x={p.x * mapW - 90 * iconScale * iconSize}
                listening={false}
              />
            )
          })}
        </Layer>

        <Layer listening={false}>
          {(() => {
            const active = layer.vehicles
              .filter(vehicleVisible)
              .filter((v) => ui.selectedIds.includes(`veh_${v.id}`) || hoverVehicleId === v.id)
            return active.map((v) => {
              const pos = dragVehicle?.id === v.id ? dragVehicle : vehiclePosition(v)
              const p = worldToDisplayNorm(pos.x, pos.z, layer.world)
              const iconPath = vehicleIconPath(assets, v)
              if (!iconPath) return null
              const s = v.category === 'objective' ? CACHE_ICON_PX * iconScale * iconSize : vehicleIconPx(v.category) * iconScale * iconSize * VEHICLE_ICON_SCALE * (v.category === 'kit' ? 0.5 : 1) * (v.template.startsWith('rallypoint_') ? 0.5 : 1) * (v.category === 'crate' ? 0.75 : 1)
              const ready = vehicleReady(v, stage.time, clockOn)
              const delayRemaining = vehicleDelayRemaining(v, stage.time, clockOn)
              const selectedColor = ready ? '#fbbf24' : '#94a3b8'
              const activeFontSize = 9 * iconScale * VEHICLE_TEXT_SCALE * iconSize
              const activeLabelWidth = Math.max(1, measureLabel(v.label, activeFontSize))
              return (
                <Group
                  key={`active-vehicle-${v.id}`}
                  x={p.x * mapW}
                  y={p.y * mapH}
                >
                  <Group
                    rotation={isDepotVehicle(v.template) || v.category === 'crate' || v.category === 'objective' || v.category === 'kit' || v.template.startsWith('rallypoint_') || v.template.startsWith('paradrop') ? 0 : vehicleSpriteRotation(dragVehicle?.id === v.id ? vehiclePosition(v).rotation : pos.rotation)}
                  >
                    {v.template.startsWith('paradrop') ? (() => {
                      const outline = s + 4 * iconScale
                      const y = -s * (45 / 64)
                      return (
                        <>
                          <KonvaImage
                            image={tintedAssetImage(iconPath, '#07110a')}
                            x={-outline / 2}
                            y={y - 2 * iconScale}
                            width={outline}
                            height={outline}
                            listening={false}
                          />
                          <KonvaImage
                            image={tintedAssetImage(iconPath, selectedColor)}
                            x={-s / 2}
                            y={y}
                            width={s}
                            height={s}
                            listening={false}
                          />
                        </>
                      )
                    })() : (
                      <KonvaImage
                        image={tintedAssetImage(iconPath, selectedColor)}
                        x={-s / 2}
                        y={-s / 2}
                        width={s}
                        height={s}
                        listening={false}
                      />
                    )}
                  </Group>
                  <Text
                    text={v.label}
                    fontSize={activeFontSize}
                    fontFamily="Inter, Segoe UI, sans-serif"
                    fontStyle="bold"
                    fill={selectedColor}
                    stroke={MAP_TEXT_OUTLINE}
                    strokeWidth={MAP_TEXT_OUTLINE_PX * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                    fillAfterStrokeEnabled
                    x={-activeLabelWidth / 2}
                    y={s * 0.56}
                    width={activeLabelWidth}
                    align="center"
                    wrap="none"
                  />
                  {!ready && (
                    <Text
                      text={formatTime(delayRemaining)}
                      fontSize={10 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      fontFamily="Inter, Segoe UI, sans-serif"
                      fontStyle="bold"
                      fill="#94a3b8"
                      stroke="rgba(2,6,4,0.92)"
                      strokeWidth={3 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      fillAfterStrokeEnabled
                      x={-50 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      y={s * 0.56 + 11 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      width={100 * iconScale * VEHICLE_TEXT_SCALE * iconSize}
                      align="center"
                    />
                  )}
                </Group>
              )
            })
          })()}
        </Layer>

      </Stage>

      {marquee && (
        <div
          className="pointer-events-none absolute z-20 border border-sky-400 bg-sky-400/10"
          style={{
            left: Math.min(marquee.x1, marquee.x2),
            top: Math.min(marquee.y1, marquee.y2),
            width: Math.abs(marquee.x2 - marquee.x1),
            height: Math.abs(marquee.y2 - marquee.y1),
          }}
        />
      )}

      {!preview && (() => {
        const fx = frameDraft.x * mapW * view.scale + view.x
        const fy = frameDraft.y * mapH * view.scale + view.y
        const fw = frameDraft.size * mapW * view.scale
        const fh = frameDraft.size * mapH * view.scale
        const mapX = view.x
        const mapY = view.y
        const mapRight = view.x + mapW * view.scale
        const mapBottom = view.y + mapH * view.scale
        const handles = [
          { mode: 'nw', x: fx, y: fy, cursor: 'nwse-resize' },
          { mode: 'n', x: fx + fw / 2, y: fy, cursor: 'ns-resize' },
          { mode: 'ne', x: fx + fw, y: fy, cursor: 'nesw-resize' },
          { mode: 'e', x: fx + fw, y: fy + fh / 2, cursor: 'ew-resize' },
          { mode: 'se', x: fx + fw, y: fy + fh, cursor: 'nwse-resize' },
          { mode: 's', x: fx + fw / 2, y: fy + fh, cursor: 'ns-resize' },
          { mode: 'sw', x: fx, y: fy + fh, cursor: 'nesw-resize' },
          { mode: 'w', x: fx, y: fy + fh / 2, cursor: 'ew-resize' },
        ]
        return (
          <div className="pointer-events-none absolute inset-0 z-[5]">
            <div className="absolute bg-black/55" style={{ left: mapX, top: mapY, width: Math.max(0, mapRight - mapX), height: Math.max(0, Math.min(fy, mapBottom) - mapY) }} />
            <div className="absolute bg-black/55" style={{ left: mapX, top: Math.min(mapBottom, Math.max(mapY, fy + fh)), width: Math.max(0, mapRight - mapX), height: Math.max(0, mapBottom - Math.max(mapY, fy + fh)) }} />
            <div className="absolute bg-black/55" style={{ left: mapX, top: Math.min(mapBottom, Math.max(mapY, fy)), width: Math.max(0, Math.min(fx, mapRight) - mapX), height: Math.max(0, Math.min(mapBottom, fy + fh) - Math.max(mapY, fy)) }} />
            <div className="absolute bg-black/55" style={{ left: Math.min(mapRight, Math.max(mapX, fx + fw)), top: Math.min(mapBottom, Math.max(mapY, fy)), width: Math.max(0, mapRight - Math.max(mapX, fx + fw)), height: Math.max(0, Math.min(mapBottom, fy + fh) - Math.max(mapY, fy)) }} />
            <div
              className={`absolute border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.8)] ${frameSelected ? 'border-amber-300 shadow-[0_0_0_2px_rgba(251,191,36,0.35)]' : 'border-amber-400/35'}`}
              style={{ left: fx, top: fy, width: fw, height: fh }}
              title="Drag the frame edges to crop the exported map"
            />
            {([
              { mode: 'n', x: fx, y: fy, w: fw, h: 8, cursor: 'move' },
              { mode: 's', x: fx, y: fy + fh - 8, w: fw, h: 8, cursor: 'move' },
              { mode: 'w', x: fx, y: fy, w: 8, h: fh, cursor: 'move' },
              { mode: 'e', x: fx + fw - 8, y: fy, w: 8, h: fh, cursor: 'move' },
            ] as const).map((edge) => (
              <div
                key={`edge-${edge.mode}`}
                className="pointer-events-auto absolute"
                style={{ left: edge.x, top: edge.y, width: edge.w, height: edge.h, cursor: edge.cursor }}
                onPointerDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setFrameSelected(true)
                  if (!frameSelected) return
                  const p = clientToFrameNorm(e.clientX, e.clientY)
                  setFrameDrag({ mode: 'move', startX: p.x, startY: p.y, frame: frameDraft })
                }}
              />
            ))}
            {frameSelected && handles.map((h) => {
              const hx = clamp(h.x, 6, box.w - 6)
              const hy = clamp(h.y, 6, box.h - 6)
              return (
                <button
                  key={h.mode}
                  type="button"
                  title="Drag to resize export frame"
                  onPointerDown={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setFrameSelected(true)
                    const p = clientToFrameNorm(e.clientX, e.clientY)
                    setFrameDrag({ mode: h.mode, startX: p.x, startY: p.y, frame: frameDraft })
                  }}
                  className="pointer-events-auto absolute h-3 w-3 rounded-sm border border-amber-200 bg-amber-400 shadow"
                  style={{ left: hx, top: hy, transform: 'translate(-50%, -50%)', cursor: h.cursor }}
                />
              )
            })}
          </div>
        )
      })()}

      {!preview && (dragVehicle || selectedScreen) && selectedVehicle && ui.tool === 'select' && (() => {
        const screen = dragVehicle?.id === selectedVehicle.id
          ? { x: dragVehicle.screenX, y: dragVehicle.screenY }
          : selectedScreen!
        const angle = selectedVehiclePos
          ? vehicleSpriteRotation(previewRotation ?? selectedVehiclePos.rotation)
          : 0
        const rad = (angle * Math.PI) / 180
        const handleRadius = 42
        const locked = !vehicleReady(selectedVehicle, stage.time, clockOn)
        return (
          <div className="pointer-events-none absolute z-10" style={{ left: screen.x, top: screen.y }}>
            <div className={`absolute h-11 w-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed ${locked ? 'border-slate-400/80' : 'border-amber-400/80'}`} />
            {locked && (
              <span className="absolute left-0 top-[-34px] flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-slate-400/60 bg-[#0b110d]">
                <Lock className="h-2.5 w-2.5 text-slate-300" />
              </span>
            )}
            {vehicleReady(selectedVehicle, stage.time, clockOn) && !isStaticAssetVehicle(selectedVehicle) && !selectedVehicle.template.startsWith('paradrop') && (
            <button
              title="Drag to rotate asset"
              onPointerDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
                planner.checkpoint()
                e.currentTarget.setPointerCapture(e.pointerId)
                if (selectedVehiclePos) {
                  rotateStart.current = {
                    angle: pointerAngle(e.clientX, e.clientY),
                    rotation: selectedVehiclePos.rotation,
                  }
                  const ids = ui.selectedIds.filter((id) => id.startsWith('veh_'))
                  if (ids.length > 1) {
                    const starts = ids.flatMap((id) => {
                      const vehicle = layer.vehicles.find((item) => `veh_${item.id}` === id)
                      if (!vehicle || isStaticAssetVehicle(vehicle) || !vehicleReady(vehicle, stage.time, clockOn)) return []
                      const p = vehiclePosition(vehicle)
                      return [{ id: vehicle.id, x: p.x, z: p.z, rotation: p.rotation }]
                    })
                    multiRotateRef.current = { pivotX: selectedVehiclePos.x, pivotZ: selectedVehiclePos.z, starts }
                  }
                  setPreviewRotation(selectedVehiclePos.rotation)
                }
              }}
              onPointerMove={(e) => {
                if (rotateStart.current) rotateFromPointer(e.clientX, e.clientY, e.shiftKey)
              }}
              onPointerUp={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
                rotateStart.current = null
                multiRotateRef.current = null
                setPreviewRotation(null)
              }}
              onPointerCancel={() => {
                rotateStart.current = null
                multiRotateRef.current = null
                setPreviewRotation(null)
              }}
              style={{
                left: Math.sin(rad) * handleRadius,
                top: -Math.cos(rad) * handleRadius,
                transform: 'translate(-50%, -50%)',
              }}
              className="pointer-events-auto absolute flex h-5 w-5 cursor-grab items-center justify-center rounded-full border border-black/70 bg-amber-400 text-black shadow-lg active:cursor-grabbing"
            >
              <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.5} style={{ transform: `rotate(${angle}deg)` }} />
            </button>
            )}
          </div>
        )
      })()}

      {!preview && textAt && (() => {
        const at = normToScreen(textAt)
        return (
          <input
            autoFocus
            value={textValue}
            onChange={(e) => setTextValue(e.target.value)}
            onBlur={addText}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addText()
              }
              if (e.key === 'Escape') cancelDrawing()
            }}
            className="pointer-events-none absolute h-px w-px opacity-0"
            style={{ left: at.x * view.scale + view.x, top: at.y * view.scale + view.y }}
            aria-label="Label text"
          />
        )
      })()}


      {!preview && (plan.roster.squads.length > 0 || plan.roster.commander) && (
        <div className="absolute bottom-16 right-3 z-20 flex flex-col gap-0.5 rounded border border-white/10 bg-black/65 px-2.5 py-2">
          {plan.roster.commander && (
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('text/pr-squad', 'commander')
              e.dataTransfer.effectAllowed = 'copy'
            }}
            onMouseEnter={() => setHoverSquad({ id: 'commander', x: 0, y: 0 })}
            onMouseLeave={() => setHoverSquad(null)}
            onClick={() => setPinnedSquadId((current) => current === 'commander' ? null : 'commander')}
            className="flex cursor-grab items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-200 active:cursor-grabbing"
            title="Drag onto the map to place a commander marker"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center">
              {assets.commander ? (
                <GameIcon path={assets.commander} size={24} />
              ) : (
                <span className="text-[13px] font-bold text-[#facc15]">★</span>
              )}
            </span>
            <span>CMD</span>
          </div>
          )}
          {plan.roster.squads.map((s, i) => (
            <div
              key={s.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/pr-squad', s.id)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onMouseEnter={() => setHoverSquad({ id: s.id, x: 0, y: 0 })}
              onMouseLeave={() => setHoverSquad(null)}
              onClick={() => setPinnedSquadId((current) => current === s.id ? null : s.id)}
              className="flex cursor-grab items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-200 active:cursor-grabbing"
              title="Drag onto the map to place a squad marker"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#07110a]">
                {assets.squads[String(i + 1)] ? (
                  <GameIcon path={assets.squads[String(i + 1)]} tint={s.color} size={24} />
                ) : (
                  <span className="font-mono text-[10px] font-bold text-slate-100">{i + 1}</span>
                )}
              </span>
              <span className="max-w-36 truncate">{(s.name || `SQUAD ${i + 1}`).toUpperCase()}</span>
            </div>
          ))}
        </div>
      )}

      {!preview && (
        <div className="absolute bottom-3 right-3 z-20 flex items-center gap-0.5 rounded border border-white/10 bg-black/70 p-1 shadow-lg">
          <button
            className="flex h-8 w-8 items-center justify-center rounded p-0 text-slate-300 transition hover:bg-white/10 hover:text-white"
            onClick={() => zoomBy(0.8)}
            title="Zoom out"
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            className="flex h-8 min-w-14 items-center justify-center rounded px-2 font-mono text-[11px] font-semibold leading-none tabular-nums text-slate-300 transition hover:bg-white/10 hover:text-white"
            onClick={resetView}
            title="Fit map"
            aria-label="Fit map to view"
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button
            className="flex h-8 w-8 items-center justify-center rounded p-0 text-slate-300 transition hover:bg-white/10 hover:text-white"
            onClick={() => zoomBy(1.25)}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <Plus className="h-4 w-4" strokeWidth={2.25} />
          </button>
        </div>
      )}

      {!preview && hoveredCache !== null && !hoverFlag && (
        <div className="pointer-events-none absolute right-3 top-3 z-30 w-fit min-w-[7.5rem] max-w-[9rem] rounded border border-white/15 bg-[#0b110d]/95 px-2.5 py-2 text-[10px] shadow-2xl">
          <div className="text-[12px] font-semibold text-rose-300">Possible cache location</div>
          <div className="mt-1 font-mono uppercase tracking-wider text-slate-500">Insurgency objective</div>
        </div>
      )}

      {!preview && hoverFlag && (() => {
        const team = captureTeam(plan, hoverFlag.cp)
        const capturable = isCapturable(hoverFlag.cp)
        const faction = team ? layer.factions[String(team)] : null
        const flag = factionFlag(assets, faction?.key)
        return (
          <div
            className="pointer-events-none absolute right-3 top-3 z-30 w-fit min-w-[7.5rem] max-w-[9rem] rounded border border-white/15 bg-[#0b110d]/95 px-2.5 py-2 text-[10px] shadow-2xl"
          >
            <div className="text-[12px] font-semibold text-slate-100">{hoverFlag.cp.name}</div>
            <div className="mt-1 flex items-center gap-1.5 font-mono uppercase tracking-wider text-slate-500">
              <span>{team ? teamName(layer, team) : 'NEUTRAL'}</span>
              {flag && <img src={dataUrl(flag)} alt="" className="h-3 w-4 object-fill" />}
            </div>
            {hoverFlag.cp.radius != null && (
              <div className="mt-1 text-slate-300">
                Capture radius: <span className="font-mono text-amber-300">{Math.round(hoverFlag.cp.radius)}m</span>
              </div>
            )}
            {capturable ? (
              <>
                <div className="mt-1 text-slate-300">Ticket loss on capture: <span className="font-mono text-amber-300">{layer.tickets?.loss ?? 30}</span></div>
                <div className="mt-1 text-[9px] uppercase tracking-wider text-slate-600">Click to cycle faction</div>
              </>
            ) : (
              <div className="mt-1 text-slate-400">Deployment flag · cannot be captured or switched.</div>
            )}
          </div>
        )
      })()}

      {!preview && (hoverSquad || selectedSquadId || pinnedSquadId) && (() => {
        const squadPopupId = hoverSquad?.id ?? selectedSquadId ?? pinnedSquadId
        const squad = plan.roster.squads.find((item) => item.id === squadPopupId)
        const isCommander = squadPopupId === 'commander'
        const commanderMember = isCommander ? plan.roster.commander : null
        const members = squad ? squad.members : commanderMember ? [commanderMember] : []
        const squadIndex = squad ? plan.roster.squads.findIndex((item) => item.id === squad.id) : -1
        const squadIcon = squad ? assets.squads[String(squadIndex + 1)] : assets.commander
        return (
          <div
            className="pointer-events-none absolute right-3 top-3 z-30 w-fit min-w-32 max-w-40 rounded border border-white/15 bg-[#0b110d]/95 px-2.5 py-2 text-[10px] shadow-2xl"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-100">
              {squadIcon && (
                isCommander ? (
                  <GameIcon path={squadIcon} size={24} />
                ) : (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/50">
                    <GameIcon path={squadIcon} tint={squad?.color ?? '#facc15'} size={24} />
                  </span>
                )
              )}
              <span className="truncate">{isCommander ? 'CMD' : (squad?.name || 'SQUAD').toUpperCase()}</span>
            </div>
            <div className="mt-1.5 flex flex-col gap-1">
              {members.map((member, index) => {
                const kits = assignedKits(plan.roster.specialistAssignments, member.id)
                const dotColor = squad?.color ?? '#facc15'
                return (
                  <div key={member.id} className="flex items-center gap-2">
                    {isCommander || index === 0 ? (
                      <span
                        className="w-3 shrink-0 text-center text-[11px] leading-none"
                        style={{ color: isCommander ? '#facc15' : dotColor }}
                      >
                        ★
                      </span>
                    ) : (
                      <span className="flex w-3 shrink-0 justify-center">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: dotColor }} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-slate-300">{member.name}</span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      {kits.map((kitId, index) => (
                        <img key={`${kitId}-${index}`} src={dataUrl(`icons/kits/${kitId}.webp`)} alt="" className="h-4 w-4 object-contain" />
                      ))}
                    </span>
                  </div>
                )
              })}
              {members.length === 0 && <span className="text-[9px] text-slate-600">No players</span>}
            </div>
          </div>
        )
      })()}

      {!preview && (hoverCrew || selectedVehicle) && (() => {
        const popupVehicleId = hoverCrew?.id ?? selectedVehicle?.id
        const vehicle = popupVehicleId ? layer.vehicles.find((item) => item.id === popupVehicleId) : undefined
        if (!vehicle) return null
        const delayed = !vehicleReady(vehicle, stage.time, clockOn)
        const delayRemaining = vehicleDelayRemaining(vehicle, stage.time, clockOn)
        const support = isSupportAsset(vehicle)
        const rallyExpiry = vehicle.rallyCount
          ? (vehicle.ttl && vehicle.ttl < 99999 ? `Expires after ${formatTime(vehicle.ttl)}` : 'Never expires')
          : null
        const crew = plan.vehicleCrew?.[vehicle.id] ?? []
        const allMembers = [
          ...(plan.roster.commander ? [plan.roster.commander] : []),
          ...plan.roster.squads.flatMap((squad) => squad.members),
          ...plan.roster.unassigned,
        ]
        const crewMembers = crew.map((id) => {
          const member = allMembers.find((item) => item.id === id)
          if (!member) return null
          const memberSquad = plan.roster.squads.find((item) => item.members.some((m) => m.id === id))
          return {
            id,
            name: member.name,
            color: memberSquad?.color ?? (plan.roster.commander?.id === id ? '#facc15' : '#64748b'),
          }
        }).filter(Boolean)
        const squad = plan.roster.squads.find((item) => item.id === plan.claims[vehicle.id])
        const squadIndex = squad ? plan.roster.squads.findIndex((item) => item.id === squad.id) : -1
        const squadIcon = squad ? assets.squads[String(squadIndex + 1)] : undefined
        return (
          <div
            className="pointer-events-none absolute right-3 top-3 z-30 w-fit min-w-[7.5rem] max-w-36 rounded border border-white/15 bg-[#0b110d]/95 px-2.5 py-2 text-[10px] shadow-2xl"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-100">
              <span className="truncate">{vehicle.label}</span>
            </div>
            {delayed && (
              <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
                <Lock className="h-3 w-3 shrink-0" />
                <span>Spawns in {formatTime(delayRemaining)}</span>
              </div>
            )}
            {vehicle.template.startsWith('paradrop') && (() => {
              const waves = layer.vehicles.filter((other) =>
                other.template.startsWith('paradrop')
                && other.cp === vehicle.cp
                && other.team === vehicle.team,
              )
              const travel = paradropTravelSeconds(vehicle.paradropDistance)
              const waveCount = Math.max(1, ...waves.map((other) => other.paradropMax ?? 1))
              return (
                <>
                  <div className="mt-1 font-mono text-[10px] text-slate-400">
                    Travel time: ~{travel == null ? 'unknown' : formatTime(travel)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    <span className="font-mono text-amber-300">{waveCount}</span> wave{waveCount === 1 ? '' : 's'}
                    {waveCount > 1 ? '. Next wave ~5s after previous' : ''}
                  </div>
                </>
              )
            })()}
            {vehicle.neutralCrate && (
              <div className="mt-1 text-[9px] text-slate-500">
                Nothing is present at the neutral flag. After a side captures the flag, that side&apos;s supply crate spawns.
              </div>
            )}
            {vehicle.category === 'objective' && (
              <>
                <div className="mt-1 text-[9px] text-rose-300/80">Destructible objective</div>
                <div className="mt-1 text-slate-300">
                  Ticket loss on destruction:{' '}
                  <span className="font-mono uppercase tracking-wider text-slate-400">Russia</span>{' '}
                  <span className="font-mono text-amber-300">50</span>
                </div>
              </>
            )}
            {rallyExpiry && (
              <>
                <div className="mt-1 font-mono text-[9px] text-slate-400">{rallyExpiry}</div>
                <div className="mt-0.5 text-[9px] text-slate-500">Team-wide spawn point</div>
              </>
            )}
            {!support && ui.selectedIds.length > 1 && (
              <div className="mt-1 text-[9px] text-slate-500">Shift-click a selected vehicle to set the rotation pivot</div>
            )}
            {!support && squad && (
              <div className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-slate-300">
                {squadIcon && <GameIcon path={squadIcon} tint={squad.color} size={24} />}
                <span className="truncate">{squad.name}</span>
              </div>
            )}
            {!support && <div className="mt-1.5 text-[9px] uppercase tracking-wider text-slate-500">Crew</div>}
            {!support && (crewMembers.length > 0 ? (
              <div className="mt-1 flex flex-col gap-0.5 text-slate-300">
                {crewMembers.map((member) => (
                  <div key={member!.id} className="flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: member!.color }} />
                    <span className="truncate">{member!.name}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-1 text-[9px] text-slate-600">No crew assigned</div>
            ))}
          </div>
        )
      })()}

      {!preview && ui.tool === 'polygon' && (
        <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded border border-white/10 bg-black/80 px-3 py-1.5 text-[11px] text-slate-300">
          <span>Click to add points · close on first point · {polygon.length} placed</span>
          <button
            onClick={finishPolygon}
            disabled={polygon.length < 3}
            className="rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold uppercase text-black disabled:opacity-30"
          >
            Finish
          </button>
          <button
            onClick={() => {
              polygonRef.current = []
              setPolygon([])
            }}
            className="rounded border border-white/15 px-2 py-0.5 text-[10px] uppercase text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
        </div>
      )}

    </div>
  )
}


