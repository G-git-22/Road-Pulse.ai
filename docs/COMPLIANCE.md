# Submission checklist (Configure 2026)

Status as of 2026-11-29. Items marked **TODO** need the team.

| Requirement | Status |
|---|---|
| Genuine Condense usage | Done: Library simulator + 4 custom-transform deployments of the published `roadpulse` app, running in workspace "Crash Tester" (see `docs/ARCHITECTURE.md`) |
| Real-time processing | Done: about 5 readings/s; stage logs report event-to-stage delays of about 0.1–0.4 s (28 Nov) |
| ≤ 10 connectors | Done: 6 (simulator, 4 transforms, team webhook connector) |
| Synthetic or licensed data | Done: Condense simulator data; generated scenarios are labelled `SIMULATION` |
| No secrets in source | Done: `.env` is git-ignored; `.env.example` has no values. **Check before pushing:** `git status` must not list `.env` or `.mcp.json` |
| Public GitHub repository | Done: https://github.com/G-git-22/Road-Pulse.ai |
| Final commit SHA | See latest commit on `main` (`git log -1` on `https://github.com/G-git-22/Road-Pulse.ai`) |
| README, architecture, reproduction steps | Done: `README.md`, `docs/ARCHITECTURE.md` |
| Technical write-up | Partly: architecture and test evidence in `docs/`; a narrative write-up is **TODO** if the rulebook requires one |
| Demo video ≤ 5 minutes | **TODO**: script in `docs/DEMO.md` |
| Third-party code and assets | Disclose: React, Vite, Leaflet, kafkajs, Inter font (OFL), OpenStreetMap tiles (ODbL attribution shown), confluent-kafka, pydantic, h3 |
| AI assistance disclosure | Done: AI coding assistants (Claude / Anthropic and Antigravity / Google DeepMind) were used to help author code, cloud connector updates, and documentation |
| License | Done: MIT License (see `LICENSE`) |

The rulebook itself was not available to me; confirm each line against it.
