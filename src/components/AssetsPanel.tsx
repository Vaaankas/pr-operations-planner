import { useEffect, useMemo, useRef, useState } from 'react'
import { Fragment } from 'react'
import { Eye, EyeOff, RotateCcw, Search } from 'lucide-react'
import type { LayerData, Plan, Stage, VehicleSpawn } from '../types'
import { usePlanner, useUI } from '../store'
import { dataUrl, formatRespawn, formatTime, isDepotVehicle, isHiddenVehicle, isRallyExpired, isStaticAssetVehicle, isSupportAsset, isVehicleHiddenByBounds } from '../lib/utils'
import { vehicleColor } from '../lib/render'
import { factionFlag, useAssets, vehicleIconPath } from '../lib/assets'
import { captureTeam } from '../lib/flags'
import { GameIcon } from '../lib/gameIcons'

interface Props {
  layer: LayerData
  plan: Plan
  stage: Stage
}

const ORDER = [
  'mbt', 'ifv', 'apc', 'recon', 'jeep', 'landrover', 'tigr', 'tigr_rws', 'car', 'dirtbike', 'atv', 'forklift',
  'logistics', 'supply', 'aa', 'artillery',
  'transport_heli', 'attack_heli', 'jet', 'bomber', 'boat', 'carrier',
  'emplacement', 'asset', 'objective', 'crate', 'kit', 'other',
]

