import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { LayerData, MapMeta, Plan, Stage } from '../types'
import { usePlanner, useUI } from '../store'
import { factionFlag, useAssets } from '../lib/assets'
import { GameIcon } from '../lib/gameIcons'
import { dataUrl, hasRoster, stageTimeLabel } from '../lib/utils'
import { layerDisplayName } from '../lib/layerLabels'
import { stageSlideData } from '../lib/slide'
import { buildRosterView, type RosterViewMember, type RosterViewSquad } from '../lib/rosterView'
import { parseOrders } from '../lib/orders'
import { getStagePreview, setStagePreview, stagePreviewKey } from '../lib/previewCache'
import { MapBoard } from './MapBoard'
import { captureStageDataUrl } from '../lib/konvaExport'

interface Props {
  map: MapMeta
  layer: LayerData
  plan: Plan
  stage: Stage
  previewEntry?: 'roster' | 'stage'
}

function slideTextColor(color: string): string {
  const hex = color.replace('#', '')
  if (hex.length !== 6) return '#f8fafc'
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#0f172a' : '#f8fafc'
}

function RosterMemberLine({ member, dense = false }: { member: RosterViewMember; dense?: boolean }) {
  const status = member.state === 'confirmed'
    ? <span className="text-[9px] font-bold text-emerald-600">✓</span>
    : member.state === 'uncertain'
      ? <span className="text-[9px] font-bold text-amber-600">?</span>
      : null
  return (
    <div className={`flex min-w-0 items-center border-t border-[#e2e8f0] leading-[1.3] ${dense ? 'gap-0.5 px-0.5 py-[1.5px] text-[9px]' : 'gap-1 px-1 py-[3px] text-[11px]'}`}>
      <span className="min-w-0 flex-1 truncate font-medium text-[#0f172a]" title={member.name}>{member.name}</span>
      {member.role && (
        <span className={`shrink-0 border border-[#cbd5e1] px-0.5 font-mono font-bold text-[#475569] ${dense ? 'text-[6.5px]' : 'text-[7.5px]'}`}>
          {member.role}
        </span>
      )}
      {member.kit && <span className={`shrink-0 border border-[#cbd5e1] px-0.5 font-mono font-bold text-[#475569] ${dense ? 'text-[6.5px]' : 'text-[7.5px]'}`} title={member.kitName}>{member.kit}</span>}
      {status}
    </div>
  )
}

