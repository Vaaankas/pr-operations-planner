import { useEffect } from 'react'
import { X, MousePointer2, Pencil, Clock, Download, ExternalLink, ShieldCheck } from 'lucide-react'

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
      <div onClick={(e) => e.stopPropagation()} className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-white/15 bg-[#0b110d] shadow-2xl">
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3">
          <ShieldCheck className="h-4 w-4 text-amber-400" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-slate-200">Field manual</span>
          <button onClick={onClose} className="ml-auto text-slate-500 hover:text-slate-200"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-[12px] leading-relaxed text-slate-300">
          <section>
            <h3 className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90">Workflow</h3>
            <ol className="list-decimal space-y-1 pl-5 text-slate-400">
              <li>Pick a map and layer. Every PvP layer keeps its own vehicle manifest, control points and SGID attack routes.</li>
              <li>Toggle routes and individual flags in the Routes tab. Multiple routes can be visible at once.</li>
              <li>Fill the roster: 50-player reference, commander, up to nine squads. Drag the grip handles to move players or reorder squads.</li>
              <li>Place or move vehicles, claim them for squads, then draw the scheme of manoeuvre. Drag a vehicle route to add turning points; right-click a turning point to remove it.</li>
              <li>Assets are split into Vehicles and Other. Click an asset icon to hide or show it on the current stage; static assets cannot be moved.</li>
              <li>Add stages, drag them into briefing order, and optionally give them a mission-clock time. A new stage inherits the previous stage's drawings and vehicle positions.</li>
              <li>Export a PowerPoint, PDF, PNG maps, or a roster-only brief. Everything autosaves in this browser.</li>
            </ol>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><MousePointer2 className="h-3 w-3" /> Controls</h3>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-[11px] text-slate-400">
              <span>Wheel</span><span>Zoom to cursor (20×)</span>
              <span>Drag empty map</span><span>Pan (Select tool)</span>
              <span>Middle mouse drag</span><span>Pan only; never selects or edits</span>
              <span>Click / drag</span><span>Draw lines, arrows and areas</span>
              <span>V / P / L / A / D</span><span>Select, draw, line, arrow, ruler</span>
              <span>R / O / G / T</span><span>Rect, ellipse, polygon, label</span>
              <span>M / N / E</span><span>Markers, enemy markers, erase</span>
              <span>Right click</span><span>Cancel the active drawing or vehicle move</span>
              <span>Ctrl+Z / Ctrl+Y</span><span>Undo / redo</span>
              <span>Delete</span><span>Remove selection</span>
              <span>Esc</span><span>Cancel current drawing</span>
              <span>Enter</span><span>Close polygon</span>
              <span>Left / Right</span><span>Previous / next stage</span>
              <span>Ctrl/Cmd + click</span><span>Add or remove an asset/drawing from the selection</span>
              <span>Shift + drag</span><span>Box-select visible vehicles</span>
              <span>Shift + click selected</span><span>Set that vehicle as the group rotation pivot</span>
              <span>Shift + drag selected</span><span>Start a route point from the vehicle's move-start position</span>
              <span>Shift + rotate handle</span><span>Rotate each selected vehicle in place</span>
              <span>Drag selected group</span><span>Move all movable, spawned vehicles together</span>
              <span>Click asset icon</span><span>Hide/show the asset for the current stage</span>
              <span>Drag vehicle path</span><span>Insert or move a turning point</span>
              <span>Right-click turn point</span><span>Remove that turning point</span>
              <span>Outline</span><span>Black stroke around drawing tools and labels</span>
              <span>Label SIZE</span><span>Font size for new labels</span>
              <span>Dashed</span><span>Available for line, arrow, ruler, rect, ellipse and polygon</span>
            </div>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Pencil className="h-3 w-3" /> Map symbology</h3>
            <p className="text-slate-400">
              Asset glyphs are the in-game vehicle silhouettes, tinted by team or claiming squad. Flags use the in-game capture-point flag sprites and real capture radii.
              Attack lanes follow the layer's AASv4 SupplyGroupId order; parallel flags connect by dashed spokes. Toggle any combination of routes and flags.
              The amber frame on the map sets the export crop; drag its edges or handles, or reset it with the crop button in the Stage panel.
              Delayed spawns are dimmed with their timer only when a mission clock is set. Vehicle trails start at the previous stage's position and use the vehicle's colour.
              Player status cycles blank → green ✓ (confirmed) → amber ? (uncertain).
            </p>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Clock className="h-3 w-3" /> Stages</h3>
            <p className="text-slate-400">
              Drag stage cards in the timeline to set briefing order. Mission clocks are optional; untimed stages omit the clock from the timeline and exports.
              Notes become the left column of the exported stage slide and the speaker notes of the PPTX.
              Hiding an asset affects only the active stage; switching stages restores that stage's visibility list.
            </p>
          </section>

          <section>
            <h3 className="mb-1 flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-400/90"><Download className="h-3 w-3" /> Exports</h3>
            <p className="text-slate-400">
              PowerPoint uses a 16:9 layout with a title slide, roster table, and one slide per stage. PDF mirrors that layout.
              PNG export bundles every stage into a ZIP. Rendered at 2048 or 3072 pixels per map.
            </p>
          </section>

          <section className="rounded border border-white/10 bg-black/25 px-3 py-2">
            <h3 className="mb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-400">Credits & data</h3>
            <p className="text-[11px] text-slate-500">
              Map imagery, control points, and vehicle spawn data are extracted from Project Reality: BF2.
              Project Reality is the work of its developers and community; this planner ships only downscaled map renders and derived spawn data.
              Interface and planner artwork are original to this tool; marker, vehicle and flag icons are derived from in-game sprites.
              Built as a static site; no accounts, no server, plans stay in the browser.
            </p>
          </section>
        </div>
        <div className="flex items-center justify-between border-t border-white/10 px-5 py-3">
          <a
            href="https://github.com/Vaaankas/pr-operations-planner"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-amber-300"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Source on GitHub
          </a>
          <button onClick={onClose} className="rounded bg-amber-400 px-4 py-2 text-xs font-bold text-black hover:bg-amber-300">Close</button>
        </div>
      </div>
    </div>
  )
}
