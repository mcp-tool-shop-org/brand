---
title: Brand Handbook
description: Complete guide to the Brand centralized asset registry CLI.
sidebar:
  order: 0
---

Brand is a centralized brand asset registry for GitHub organizations. Instead of scattering logo copies across 100+ repos, Brand keeps every logo in one place with SHA-256 integrity verification.

## What Brand does

- **Collects & hosts** canonical primary logos (`logos/<slug>/readme.<ext>`), named showcase galleries (`logos/<slug>/<gallery>/*`), and 3D models with switchable evidence channels (`logos/<slug>/model/*`, Git LFS)
- **Tracks** every asset with SHA-256 hashes and explicit roles in `manifest.json`
- **Verifies** integrity on every CI push — catches accidental overwrites, corruption, and disk-vs-manifest drift
- **Audits & reconciles** repos locally or against a live GitHub org (`--remote`) — catching broken references, badge collisions, Markdown traps, and renamed/archived/orphaned slugs
- **Migrates & syncs** consuming README logo URLs and dynamic `brand:gallery` blocks

## How it works

Every canonical logo lives under `logos/<slug>/readme.<ext>`. The manifest maps each tracked file to its SHA-256 hash, byte size, format, and role (`primary`, `gallery`, `model`, `channel`, or `model-manifest`). CI runs `brand manifest --check` on every push — if any file has changed without the manifest being updated, the build fails.

When you update a logo across the org, you change one file and the `raw.githubusercontent.com` URLs that every consuming repo references update automatically.

## Quick links

- [Getting Started](/brand/handbook/getting-started/) — install and first run
- [CLI Reference](/brand/handbook/reference/) — all 10 commands, flags, and exit codes
- [Security](/brand/handbook/security/) — what the SHA-256 manifest proves, what it does not, and the sync tripwire
- [For Beginners](/brand/handbook/beginners/) — new to Brand? start here
