# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.2](changelog/0.4.x/0.4.2.md) — 2026-12-29

Route profiles favor submitted waypoints and can report each leg’s climb and descent. Terrain tools show the collection dates of USGS 3DEP rasters when available.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-12-25

Private bathymetry surveys can now run alongside public Open Topo Data terrain.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-12-14

Sample a private bathymetry survey and estimate the mast height needed to clear a sightline or a selected stretch.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-11-11

Batch 3DEP sampling for profiles, grids, and sightlines, correct spot elevation acquisition dates, and disclose sample-count and sightline spacing limits.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-28

Publish the elevation-guide skill for terrain workflows, declare stateless HTTP by default, and adopt mcp-ts-core 0.13.18 with updated plugin and desktop-bundle packaging.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-17 · ⚠️ Breaking

Terrain sampling and provider reliability

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-10-01

Line of sight takes a water level for lines over USGS 3DEP bay bathymetry and reports first Fresnel zone clearance for radio links; profile spacing notices key on the finest source and hold at the 250-sample cap.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-10-01

First published release — four tools for point elevations, route profiles, elevation grids, and terrain line of sight, answered by USGS 3DEP inside its coverage and Open Topo Data (SRTM, then Mapzen) elsewhere, with no API key; every value names the dataset that answered it.

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-09-29

Unpublished project scaffold from @cyanheads/mcp-ts-core — no package was released under this version.
