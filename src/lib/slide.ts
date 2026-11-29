import type { LayerData, MapMeta, Plan, Stage } from '../types'
import { formatTime } from './utils'
import { layerDisplayName } from './layerLabels'

export const PR_MISSION_SECONDS = 4 * 60 * 60

function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.round(PR_MISSION_SECONDS - seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export interface StageSlideData {
  title: string
  timeLabel: string
  meta: string
  notes: string
  footer: string
}

export function stageSlideData(plan: Plan, map: MapMeta, layer: LayerData, stage: Stage): StageSlideData {
  const side = layer.factions[String(plan.side)]
  const timed = stage.timeEnabled !== false
  return {
    title: stage.name,
    timeLabel: timed ? `T+${formatTime(stage.time)}  |  ${formatCountdown(stage.time)}` : '',
    meta: `${map.name} · ${layerDisplayName(layer)} · ${side?.name ?? `Team ${plan.side}`}`,
    notes: stage.notes.trim(),
    footer: [plan.operation, stage.name, timed ? formatTime(stage.time) : null].filter(Boolean).join(' · '),
  }
}