export function AssetsPanel({ layer, plan, stage }: Props) {
  const planner = usePlanner()
  const ui = useUI()
  const assets = useAssets()
  const selectedRowRef = useRef<HTMLDivElement | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [ui.selectedId, ui.showAssets])

  const vehicles = useMemo(() => {
    const q = query.trim().toLowerCase()
    return layer.vehicles
      .filter((v) => !isHiddenVehicle(v.template))
      .filter((v) => !isDepotVehicle(v.template))
      .filter((v) => !isVehicleHiddenByBounds(v, layer.world))
      .filter((v) => (ui.startingOnly ? v.atStart : true))
      .filter((v) => !isRallyExpired(v, stage.time))
      .filter((v) => {
        if (!v.requiredTeam) return true
        const cp = layer.controlPoints.find((item) => item.id === v.cp)
        return Boolean(cp && captureTeam(plan, cp) === v.requiredTeam)
      })
      .filter((v) => (ui.showAssets ? true : !isStaticAssetVehicle(v)))
      .filter((v) => !q || `${v.label} ${v.template} ${v.category}`.toLowerCase().includes(q))
      .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))
  }, [layer.vehicles, query, ui.startingOnly, ui.showAssets, plan.side, stage.time])

  const teamGroups = useMemo(() => {
    const order = [plan.side, null, plan.side === 1 ? 2 : 1] as (number | null)[]
    return order
      .map((team) => ({
        team,
        list: vehicles
          .filter((v) => (team === null ? v.team === null : v.team === team))
          .sort((a, b) => Number(isSupportAsset(a)) - Number(isSupportAsset(b)) || ORDER.indexOf(a.category) - ORDER.indexOf(b.category)),
      }))
      .filter((g) => g.list.length > 0)
  }, [vehicles, plan.side])

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-600" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter assets…"
              className="w-full rounded border border-white/10 bg-black/30 py-1 pl-7 pr-2 text-[11px] text-slate-200 outline-none placeholder:text-slate-600"
            />
          </div>
          <button
            onClick={() => ui.setStartingOnly(!ui.startingOnly)}
            className={`rounded border px-2 py-1 text-[9px] font-bold uppercase tracking-wider ${ui.startingOnly ? 'border-amber-400/50 bg-amber-400/10 text-amber-300' : 'border-white/10 text-slate-500'}`}
            title="Only assets present at round start"
          >
            Starting only
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {teamGroups.map(({ team, list }, groupIndex) => {
          const faction = team ? layer.factions[String(team)] : null
          const flag = factionFlag(assets, faction?.key)
          const label = team === plan.side ? 'Friendly' : team ? 'Enemy' : 'Neutral'
          const color = team === plan.side ? '#38bdf8' : team ? '#ff0000' : '#f8fafc'
          return (
          <div key={`${team ?? 'neutral'}-${groupIndex}`} className="mb-3">
            <div className="mb-1 flex items-center gap-1.5 border-b border-white/10 px-1 pb-1">
              {flag ? <img src={dataUrl(flag)} alt="" className="h-4 w-[22px] object-fill" /> : <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />}
              <span className="font-mono text-[10px] font-bold uppercase tracking-[0.16em]" style={{ color }}>{label}</span>
            </div>
            <div className="space-y-0.5">
              {list.map((v, index) => {
                const support = isSupportAsset(v)
                const previousSupport = index > 0 ? isSupportAsset(list[index - 1]) : null
                const selected = ui.selectedIds.includes(`veh_${v.id}`)
                const hovered = ui.hoveredVehicleId === v.id
                const moved = Boolean(stage.moves[v.id])
                const squadId = plan.claims[v.id] ?? ''
                const color = vehicleColor(v, plan, plan.roster.squads.map((s) => ({ id: s.id, color: s.color })))
                const isRally = v.template.startsWith('rallypoint_')
                const hidden = ui.hiddenVehicleIds.includes(v.id)
                const rallyTime = isRally ? (v.ttl && v.ttl < 99999 ? `Expires after ${formatTime(v.ttl)}` : 'Never expires') : ''
                return (
                  <Fragment key={v.id}>
                    {(index === 0 || (support && !previousSupport)) && (
                      <div className="mt-1 mb-0.5 px-1 font-mono text-[8px] uppercase tracking-[0.18em] text-slate-500">
                        {support ? 'Other' : 'Vehicles'}
                      </div>
                    )}
                  <div
                    ref={selected ? selectedRowRef : undefined}
                    onMouseEnter={() => ui.setHoveredVehicle(v.id, 'assets')}
                    onMouseLeave={() => ui.setHoveredVehicle(null, null)}
                    onClick={(e) => {
                      if (ui.tool !== 'select') ui.setTool('select')
                      if (e.shiftKey && selected) ui.setPrimarySelected(`veh_${v.id}`, 'vehicle')
                      else if (e.altKey && selected) ui.setPrimarySelected(`veh_${v.id}`, 'vehicle')
                      else if (e.ctrlKey || e.metaKey) ui.toggleSelected(`veh_${v.id}`, 'vehicle')
                      else ui.setSelected(`veh_${v.id}`, 'vehicle')
                      ui.setRightTab('assets')
                    }}
                    className={`group flex cursor-pointer items-center gap-1.5 rounded border px-1.5 py-1 ${selected ? 'border-amber-400 bg-amber-400/15 shadow-[0_0_0_1px_rgba(251,191,36,0.25)]' : hovered ? 'border-amber-400/50 bg-amber-400/10' : 'border-transparent hover:border-white/10 hover:bg-white/5'}`}
                    title={`${v.rallyCount ? `Rally Point · ${rallyTime}` : v.template}${selected && ui.selectedIds.length > 1 ? ' · Shift-click to set rotation pivot' : ''}`}
                  >
                    <span
                      onClick={(e) => {
                        e.stopPropagation()
                        ui.toggleVehicleVisibility(v.id)
                      }}
                      title={hidden ? 'Show asset' : 'Hide asset'}
                      className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded bg-black/40 ${hidden ? 'opacity-30' : ''}`}
                      style={{ border: `1px solid ${color}66` }}
                    >
                      <GameIcon path={vehicleIconPath(assets, v)} tint={color} size={isRally ? 14 : v.category === 'crate' ? 21 : 28} pixelated={false} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-200">
                          {v.label}
                        </span>

                        <span className="flex h-[22px] shrink-0 items-center gap-2 whitespace-nowrap font-mono text-[8px] leading-[10px] text-slate-500">
                          {!v.atStart && (
                            <span className="flex flex-col items-end">
                              <span>Delay:</span>
                              <span className="text-[9px] text-slate-400">{formatRespawn(v.respawn)}</span>
                            </span>
                          )}
                          <span className="flex flex-col items-end">
                            <span>Respawn:</span>
                            <span className="text-[9px] text-slate-400">{formatRespawn(v.respawn)}</span>
                          </span>
                        </span>
                      </div>
                      {isRally && (
                        <div className="mt-0.5 font-mono text-[9px] text-slate-500">
                          {rallyTime}
                        </div>
                      )}
                      {moved && (
                        <div className="mt-0.5 flex items-center gap-1 font-mono text-[9.5px] uppercase tracking-wider text-amber-400/80">
                          <button
                            onClick={(e) => { e.stopPropagation(); ui.toggleVehiclePath(v.id) }}
                            className="text-slate-500 hover:text-amber-300"
                            title={ui.hiddenVehiclePaths.includes(v.id) ? 'Show vehicle path' : 'Hide vehicle path'}
                          >
                            {ui.hiddenVehiclePaths.includes(v.id) ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          </button>
                          <span>moved</span>
                          <button
                            onClick={(e) => { e.stopPropagation(); planner.clearVehicleMove(v.id) }}
                            className="text-slate-500 hover:text-amber-300"
                            title="Return to previous stage (first stage: spawn)"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                    {v.team === plan.side && !support && (
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="font-mono text-[9px] uppercase tracking-wider text-slate-500">Squad:</span>
                        <select
                          value={squadId}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => planner.claimVehicle(v.id, e.target.value || null)}
                          className="max-w-[86px] rounded border border-white/10 bg-black/40 px-1 py-0.5 text-[10px] text-slate-300 outline-none"
                          title="Assign to squad"
                        >
                          <option value="">—</option>
                          <option value="commander">★ CMD</option>
                          {plan.roster.squads.map((s, i) => (
                            <option key={s.id} value={s.id}>[{i + 1}] {s.name}</option>
                          ))}
                        </select>
                      </div>
                    )}

                  </div>
                  </Fragment>
                )
              })}
            </div>
          </div>
          )
        })}
        {teamGroups.length === 0 && <div className="mt-10 text-center text-xs text-slate-600">No assets match.</div>}
      </div>
    </div>
  )
}
