# PR Operations Planner

**Live:** https://vaaankas.github.io/pr-operations-planner/

A browser-based mission planning board for **Project Reality: BF2**. Pick any PvP map and layer, lay out the 50-player roster, place every opening vehicle on its real spawn point, draw the scheme of manoeuvre, build a stage timeline, and export a brief as PowerPoint, PDF or map images.

Static site. No accounts, no backend, no tracking. Plans live in the browser.

## What it does

- **83 maps / 400 PvP layers** extracted from a local PR install: AAS (`gpm_cq`), Insurgency (`gpm_insurgency`) and Skirmish (`gpm_skirmish`). CNC and non-vanilla levels are deliberately excluded.
- **Accurate 2D map art** - the in-game minimap and its A-M / 1-13 grid. Overlays are mirrored against the texture axis so flags, vehicles and drawings land on the correct terrain.
- **Complete vehicle and asset manifest** - every spawner, with team, localized name, weapon variant, template, rotation, respawn and real world position. Includes tanks, helicopters, boats, logistics, static guns, ATGMs, bipods, kits, crates, ammocaches, rally points, paradrops and depots. Vehicle icons come from each template's own minimap icon; kit pickups use PR kit icons.
- **Stage visibility** - toggle vehicles, enemy vehicles, static assets, objectives, markers, base protection, restricted areas, drawings, labels and vehicle paths. Individual asset visibility is stored per stage; clicking an Assets icon hides or restores it for that stage.
- **Protection overlays** - team-colored base-protection DOD polygons from inverted CombatAreas, with a static collision-mesh fallback. Restricted maps darken the outside of the allowed play area without covering drawings.
- **Objectives and caches** - objective flags, route groups and possible insurgency cache locations. Cache markers are bright red and report `Possible cache location` in the corner hover panel.
- **AASv4 routes** - flags are ordered from each layer's SupplyGroupId: three-digit `ABC` or six-digit `AABBCC`, where A is capture order, B is the random flag count and C is the route. Leading zeroes are significant. Parallel flags use `ALL N` or `RANDOM N OF M` group labels.
- **Localized flags and tickets** - English control-point names from `prmaps.utxt`, in-game flag sprites, capture ticket loss, and click-to-cycle owners for capturable flags.
- **50-player roster** - up to nine squads, commander, reserves, kit limits, confirmed/uncertain status, drag ordering, and roster-only export.
- **Tactical drawing** - draw, line, arrow, ruler, rectangle, ellipse, polygon fill, labels, markers and commander-order glyphs. Drawing strokes and arrowheads scale with map zoom using damped scaling. Optional black outlines apply to every drawing tool; labels default to outlined text with a configurable font size.
- **Vehicle trails** - vehicles inherit previous-stage positions and draw color-coded trails with editable turning points. Selected routes are highlighted amber; shift-drag adds route points from the move-start position.
- **Stage timeline** - drag stages into briefing order. Mission clocks are optional; untimed stages omit the clock and clock-dependent timers. New stages inherit drawings and vehicle positions.
- **Layering** - flag icons and names stay above map layers. Selected and hovered vehicles then render above flags and flag labels. Vehicle names render above their icons; overlapping labels are decluttered in screen space.
- **Interaction** - map and asset hover stay synchronized; nearest-center vehicle selection; Ctrl/Cmd-click multi-selection; shift-drag marquee; group move/rotate with shift-click pivot and independent rotation; middle mouse is pan-only; stage changes preserve zoom; empty-map clicks clear selection; panning cancels when the pointer leaves the map; the browser tab shows the operation name.
- **Exports** - PPTX, print-ready PDF, stage PNG ZIP, and roster-only PPTX/PDF. Stage notes become PPTX speaker notes.
- **Autosave + JSON** - the active plan persists in `localStorage`; export/import `.prplan.json`.

## Quick start

Requirements: Node.js 20+ and pnpm 10/11.

```bash
pnpm install
pnpm dev
pnpm build
pnpm preview
```

The repository already contains the extracted dataset in `public/data/`. Project Reality is not required to run the site.

## Rebuilding the map data

The extractor reads a local PR installation. Default path:

```text
C:\Games\Project Reality BF2\mods\pr
```

Run:

```bash
python tools/extract/extract.py
# or point at another install
set PR_ROOT=D:\Games\Project Reality BF2\mods\pr
python tools/extract/extract.py
```

Useful options:

```bash
python tools/extract/extract.py --skip-images
```

It writes:

- `public/data/index.json` - map/layer index, factions, counts, image names
- `public/data/layers/<map>__<mode>__<players>.json` - flags, vehicle spawns, factions, protection, routes
- `public/data/assets.json` - flags, vehicle/template icons and orders
- `public/data/markers.json` - standalone curated marker sprite manifest
- `public/data/maps/*.webp` - minimaps
- `public/data/thumbs/*.webp` - picker thumbnails
- `public/data/vehicle-templates.txt` - classification report

The extractor uses Pillow. On the bundled DSH runtime:

```powershell
& "$env:DSH_PYTHON" tools/extract/extract.py
```

## Data regeneration notes

`--skip-images` preserves existing map thumbnail metadata. Marker sprites are standalone: canonical paths live in `public/data/markers.json`, and extraction does not regenerate or rewrite marker paths. Generated layer JSON and the main index remain authoritative outputs; `--only` is intended for temporary subsets and should not replace a published full dataset.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds and publishes `dist/` when manually dispatched.

1. Create a GitHub repository and push this folder.
2. Repository **Settings -> Pages -> Build and deployment -> Source: GitHub Actions**.
3. Push to `main`, then run the workflow manually. The site appears at `https://<user>.github.io/<repo>/`.