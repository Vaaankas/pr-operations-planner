import { useEffect } from 'react'
import { X, MousePointer2, Clock, Download, ExternalLink, ShieldCheck, Moon } from 'lucide-react'

const CONTROL_ROWS: Array<[string, string]> = [
  ['Wheel', 'Zoom to the cursor'],
  ['Drag empty map', 'Pan'],
  ['Middle mouse drag', 'Pan only; never selects or edits'],
  ['Right click', 'Cancel the active drawing or vehicle move'],
  ['Esc / Enter', 'Cancel drawing / close polygon'],
  ['Delete', 'Remove the selected asset or drawing'],
  ['Left / Right', 'Previous / next stage'],
  ['Ctrl+Z / Ctrl+Y', 'Undo / redo'],
  ['Ctrl/Cmd + click', 'Add or remove an item from the selection'],
  ['Shift + drag empty map', 'Box-select visible vehicles'],
  ['Shift + click selected', 'Set the group rotation pivot'],
  ['Shift + drag selected', 'Start a route point from the move-start position'],
  ['Shift + rotate handle', 'Rotate selected vehicles individually'],
  ['Drag selected group', 'Move all movable, spawned vehicles together'],
]

export function HelpDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-white/15 bg-[#0b110d] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3">
          <ShieldCheck className="h-4 w-4 text-amber-400" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-slate-200">Field manual</span>
          <button onClick={onClose} className="ml-auto text-slate-500 hover:text-slate-200" aria-label="Close help"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12px] leading-relaxed text-slate-300">
          <section>
            <h3 className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90">Start</h3>
            <p className="text-slate-400">
              Pick a map, layer and planning side. Each layer has its own assets, flags and AAS routes.
              A moon beside a layer name marks night lighting.
            </p>
            <ul className="mt-2 space-y-1 text-slate-400">
              <li><span className="text-slate-200">Routes</span> - toggle lanes and individual flags in the Routes tab. Multiple lanes can be visible at once.</li>
              <li><span className="text-slate-200">Flag owner</span> - click the faction control in Routes to cycle owner or neutral.</li>
            </ul>
          </section>

          <section>
            <h3 className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90">Build the plan</h3>
            <ul className="space-y-1 text-slate-400">
              <li><span className="text-slate-200">Roster</span> - commander, up to nine squads, and a 50-player reference. Drag players or squads to reorder.</li>
              <li><span className="text-slate-200">Assets</span> - vehicles, static weapons, rallies, crates and paradrops. Click an asset icon to hide or show it for the active stage; locked assets cannot move.</li>
              <li><span className="text-slate-200">Vehicles</span> - drag to move, claim for a squad, and select a route to add turning points.</li>
              <li><span className="text-slate-200">Draw</span> - use the drawing tools for lines, areas, labels and markers. Outline and label size are in the drawing options bar.</li>
            </ul>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><MousePointer2 className="h-3 w-3" /> Map controls</h3>
            <div className="grid grid-cols-1 gap-x-6 gap-y-1 font-mono text-[11px] text-slate-400 sm:grid-cols-[auto_1fr]">
              {CONTROL_ROWS.map(([keys, action]) => (
                <div key={keys} className="contents">
                  <span className="text-slate-300">{keys}</span>
                  <span>{action}</span>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Clock className="h-3 w-3" /> Stages</h3>
            <p className="text-slate-400">
              Drag stage cards to set briefing order. New stages inherit the previous stage's drawings and vehicle positions.
              Mission clocks are optional; hover a stage and press Delete to remove it.
              Asset visibility, drawings and vehicle moves are saved per stage.
            </p>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Download className="h-3 w-3" /> Export</h3>
            <p className="text-slate-400">
              Export a 16:9 PowerPoint, a matching PDF, a ZIP of stage PNGs, or a roster-only brief.
              The amber frame sets the crop. Stage notes become slide notes; map PNGs render at 2048 or 3072 px.
            </p>
          </section>

          <section className="rounded border border-white/10 bg-black/25 px-3 py-2">
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-400"><Moon className="h-3 w-3" /> Data</h3>
            <p className="text-[11px] text-slate-500">
              Vanilla Project Reality: BF2 map, flag and spawn data. Night layers are detected from each layer's active lighting files.
              The planner is a static site: no accounts, no server, and plans stay in the browser.
            </p>
          </section>
        </div>

        <div className="flex items-center justify-between border-t border-white/10 px-5 py-3">
          <a href="https://github.com/Vaaankas/pr-operations-planner" target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-amber-300">
            <ExternalLink className="h-3.5 w-3.5" />
            Source on GitHub
          </a>
          <button onClick={onClose} className="rounded bg-amber-400 px-4 py-2 text-xs font-bold text-black hover:bg-amber-300">Close</button>
        </div>
      </div>
    </div>
  )
}
