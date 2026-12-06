# Chinese Meaning Prompt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put Chinese meanings before English words in normal practice and Boss challenge questions.

**Architecture:** Reorder the existing meaning and word nodes, and style both with one shared prompt-card treatment. No question or game state changes.

**Tech Stack:** TypeScript DOM rendering and existing CSS.

**Spec:** `docs/superpowers/specs/2026-11-30-chinese-meaning-prompt-design.md`

## Global Constraints

- Do not change question content, answer behavior, timing, score, or battle rules.
- Omit the prompt card when a question has no Chinese meaning.
- Keep current word size, choices, and responsive layout.

## Review Focus

- Questions without a meaning do not leave an empty card.
- Boss challenge and normal practice show the same prominent prompt treatment.
- Correct-answer and wrong-answer states remain visible on the English word.
- Mobile layouts keep the prompt above the word without horizontal overflow.

---

### Task 1: Move meanings into a prominent prompt card

**Files:**
- Modify: `src/main.ts`
- Modify: `src/modules/boss-challenge.ts`
- Modify: `src/app.css`

**Interfaces:**
- Consumes: Existing `Question.meaning` and question rendering functions.
- Produces: A labeled Chinese prompt above the English word in regular and Boss questions.

- [x] Add the labeled prompt card before `formatQuestion(question)` in regular practice.
- [x] Use the same labeled card above Boss challenge words.
- [x] Style the card with the current grass, stone, and oak palette; preserve word and choice sizes.
- [x] Run `npm run typecheck && npm run build` and confirm the production page is regenerated.
