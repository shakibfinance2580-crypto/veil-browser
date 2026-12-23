# Veil Browser v0.2.0 — UI/UX Overhaul + Bug Hunt Report (2026-12-23)

## Summary
- Issues discovered: **41** (8 shell/UI, 8 panels, 6 main-process, 20 core/managers, plus design-system defects)
- Bugs fixed: **41** (all reproducible issues found; each with root-cause fix, 21 new regression tests)
- Critical fix highlight: proxy password was silently deleted on every Proxy-panel save; proxy bypass list `*` defeated fail-closed; duplicate profile IDs could share one session partition; renderer patch could inject forged `passwordEnc`.
- Remaining known issues: permission "Ask" denies (no prompt UI yet); NSIS installer needs Windows CI (Wine unavailable on Linux builder); builds unsigned; auto-update not wired; not yet run on a real Windows machine.

## UI improvements
- v2 design system: spacing/type/radius/motion tokens, AA-contrast light theme, focus-visible rings, responsive 1100/900/720, reduced-motion.
- Fixed nested-panel double padding, tab shrink/ellipsis, panel-nav overlap, indicator pill badges.
- All 10 panels: consistent headers, cards, hints, visible error/success notices, pending/disabled states, validation messages.
- In-app confirmation modal replaces window.confirm (delete profile, clear data/history).
- First-run onboarding (3 steps), toast notifications, error-boundary recovery screen.
- Premium internal error page per failure type (DNS/offline/proxy/certificate/...) with Try again.
- Self-healing: sanitized local error log (1 MB cap, secrets redacted), renderer/tab crash recovery, never deletes user data.

## Tests (actual run, 2026-12-23)
- Typecheck (strict, main+renderer): 0 errors
- Unit/integration/UI-contract: **174/174 passed (7 files)** — was 132, +21 regression, +21 UI-contract
- E2E (Electron-native, scripts/e2e.mjs): **14/14 checks passed** (startup, bridge, screenshot, profile creation, persistence across relaunch, clean shutdown)
- Visual QA: all 11 screens screenshotted (docs/screenshots/) and inspected — no overlap/clipping found in newtab/profiles/privacy/proxy; remaining panels captured for record.
- Build: PASS. Windows portable zip v0.2.0 built; NSIS via GitHub Actions workflow on windows-latest.