function RosterSquadCard({ squad }: { squad: RosterViewSquad }) {
  const allMembers = [...squad.members, ...squad.extraMembers]
  const totalPlayers = allMembers.length
  const assetColumns = squad.vehicles.length > 1 ? 2 : 1
  const assetRows = Math.ceil(squad.vehicles.length / assetColumns)
  const dense = totalPlayers + assetRows > 11
  const memberColumns = dense ? 2 : 1
  return (
    <div className="flex min-h-0 flex-col overflow-hidden border border-[#cbd5e1] bg-white">
      <div
        className="flex items-center gap-1 px-1.5 py-1.5 font-mono text-[11px] font-bold"
        style={{ background: squad.color, color: slideTextColor(squad.color) }}
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center border border-current/40 text-[8px]">{squad.number}</span>
        <span className="min-w-0 flex-1 truncate">{squad.name}</span>
        <span className={`shrink-0 text-[10px] ${totalPlayers > 8 ? 'text-amber-200' : 'opacity-80'}`}>
          {totalPlayers}/8
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {allMembers.length === 0 && <div className="px-1 py-1 text-[9px] italic text-[#94a3b8]">Empty squad</div>}
        <div className={dense ? 'grid gap-x-1' : 'flex flex-col'} style={dense ? { gridTemplateColumns: `repeat(${memberColumns}, minmax(0, 1fr))` } : undefined}>
          {allMembers.map((member) => <RosterMemberLine key={member.id} member={member} dense={dense} />)}
        </div>
        {squad.vehicles.length > 0 && (
          <div className="grid gap-x-1" style={{ gridTemplateColumns: `repeat(${assetColumns}, minmax(0, 1fr))` }}>
            {squad.vehicles.map((vehicle) => (
              <div key={vehicle.id} className="min-w-0 border-t border-[#e2e8f0] px-1 py-[2px] text-[8.5px] text-[#475569]">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="shrink-0 font-bold">{'\u25a0'}</span>
                  <span className="min-w-0 flex-1 truncate" title={vehicle.label}>{vehicle.label}</span>
                </div>
                {vehicle.crew.length > 0 && (
                  <div className="mt-[1px] truncate pl-[13px] text-[8px] text-[#64748b]" title={vehicle.crew.join(', ')}>
                    {vehicle.crew.join(', ')}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function TitleSlide({ plan, map, layer, mapImage }: { plan: Plan; map: MapMeta; layer: LayerData; mapImage?: string }) {
  const assets = useAssets()
  const side = layer.factions[String(plan.side)]
  const enemy = layer.factions[String(plan.side === 1 ? 2 : 1)]
  const sideFlag = side ? factionFlag(assets, side.key) : undefined
  const enemyFlag = enemy ? factionFlag(assets, enemy.key) : undefined
  const mapLayer = `${map.name} - ${layerDisplayName(layer)}`
  const faction = side?.name ?? `Team ${plan.side}`
  const conditions = [...new Set([
    ...(layer.night ? ['NIGHT'] : []),
    ...(layer.conditions ?? []).map((condition) => condition.toUpperCase()),
  ])]
  const firstStage = plan.stages[0]
  const titleLength = plan.operation.length
  return (
    <div className="relative h-full w-full bg-[#0b110d] text-[#f8fafc]">
      {firstStage && (
        <div className="absolute right-[4%] top-[16%] aspect-square w-[42%] overflow-hidden rounded-sm border border-white/10 bg-[#080c0a]">
          {mapImage ? (
            <img src={mapImage} alt="" className="h-full w-full object-cover" />
          ) : (
          <MapBoard
            preview
            map={map}
            layer={layer}
            plan={plan}
            stage={firstStage}
            uiOverride={{
              showVehicles: false,
              showAssets: false,
              showLabels: false,
              showMarkers: false,
              showDrawings: false,
              showVehiclePaths: false,
              showFlags: true,
              showProtection: true,
              showRestricted: true,
              visibleRoutes: firstStage.visibleRoutes ?? (layer.routes ?? []).map((route) => route.id),
              hiddenCps: firstStage.hiddenCps ?? [],
              hiddenVehicleIds: firstStage.hiddenVehicleIds ?? [],
              startingOnly: firstStage.startingOnly ?? false,
            }}
          />
          )}
        </div>
      )}
      <div className="absolute left-[4%] top-[8%] font-mono text-[11px] font-bold tracking-[0.28em] text-slate-400">PROJECT REALITY</div>
      <div
        className="absolute left-[4%] top-[17%] w-[50%] font-semibold leading-[0.96]"
        style={{ fontSize: titleLength > 42 ? 'clamp(18px, 2.2vw, 30px)' : titleLength > 30 ? 'clamp(22px, 2.8vw, 40px)' : 'clamp(28px, 4vw, 56px)' }}
      >{plan.operation}</div>
      <div className="absolute left-[4%] top-[36%] w-[50%] font-medium text-slate-200" style={{ fontSize: 'clamp(15px, 1.6vw, 20px)' }}>{mapLayer}</div>
      <div className="absolute left-[4%] top-[42%] flex w-[50%] items-center gap-3 font-mono text-[12px] uppercase tracking-[0.14em] text-slate-400">
        <span className="text-slate-300">{faction}</span>
        {sideFlag && <img src={dataUrl(sideFlag)} alt="" className="h-[18px] w-[26px] object-fill" />}
        {enemy && <span className="text-slate-600">vs</span>}
        {enemyFlag && <img src={dataUrl(enemyFlag)} alt="" className="h-[18px] w-[26px] object-fill" />}
        {enemy && <span className="text-slate-300">{enemy.name}</span>}
      </div>
      {conditions.length > 0 && (
        <div className="absolute left-[4%] top-[48%] flex flex-col gap-1 font-mono text-[11px] uppercase tracking-[0.12em] text-slate-400">
          <span className="text-[10px] font-bold text-amber-400">SPECIAL CONDITIONS</span>
          {conditions.map((condition) => (
            <span key={condition} className="text-slate-300">
              {condition === 'NIGHT' ? 'NIGHT - reduced visibility' : condition}
            </span>
          ))}
        </div>
      )}
      <div className="absolute left-[4%] top-[64%] font-mono text-[10px] font-bold tracking-[0.18em] text-amber-400">STAGES</div>
      <div className="absolute left-[4%] top-[69%] flex flex-col gap-[1.6%] text-slate-300" style={{ fontSize: 'clamp(11px, 1.05vw, 14px)' }}>
        {plan.stages.map((candidate) => (
          <div key={candidate.id} className="flex items-baseline gap-3">
            <span className="w-14 shrink-0 font-mono text-[10px] text-amber-400">{candidate.timeEnabled !== false ? stageTimeLabel(candidate) : ''}</span>
            <span>{candidate.name}</span>
          </div>
        ))}
      </div>
      <div className="absolute bottom-[7%] left-[4%] flex items-center gap-3 font-mono text-[10px] text-slate-500">
        <span>{new Date(plan.createdAt).toLocaleDateString()}</span>
        <span>PR OPERATIONS PLANNER</span>
      </div>
    </div>
  )
}

export function RosterSlide({ plan, map, layer }: { plan: Plan; map: MapMeta; layer: LayerData }) {
  const view = buildRosterView(plan, map, layer)
  const reservesDense = view.reserves.length > 14
  const reserveLimit = reservesDense ? 24 : 14
  const hiddenReserves = view.reserves.length > reserveLimit ? view.reserves.length - (reserveLimit - 1) : 0
  const visibleReserves = hiddenReserves > 0
    ? view.reserves.slice(0, reserveLimit - 1)
    : view.reserves
  const squadColumns = Math.max(4, Math.min(5, Math.ceil(view.squads.length / 2)))
  const squadRows = Math.max(1, Math.ceil(view.squads.length / squadColumns))
  return (
    <div className="relative h-full w-full bg-white">
      <div className="absolute inset-x-0 top-0 h-[0.8%] bg-amber-400" />
      <div className="absolute left-[3.4%] right-[3.4%] top-[3%] flex items-baseline gap-4">
        <div className="shrink-0 font-semibold leading-none text-[#0f172a]" style={{ fontSize: 'clamp(20px, 2.1vw, 30px)' }}>Roster</div>
        <div className="shrink-0 whitespace-nowrap font-mono leading-none text-[#475569]" style={{ fontSize: 'clamp(10px, 0.9vw, 12px)' }}>
          <span className="font-bold text-[#0f172a]" style={{ fontSize: 'clamp(12px, 1.05vw, 14px)' }}>{view.total}</span>
          <span className="text-[#64748b]">/50 players</span>
        </div>
      </div>
      <div className="absolute bottom-[6%] left-[76.5%] right-[3.4%] top-[12%] flex min-h-0 flex-col gap-1.5">
        <div className="shrink-0 border border-[#cbd5e1] bg-white">
          <div className="bg-[#111827] px-1.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#fde68a]">Commander</div>
          {view.commander ? (
            <div className="px-1.5 py-1">
              <div className="flex items-center gap-1 text-[12px] font-semibold text-[#0f172a]">
                <span className="min-w-0 flex-1 truncate">{view.commander.name}</span>
                {view.commander.kit && <span className="border border-[#cbd5e1] px-0.5 font-mono text-[7.5px] text-[#475569]">{view.commander.kit}</span>}
                {view.commander.state === 'confirmed' && <span className="text-[9px] font-bold text-emerald-600">✓</span>}
                {view.commander.state === 'uncertain' && <span className="text-[9px] font-bold text-amber-600">?</span>}
              </div>
              <div className="mt-0.5 font-mono text-[8px] text-[#64748b]">CMD</div>
            </div>
          ) : <div className="px-1.5 py-2 text-[9px] italic text-[#94a3b8]">Not assigned</div>}
        </div>

        <div className="shrink-0 overflow-hidden border border-[#cbd5e1] bg-white">
          <div className="shrink-0 bg-[#111827] px-1.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#fde68a]">Specialist kits</div>
          <div className="overflow-hidden px-1.5 py-1">
            {view.kits.map((kit) => (
              <div key={kit.id} className="flex items-center gap-1 border-b border-[#e2e8f0] py-[1.5px] font-mono text-[9px] text-[#334155] last:border-b-0">
                <span className="shrink-0 border border-[#cbd5e1] px-0.5 text-[7.5px] font-bold text-[#475569]">{kit.short}</span>
                <span className="min-w-0 flex-1 truncate">{kit.name}</span>
                <span className={kit.count > kit.limit ? 'font-bold text-rose-600' : kit.count ? 'font-bold text-amber-600' : 'text-[#94a3b8]'}>{kit.count}/{kit.limit}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden border border-[#cbd5e1] bg-white">
          <div className="flex shrink-0 items-center bg-[#111827] px-1.5 py-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[#fde68a]">
            <span>Reserves</span><span className="ml-auto">{view.reserves.length}</span>
          </div>
          <div className={reservesDense ? 'grid min-h-0 flex-1 grid-cols-2 gap-x-2 overflow-hidden px-1.5 py-1' : 'min-h-0 flex-1 overflow-hidden px-1.5 py-1'}>
            {visibleReserves.map((member, index) => (
              <div
                key={member.id}
                className={`flex min-w-0 items-center gap-1 py-[1.5px] text-[10px] text-[#334155] ${
                  hiddenReserves > 0 && index === visibleReserves.length - 1 ? 'border-b-0' : 'border-b border-[#e2e8f0] last:border-b-0'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{member.name}</span>
                {member.kit && <span className="font-mono text-[8px] text-[#64748b]">{member.kit}</span>}
              </div>
            ))}
            {view.reserves.length === 0 && <div className="py-1 text-[9px] italic text-[#94a3b8]">None</div>}
            {hiddenReserves > 0 && (
              <div className="flex items-center border-b border-[#e2e8f0] py-[1.5px] text-[10px] text-[#334155] last:border-b-0">
                +{hiddenReserves} players
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        className="absolute bottom-[6%] left-[3.4%] right-[26%] top-[12%] grid gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${squadColumns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${squadRows}, minmax(0, 1fr))`,
        }}
      >
        {view.squads.map((squad) => <RosterSquadCard key={squad.id} squad={squad} />)}
      </div>

      <div className="absolute bottom-[2%] left-[3.4%] right-[3.4%] flex items-center justify-between font-mono text-[#94a3b8]" style={{ fontSize: 'clamp(7px, 0.62vw, 9px)' }}>
        <span>{plan.operation} · {view.meta}</span>
        {view.extraSquads ? <span>+{view.extraSquads} squads not shown</span> : null}
      </div>
    </div>
  )
}

function OrdersText({ text, plan, assets }: { text: string; plan: Plan; assets: ReturnType<typeof useAssets> }) {
  return (
    <>
      {parseOrders(text).map((segment, index) => {
        if (segment.type === 'text') return <span key={index}>{segment.text}</span>
        if (segment.type === 'cmd') {
          return (
            <span
              key={index}
              title="Commander"
              className="mx-0.5 inline-flex h-[1.35em] w-[1.35em] -translate-y-[0.15em] items-center justify-center align-middle"
            >
              {assets.commander && <GameIcon path={assets.commander} size={16} />}
            </span>
          )
        }
        const squadIndex = plan.roster.squads.findIndex((squad) => squad.id === segment.squadId)
        const squad = plan.roster.squads[squadIndex]
        if (!squad) return <span key={index}>SQUAD</span>
        return (
          <span
            key={index}
            title={squad.name}
            className="mx-0.5 inline-flex h-[1.35em] w-[1.35em] -translate-y-[0.15em] items-center justify-center align-middle"
          >
            {assets.squads[String(squadIndex + 1)] && (
              <GameIcon path={assets.squads[String(squadIndex + 1)]} tint={squad.color} size={16} />
            )}
          </span>
        )
      })}
    </>
  )
}

export function StageSlideType({ slide, src, plan, assets }: {
  slide: ReturnType<typeof stageSlideData>
  src?: string
  plan: Plan
  assets: ReturnType<typeof useAssets>
}) {
  return (
    <div className="relative h-full w-full">
      <div className="absolute inset-x-0 top-0 h-[0.8%] bg-amber-400" />
      <div className="absolute left-[3.4%] top-[4.3%] w-[35%]">
        <div className="font-semibold leading-none text-[#0f172a]" style={{ fontSize: 'clamp(18px, 2.4vw, 32px)' }}>{slide.title}</div>
        {slide.timeLabel && <div className="mt-[4%] font-mono font-bold text-[#b45309]" style={{ fontSize: 'clamp(10px, 1.05vw, 15px)' }}>{slide.timeLabel}</div>}
      </div>
      <div className="absolute left-[3.4%] top-[17%] max-h-[72%] w-[35%] overflow-hidden whitespace-pre-wrap break-words pr-2 text-[#334155]" style={{ fontSize: 'clamp(10px, 0.98vw, 15px)', lineHeight: 1.55 }}>
        {slide.notes ? <OrdersText text={slide.notes} plan={plan} assets={assets} /> : <span className="italic text-slate-400">No stage notes.</span>}
      </div>
      <div className="absolute bottom-[2%] left-[3.4%] right-[3.4%] font-mono text-[#94a3b8]" style={{ fontSize: 'clamp(7px, 0.62vw, 9px)' }}>{slide.footer}</div>
      {src ? (
        <img src={src} alt={`${slide.title} preview`} draggable={false} className="pointer-events-none absolute right-[1.3%] top-[2%] aspect-square w-[53%] select-none object-contain" />
      ) : (
        <div className="absolute right-[1.3%] top-[2%] flex aspect-square w-[53%] items-center justify-center bg-[#eef2f1] font-mono text-[9px] uppercase tracking-[0.18em] text-slate-400">
          Rendering preview
        </div>
      )}
    </div>
  )
}

export function PreviewBoard({ map, layer, plan, stage, previewEntry = 'stage' }: Props) {
  const planner = usePlanner()
  const ui = useUI()
  const assets = useAssets()
  const stages = plan.stages
  const stageIndex = stages.findIndex((item) => item.id === stage.id)
  const rosterPage = hasRoster(plan)
  const stageOffset = rosterPage ? 2 : 1
  const stagePage = stageIndex + stageOffset
  const [page, setPage] = useState(previewEntry === 'roster' && rosterPage ? 1 : stagePage)
  const previousStageId = useRef(stage.id)
  const cacheKey = stagePreviewKey(plan, map, layer, stage, ui)
  const [preview, setPreview] = useState<{ key: string; data: string } | null>(null)
  const pending = useRef(new Set<string>())
  const wheelAt = useRef(0)

  useEffect(() => {
    if (previousStageId.current === stage.id) return
    previousStageId.current = stage.id
    setPage(stageIndex + stageOffset)
  }, [stage.id, stageIndex])

  useEffect(() => {
    const cached = getStagePreview(cacheKey)
    if (cached) {
      setPreview({ key: cacheKey, data: cached })
      return
    }
    if (pending.current.has(cacheKey)) return
    pending.current.add(cacheKey)
    captureStageDataUrl({ map, layer, plan, assets }, stage, 2048, 'png')
      .then((src) => {
        setStagePreview(cacheKey, src)
        setPreview({ key: cacheKey, data: src })
      })
      .catch((err) => console.error(err))
      .finally(() => {
        pending.current.delete(cacheKey)
      })
  }, [assets, cacheKey, layer, map, plan, stage])

  const src = preview?.key === cacheKey ? preview.data : getStagePreview(cacheKey)
  const slide = stageSlideData(plan, map, layer, stage)
  const pageCount = stages.length + 1 + (rosterPage ? 1 : 0)

  const switchPage = (direction: -1 | 1) => {
    const next = Math.max(0, Math.min(pageCount - 1, page + direction))
    setPage(next)
    if (next >= stageOffset) planner.setActiveStage(stages[next - stageOffset].id)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      e.preventDefault()
      switchPage(e.key === 'ArrowRight' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, stages])

  const pageName = page === 0
    ? 'Title'
    : rosterPage && page === 1
      ? 'Roster'
      : stages[page - stageOffset]?.name ?? stage.name
  const pageSub = `${page + 1} / ${pageCount}${page >= stageOffset && stageTimeLabel(stages[page - stageOffset] ?? stage) ? ` - ${stageTimeLabel(stages[page - stageOffset] ?? stage)}` : ''}`

  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#070b08] p-4"
      onWheel={(e) => {
        if (pageCount < 2) return
        e.preventDefault()
        const now = performance.now()
        if (now - wheelAt.current < 350) return
        wheelAt.current = now
        switchPage(e.deltaY > 0 ? 1 : -1)
      }}
    >
      <div className="relative aspect-video w-full max-w-[1280px] overflow-hidden bg-[#f8fafc] shadow-2xl">
        {page === 0 ? (
          <TitleSlide plan={plan} map={map} layer={layer} />
        ) : rosterPage && page === 1 ? (
          <RosterSlide plan={plan} map={map} layer={layer} />
        ) : (
          <StageSlideType slide={slide} src={src} plan={plan} assets={assets} />
        )}
      </div>

      <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded border border-white/15 bg-[#080d0a]/90 px-2 py-1.5 shadow-2xl">
        <button
          onClick={() => switchPage(-1)}
          disabled={page <= 0}
          className="flex h-7 w-7 items-center justify-center rounded text-slate-300 hover:bg-white/10 disabled:opacity-25"
          title="Previous page"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="min-w-48 text-center">
          <div className="text-[12px] font-semibold text-slate-100">{pageName}</div>
          <div className="font-mono text-[9px] uppercase tracking-wider text-slate-500">{pageSub}</div>
        </div>
        <button
          onClick={() => switchPage(1)}
          disabled={page >= pageCount - 1}
          className="flex h-7 w-7 items-center justify-center rounded text-slate-300 hover:bg-white/10 disabled:opacity-25"
          title="Next page"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
