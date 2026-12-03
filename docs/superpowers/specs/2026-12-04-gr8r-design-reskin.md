# 2026-12-04 — Gr8r Studio design reskin

## Intent
Adopt the visual language of `gr8rstudio/gr8r-studio` (preview: gr8r-taskmanagement.vercel.app)
across the API Studio admin UI. The studio keeps every route, component and behavior;
this is a CSS-level reskin, not a port of gr8r's plain-JS component library.

## Approach chosen
**Full visual reskin via `apps/web/src/app/globals.css`.**
- Replace shadcn semantic tokens with gr8r's warm off-white / ink palette and swappable indigo accent.
- Use the already-installed Geist font (currently shadowed by an "Outfit" override).
- Restyle the admin shell (sidebar, nav groups, topbar breadcrumbs, inspector, tables, statusbar)
  to gr8r's compact 30px row rhythm, 252px sidebar, 46px topbar, 24px content gutter and
  hairline borders with raised active items.
- Map semantic status colors to gr8r's green/amber/red/blue/violet tokens.
- Kept: shadcn component structure, React Flow canvas, all dialogs/forms, dark mode via `next-themes`.
- Rejected: wholesale port of gr8r's JS components (high regression risk, no benefit for
  functionality that already exists here); token-only tweak (insufficient visual fidelity).

## Constraints
- No new dependencies. No component/route rewrites. Dark mode must keep working.
- Confirmation modals remain shadcn AlertDialog; JSON/key-value editing remains the large Dialog.
- Reduced radius retained (6–8px), neutral surfaces, accent only for primary actions and active state.

## What is left to the implementer
- Rewrite token blocks, base typography and the final admin design-system section.
- Verify with `pnpm --filter web build`, `pnpm --filter web typecheck`, and Playwright UI replay.
- Commit and push.
