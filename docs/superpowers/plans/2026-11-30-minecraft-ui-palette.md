# Minecraft UI Palette Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the practice app’s page colors feel like they belong with its Minecraft-style battle scene.

**Architecture:** Keep the existing page structure and update only CSS colors. Use a pale grass-green page background, light stone content surfaces, oak-brown outlines and control details, and reserve blue/orange for team and answer feedback.

**Tech Stack:** Existing CSS, TypeScript build script, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-minecraft-ui-palette-design.md`

## Global Constraints

- Do not change page layout, game images, game rules, or answer behavior.
- Keep existing responsive breakpoints and controls.
- Do not add dependencies.
- Keep text and controls easy to distinguish from their backgrounds.

## Review Focus

- Large background areas remain soft enough for long reading sessions.
- Text, borders, and disabled controls remain distinguishable on stone surfaces.
- Answer feedback remains recognizable while blue/orange are used sparingly.
- The battle canvas keeps its own colors and remains visually integrated with the page.
- Mobile and desktop continue to use the current layout.

---

### Task 1: Unify page palette

**Files:**
- Modify: `src/app.css`

**Interfaces:**
- Consumes: Existing selectors for the page, cards, buttons, answer states, and game container.
- Produces: A consistent Minecraft-inspired palette without changing DOM or behavior.

- [x] Define reusable CSS color tokens for grass, stone, oak, team blue, enemy orange, and feedback states.
- [x] Apply those tokens to page background, main surface, navigation, buttons, inputs, question area, and game shell; leave battle canvas and sprites unchanged.
- [x] Run `npm run typecheck && npm run build` and confirm the production page is regenerated.
