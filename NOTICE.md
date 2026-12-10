# Zotero PDF Pair 1.0.0 — sources and licenses

Maintainer: Yiming Chang — https://changym963.github.io/

Copyright (C) 2026 Yiming Chang for the PDF Pair modifications. Existing upstream copyrights and author notices remain applicable. This distribution is licensed under GNU AGPL v3 or later except for separately licensed components below. See `LICENSE`.

## Reader foundation

- Split-View Reader by Fuling Lin and contributors: https://github.com/zerolfl/zotero-split-view-reader
- Base revision: `600f1bd99d9a52a99683702f6681bf34b83bfec3`.
- Reader event bridge and page-alignment work by MicroGrey, PR 27: https://github.com/zerolfl/zotero-split-view-reader/pull/27
- Patch revision: `da48945321ae52f13edba683eb67b0e263f65f95`.
- License: AGPL-3.0-or-later. Bootstrap and development structure also derive from the Zotero Make It Red example and the Zotero plugin template by windingwind and contributors; source comments preserve those origins.

## Translation service

- Zotero PDF2zh by guaguastandup and contributors: https://github.com/guaguastandup/zotero-pdf2zh
- Base revision: `e783bb9ffd5cf3caf0efbb2cfd4d19f8d9f8a09e`, server 4.1.8, under AGPL-3.0. See `addon/managed/PDF2zh-LICENSE.txt`.
- `vendor-source/pdf2zh-ondemand-4.1.8.2-source.zip` preserves the original source snapshot and preceding local on-demand modifications. The authoritative files for this release are in `addon/managed/server/` and `addon/content/scripts/`.
- PDF2zh-next, BabelDOC and other Python packages are installed separately at runtime and retain their respective licenses. They are not represented as original PDF Pair code.

## Toolkit, dictionary and icons

- Zotero Plugin Toolkit, copyright 2022 windingwind, MIT: https://github.com/windingwind/zotero-plugin-toolkit. Full license: `addon/licenses/zotero-plugin-toolkit-MIT.txt`.
- The 1.0.1 build pins Toolkit 5.1.0-beta.13 and applies `scripts/toolkit-hardening.mjs`: its obsolete global script-execution and add-on-installation URL bridges and initialization calls are removed, while Menu/Prompt APIs are retained. The exact upstream module SHA-256 is verified before patching; dependency drift stops the build. These local modifications retain the toolkit's MIT license.
- CC-CEDICT, copyright its contributors, CC BY-SA 4.0. Original snapshot `2026-11-09T04:23:50Z` is in `vendor-source/cc-cedict.txt.gz`. Changes and source links: `addon/content/highlight-lexicon-LICENSE.txt`. The dictionary and adaptation remain under CC BY-SA 4.0, separate from the code license.
- The main PDF Pair icon was created for this release. Generic toolbar icons inherited with the reader include Material Symbols by Google, Apache License 2.0; see `addon/licenses/material-symbols-Apache-2.0.txt`.

## PDF Pair modifications

Changes through 0.5.0 include a separate plugin identity; Zotero 10 compatibility; linked scrolling and page calibration; attachment search; Youdao handoff with verified temporary-copy cleanup; PDF2zh mono attachment import, reuse and batch processing; local phrase-based highlight alignment; provider-specific API alignment and caches; separate full-document/highlight model settings; OpenAI, Gemini and Qwen integration with local temporary relay tokens.

The 1.0.0 release, 2026-12-04, replaces inherited product branding and contact links, adds the maintainer's contact page and a new main icon, removes unused template examples and inherited publishing automation, disables upstream service notices/updating, and adds guarded refresh of bundled service resources. Configuration identities are retained for in-place upgrades. Upstream copyright and author headers are deliberately retained.

This is an independently maintained derivative, not an official release or endorsement by Zotero, the reader/translation upstream projects, or model providers. When redistributing the XPI, provide the matching complete source archive and these notices as well.
