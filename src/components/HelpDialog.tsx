import { useEffect } from 'react'
import { X, MousePointer2, Download, ExternalLink, ShieldCheck, Database } from 'lucide-react'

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
      <div onClick={(e) => e.stopPropagation()} className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-white/15 bg-[#0b110d] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3">
          <ShieldCheck className="h-4 w-4 text-amber-400" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-slate-200">Field manual</span>
          <button onClick={onClose} className="ml-auto text-slate-500 hover:text-slate-200" aria-label="Close help"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12px] leading-relaxed text-slate-300">
          <section>
            <h3 className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90">Build the plan</h3>
            <div className="space-y-1.5 text-slate-400">
              <p><span className="text-slate-200">Roster</span> - commander, up to nine squads; reorder or drop a squad/CMD icon on the map.</p>
              <p><span className="text-slate-200">Routes</span> - show lanes and flags; multiple lanes can be visible.</p>
              <p><span className="text-slate-200">Assets and vehicles</span> - move, claim and route vehicles; click icons to hide/show; locked assets cannot move.</p>
              <p><span className="text-slate-200">Draw</span> - freehand, shapes, labels and markers.</p>
              <p><span className="text-slate-200">Stages</span> - reorder cards; new stages inherit drawings and positions; clocks optional; visibility is per stage.</p>
              <p><span className="text-slate-200">Frame</span> - orange box sets the stage export crop; click it, drag inside to move, drag handles to resize; reset it from the stage panel.</p>
              <p><span className="text-slate-200">Orders</span> - drop squad or CMD icons into the Stage Orders box.</p>
            </div>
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
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Download className="h-3 w-3" /> Export</h3>
            <p className="text-slate-400">
              Preview the roster and stage slides at the export layout before generating files.
              Export a 16:9 PowerPoint, a matching PDF, a ZIP of stage PNGs, or a roster-only brief.
              The amber frame sets the crop; stage notes become slide notes; map PNGs render at 2048 or 3072 px.
              Preview approximates the export; PowerPoint and PDF fonts and spacing can differ by viewer.
            </p>
          </section>

          <section className="rounded border border-white/10 bg-black/25 px-3 py-2">
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-400"><Database className="h-3 w-3" /> Sources and storage</h3>
            <p className="text-[11px] text-slate-500">
              83 vanilla Project Reality: BF2 maps and 400 PvP layers. Map art, flags, tickets, spawns, static assets and AAS routes are extracted from the game.
              The planner is a static site: plans stay in this browser and can be exported as JSON.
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
