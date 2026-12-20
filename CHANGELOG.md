# Changelog

## 1.0.0 — 2026-12-20

First public release.

- Added a DSH Host tool (`elang_reading`) and runtime skill (`zju-elang-reading`) for the Elang Reading Voyage exercises.
- Added automatic discovery of the topics visible to the signed-in account. No personal topic is hard-coded; a first-time user chooses a topic from the live site, or an administrator may explicitly configure optional defaults.
- Kept user state in an OS-specific, per-user data directory outside the repository. Login profiles, cookies, captcha images, and saved topic state are git-ignored.
- Retained explicit login and captcha handoffs, answer protections, scrolling/timer checks, and score verification.
- Added MIT licensing for this project and collected the notices for the vendored Apache-2.0 Playwright component.
- Added dependency-free Node tests for option matching, topic selection, answer safeguards, readiness checks, and release hygiene.
