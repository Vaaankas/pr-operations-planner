import type { Plan, Squad, Stage, StageVisibility, VehicleSpawn } from '../types'

export const PLAYER_CAP = 50
export const SQUAD_SIZE = 8
export const SQUAD_HARD_CAP = 20
export const isHiddenVehicle = (template: string): boolean =>
  /artillery_team[12]|mortar_team[12]|deployable_commandpost|(^|_)acv(_|$)|(^|_)c47_destroyed|carrier|uss_|ship|soundtrigger|eureka|iskander_(launch|hit|alarm|dummy)|wasp|plane_sign|(^|_)dummy($|_)|(^|_)target_/i.test(template)

export const isDepotVehicle = (template: string): boolean => /^vehicle_depot(_|$)/i.test(template)

export function isRallyExpired(v: { template: string; ttl?: number | null }, time: number): boolean {
  return v.template.startsWith('rallypoint_')
    && typeof v.ttl === 'number'
    && v.ttl > 0
    && v.ttl < 99999
    && time >= v.ttl
}

export function isStaticAssetVehicle(v: { template: string; category: string; static?: boolean }): boolean {
  if (['asset', 'crate', 'emplacement', 'kit', 'objective'].includes(v.category)) return true
  if (v.static && (v.category === 'aa' || v.category === 'artillery')) return true
  return v.category === 'aa' && /(stinger|deployable|fixed|static|tow|igla|djigit)/i.test(v.template)
}

export function isSupportAsset(v: { template: string; category: string }): boolean {
  return isStaticAssetVehicle(v)
}

export function isVehicleInBounds(vehicle: { x: number; z: number }, world: number): boolean {
  const half = world / 2
  return Math.abs(vehicle.x) <= half && Math.abs(vehicle.z) <= half
}

const AIRBORNE_CATEGORIES = new Set(['jet', 'bomber', 'attack_heli', 'transport_heli'])

export function isVehicleHiddenByBounds(
  vehicle: { x: number; z: number; category: string },
  world: number,
): boolean {
  return !isVehicleInBounds(vehicle, world) && !AIRBORNE_CATEGORIES.has(vehicle.category)
}

export function vehicleDelayRemaining(v: VehicleSpawn, stageTime: number, clockEnabled = true): number {
  if (!clockEnabled || v.atStart) return 0
  return Math.max(0, (v.respawn ?? 0) - stageTime)
}

export function vehicleReady(v: VehicleSpawn, stageTime: number, clockEnabled = true): boolean {
  return !clockEnabled || v.atStart || vehicleDelayRemaining(v, stageTime, clockEnabled) === 0
}

export const SQUAD_COLORS = [
  '#3b82f6', '#65a30d', '#22d3ee', '#facc15', '#e2e8f0',
  '#f472b6', '#86efac', '#a78bfa', '#fb923c', '#ff1a1a',
  '#000000',
]
export const SQUAD_TYPES = [
  'INF', 'ARMOR', 'CAS', 'TRANS', 'RECON', 'MORTARS', 'APC', 'LOGISTICS', 'CMD',
]
export const PHONETIC = [
  'ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO',
  'FOXTROT', 'GOLF', 'HOTEL', 'INDIA', 'JULIET',
]

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

export function formatRespawn(sec: number | null | undefined): string {
  if (sec == null || sec <= 0 || sec >= 99999) return '-'
  return formatTime(sec)
}

export function stageTimeLabel(stage: Pick<Stage, 'time' | 'timeEnabled'>): string {
  return stage.timeEnabled === false ? '' : formatTime(stage.time)
}

export function parseTime(value: string): number {
  const parts = value.split(':').map((p) => Number.parseInt(p, 10))
  if (parts.some((p) => Number.isNaN(p))) return 0
  if (parts.length === 1) return Math.max(0, parts[0]) * 60
  return Math.max(0, parts[0]) * 60 + clamp(parts[1] || 0, 0, 59)
}

export const ASSET_BASE = import.meta.env.BASE_URL
export const ASSET_VERSION = '20261129-04'

export function dataUrl(path: string): string {
  return `${ASSET_BASE}data/${path}?v=${ASSET_VERSION}`
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function safeName(text: string): string {
  return text.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'plan'
}

export function newSquad(index: number, type = 'INF', name?: string): Squad {
  return {
    id: uid('sq'),
    name: name ?? PHONETIC[index] ?? `SQUAD ${index + 1}`,
    type,
    color: SQUAD_COLORS[index % SQUAD_COLORS.length],
    members: [],
  }
}

export const DEFAULT_STAGE_VISIBILITY: StageVisibility = {
  showVehicles: true,
  showEnemy: true,
  showAssets: true,
  showFlags: true,
  showMarkers: true,
  showProtection: true,
  showRestricted: true,
  showLabels: true,
  showDrawings: true,
  showVehicleNames: true,
  showVehiclePaths: true,
}

export function newStage(index: number, time = 0): Stage {
  return {
    id: uid('st'),
    name: index === 0 ? 'Deployment' : `Stage ${index + 1}`,
    time,
    timeEnabled: true,
    visibility: { ...DEFAULT_STAGE_VISIBILITY },
    iconSize: 1,
    hiddenCps: [],
    startingOnly: false,
    notes: '',
    elements: [],
    moves: {},
  }
}

export function defaultRoster(): Plan['roster'] {
  const types = ['INF', 'ARMOR', 'TRANS', 'RECON', 'MORTARS']
  return {
    commander: null,
    unassigned: [],
    squads: types.map((t, i) => newSquad(i, t)),
  }
}

export function hasRoster(plan: Plan): boolean {
  return Boolean(plan.roster.commander)
    || plan.roster.squads.length > 0
    || plan.roster.unassigned.length > 0
}

export function playerCount(plan: Plan): number {
  return (
    (plan.roster.commander ? 1 : 0) +
    plan.roster.squads.reduce((n, s) => n + s.members.length, 0) +
    plan.roster.unassigned.length
  )
}

export function memberSlots(plan: Plan): number {
  return PLAYER_CAP - (plan.roster.commander ? 1 : 0)
}

export const CATEGORY_LABELS: Record<string, string> = {
  mbt: 'Main battle tank', ifv: 'IFV', apc: 'APC', recon: 'Recon', jeep: 'Light vehicle',
  logistics: 'Logistics', aa: 'Anti-air', artillery: 'Artillery', transport_heli: 'Transport heli',
  attack_heli: 'Attack heli', jet: 'Jet', bomber: 'Bomber', boat: 'Boat', carrier: 'Carrier',
  emplacement: 'Emplacement', asset: 'Asset', crate: 'Crate', other: 'Other',
}

export const SIDE_COLORS = {
  friend: '#38bdf8',
  enemy: '#f87171',
  neutral: '#fbbf24',
}

export function affiliationColor(a: 'friend' | 'hostile' | 'neutral'): string {
  return a === 'friend' ? '#38bdf8' : a === 'hostile' ? '#f87171' : '#fbbf24'
}
