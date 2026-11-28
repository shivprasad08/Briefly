# Briefly

RAG document assistant. Frontend: Next.js 14 App Router, TypeScript, Tailwind, Radix, framer-motion, lucide-react (`frontend/`). Backend: FastAPI, PostgreSQL + pgvector, local fastembed embeddings, Groq LLM (`backend/`).

## Environment
- Windows / PowerShell. The venv's `.exe` launchers are broken: always use `python -m pip`, `python -m pytest`, `python -m uvicorn`.
- Dev DB: Docker container `briefly_db` on 5432. Test DB: `docker compose up -d postgres-test` on 5433.
- Never commit or push unless asked.

## UI/UX skills

Taste, a11y, bans, voice, and icon library for this project live in `.ux-profile.md`.
Run `setup-ui-ux-skills` again only to change those defaults.
Before UI or microcopy work, read `.ux-profile.md`, then the matching domain skill (page-patterns, viewports, forms, surfaces, loaders, empty-states, copy, motion).
Before creating a new page, read `page-patterns` and name the pattern. Do not write page markup until the pattern is named.

## UI rules (summary of .ux-profile.md)
- Aesthetic: Linear's precision with Readwise Reader / Reducto's document feel. Editorial, calm, paper and ink. Light theme by default; dark is graphite, never #000.
- Banned: gradients (incl. text gradients), glassmorphism/backdrop-blur, glows/coloured shadows, 3D/particle/canvas heroes, meteors, dot matrices, mesh backgrounds, emoji as icons, purple/blue accents, coloured card grids, scroll-jacking, bouncy springs.
- Accessibility: WCAG 2.1 AA, full keyboard support, visible focus, prefers-reduced-motion respected.
- Microcopy: plain, short, verb-first, no exclamation marks, no "AI magic" language.
- Icons: lucide-react only, 16px, stroke 1.5.
- Highlighter yellow is reserved for evidence (highlights, citation markers, the quoted passage). Never use it for buttons, links, focus rings or decoration.
- Use the design tokens (`frontend/app/globals.css`, mapped in `frontend/tailwind.config.ts`) and the components in `frontend/components/ui`. Reference: `/dev/styleguide`.
- Control heights: inputs/selects/md buttons 36px with fine pointers, 44px with coarse (`pointer-fine:` / `pointer-coarse:` variants); icon buttons and toolbar controls 32px.
- Elevation: borders first; the only shadow is `shadow-overlay` for popovers and menus.
- Motion: only opacity, transform and background-size; durations `duration-1/2/3` (120/180/240ms), `ease-standard`.
