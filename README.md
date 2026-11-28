# PR Operations Planner

**Live:** https://vaaankas.github.io/pr-operations-planner/

A browser-based mission planning board for **Project Reality: BF2**. Pick any PvP map and layer, lay out the 50-player roster, place every opening vehicle on its real spawn point, draw the scheme of manoeuvre, build a stage timeline, and export a brief as PowerPoint, PDF or map images.

Static site. No accounts, no backend, no tracking. Plans live in the browser.

## What it does

- **84 maps / 402 PvP layers** extracted from a local PR install: AAS (`gpm_cq`), Insurgency (`gpm_insurgency`) and Skirmish (`gpm_skirmish`). CNC is deliberately excluded.
- **Accurate 2D map art** - the in-game minimap and its A-M / 1-13 grid. Overlays are mirrored against the texture axis so flags, vehicles and drawings land on the correct terrain.
- **Opening vehicle manifest** - every spawner, with team, localized name, weapon variant, template, rotation, respawn and real world position. Vehicle icons come from each template's own minimap icon; kit pickups use PR kit icons.
- **Stage visibility** - toggle vehicles, enemy vehicles, static assets, objectives, markers, base protection, restricted areas, drawings, labels and vehicle paths.
- **Protection overlays** - team-colored base-protection DOD polygons from inverted CombatAreas, with a static collision-mesh fallback. Restricted maps darken the outside of the allowed play area without covering drawings.
- **Objectives and caches** - objective flags, route groups and possible insurgency cache locations. Cache markers are bright red and report `Possible cache location` in the corner hover panel.
- **AASv4 routes** - flags are ordered from each layer's SupplyGroupId: three-digit `ABC` or six-digit `AABBCC`, where A is capture order, B is the random flag count and C is the route. Leading zeroes are significant. Parallel flags use `ALL N` or `RANDOM N OF M` group labels.
- **Localized flags and tickets** - English control-point names from `prmaps.utxt`, in-game flag sprites, capture ticket loss, and click-to-cycle owners for capturable flags.
- **50-player roster** - up to nine squads, commander, reserves, kit limits, confirmed/uncertain status, drag ordering, and roster-only export.
- **Tactical drawing** - draw, line, arrow, ruler, rectangle, ellipse, polygon fill, labels, markers and commander-order glyphs. Drawing strokes and arrowheads scale with map zoom using damped scaling so high zoom stays usable.
- **Vehicle trails** - vehicles inherit previous-stage positions and draw color-coded trails with editable turning points.
- **Stage timeline** - drag stages into briefing order. Mission clocks are optional; untimed stages omit the clock and clock-dependent timers. New stages inherit drawings and vehicle positions.
- **Layering** - flag icons and names stay above all map layers. Vehicle names render above their icons; overlapping labels are decluttered in screen space.
- **Interaction** - map and asset hover stay synchronized; vehicle selection resolves by nearest icon center; vehicle paths accept drag-created points after selection; empty-map clicks clear selection; panning cancels when the pointer leaves the map; the browser tab shows the operation name.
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
- `public/data/assets.json` - flags, marker icons, vehicle/template icons, orders
- `public/data/maps/*.webp` - minimaps
- `public/data/thumbs/*.webp` - picker thumbnails
- `public/data/vehicle-templates.txt` - classification report

The extractor uses Pillow. On the bundled DSH runtime:

```powershell
& "$env:DSH_PYTHON" tools/extract/extract.py
```

## Data regeneration notes

`--skip-images` preserves existing map thumbnail metadata. Existing marker manifest entries are preserved across rebuilds. Generated layer JSON and the main index remain authoritative outputs; `--only` is intended for temporary subsets and should not replace a published full dataset.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy.yml` builds and publishes `dist/` when manually dispatched.

1. Create a GitHub repository and push this folder.
2. Repository **Settings -> Pages -> Build and deployment -> Source: GitHub Actions**.
3. Push to `main`, then run the workflow manually. The site appears at `https://<user>.github.io/<repo>/`.