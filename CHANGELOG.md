# Changelog

## 1.0.1 — 2026-12-10

Complete XPI maintenance release. Install over the existing version and fully restart Zotero.

- Lock all direct and transitive Python packages for the Windows x64 / CPython 3.12.13 service and both PDF2zh engines. Every new/repair package installation requires SHA-256 hashes and binary wheels; failures never fall back to unverified installs. The default package source is official PyPI.
- Start the service through a bundled standard-library bootstrap and a separate, reusable server environment. Preserve healthy existing translation environments, user API configuration, PDF attachments and caches; historical installs are not retroactively authenticated.
- Remove the toolkit's obsolete plugin-installation and script-debug URL bridges at build time, with an exact upstream source digest check. Preserve the existing menu and prompt APIs.
- Add safe migration of new lock/bootstrap resources, reject unknown edits, and retain resumable updates.
- Add upgrade, dependency-installation and toolkit regression checks. Keep the same add-on ID and GitHub update channel.

## 1.0.0 — 2026-12-04

First formal **Zotero PDF Pair** release, based on the 0.5.0 feature set.

- Unified product name, main icon and contact link: https://changym963.github.io/.
- Removed inherited support links, group numbers, announcements, unused scaffold demos and automatic publication workflows.
- Bundled service updates only with PDF Pair. Known bundled resources are refreshed without reinstalling Python environments or replacing user configuration, PDFs or custom edits.
- Preserved the add-on ID, preferences, caches and attachment relationships for upgrades from 0.5.0.
- Included corresponding source, upstream notices and third-party licenses with an audited local packaging script.
- Connected the ChangYM963/Zotero-PDF-Pair GitHub update channel and added an illustrated Chinese guide with five actual UI screenshots and original bilingual demo files.

Features retained: side-by-side PDFs, optional synchronized scrolling, batch translation, mono translated attachments, bidirectional highlight alignment with optional API supplementation, Youdao handoff, OpenAI/Gemini/Qwen service settings, Qwen-MT Plus/Flash, separate translation and highlight models, and explicit local Key entry.

Compatibility: Zotero 10.0.6–10.0.x. Managed local translation startup is Windows-only. Provider tests use mocked responses; real account availability and billing are not certified by the release test suite.
