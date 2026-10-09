# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Most users are casual Sims 4 players managing their installed content and new downloads. Advanced users need deeper evidence and controls on demand, without a separate vocabulary or different set of destinations.

## Product Purpose

SimSuite helps players inspect their Sims 4 Mods, Tray, and Downloads folders; review new content, updates, duplicates, and items needing attention; and plan organization from current library facts.

## Positioning

A cross-platform desktop workbench that brings library browsing, intake, review, health, and organization planning together. The UI should make the next decision clear while keeping deeper evidence available when requested.

## Operating Context

Players use SimSuite while managing local Sims 4 folders on desktop. The app scans and indexes library facts, watches or reviews downloads and tracked update sources, and presents comparison and organization-preview workflows. Windows is the current observed desktop environment; cross-platform desktop support is intended from day one.

## Capabilities and Constraints

- The current production target is Sims 4; Sims 3 and Sims 2 support is read-only scaffolding.
- Library scans, duplicate comparison, download review, update tracking, folder setup, and organization previews are present.
- The current externally available organization flow ends at preview and review. Apply and Restore are not available from the UI; confirmation receipts do not authorize file changes.
- Visual design and copy must not imply that a scan, plan, or review changed files, or claim that a file is safe to delete, replace, or move.
- The UI uses one vocabulary across experience modes; modes change information density, not destinations or terminology.

## Brand Commitments

The owner prefers the existing Build/Buy theme's warm catalog brass and workshop contrast as the default visual reference. Other theme choices, including Sunroom, remain available in Settings. The experience should feel cozy and casual for most Sims players while allowing advanced users to go deeper on demand; do not assume that cozy requires a light background.

## Evidence on Hand

The runnable product is a Tauri desktop app with a React and TypeScript UI, Rust backend, and SQLite-backed local data. The repository contains no user testimonials, commercial benchmarks, or approved external brand assets; future work must not invent them.

## Product Principles

- Make the next useful action clear to a casual player.
- Keep advanced evidence available without making it the default reading burden.
- Preserve truthful, preview-only status until an actual guarded workflow exists.
- Keep destinations and language consistent across experience modes.
