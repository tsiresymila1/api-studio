# 2026-12-04 — Gr8r Studio design reskin

## Intent
Adopt the visual language of `gr8rstudio/gr8r-studio` (preview: gr8r-taskmanagement.vercel.app)
across the API Studio admin UI. The studio keeps every route, component and behavior;
this is a CSS-level reskin, not a port of gr8r's plain-JS component library.

## Approach chosen
**Clean rebuild — `globals.css` written from scratch from gr8r's tokens/shell/components,
not layered over the old design.** Follow-up feedback confirmed the first overlay attempt still
looked like the old UI, so all legacy styles were removed.
- gr8r palette on `:root`, redefined (not inverted) `.dark`; Geist 13.5px; 16px/1.8 icons
  matching gr8r's Lucide subset.
- New shell rules: 252px grouped sidebar with raised active items, 46px breadcrumb topbar,
  24px gutter, dense tables, 360px inspector with wrapping segmented tabs.
- Minor structural fixes: removed a stray separator in the editor topbar, fixed the node picker's
  chevron escaping its control, breadcrumb separators.
- Kept: shadcn component structure, React Flow canvas, all dialogs/forms, dark mode via `next-themes`,
  every route and behavior.
- Rejected: wholesale port of gr8r's JS components (high regression risk); styling on top of the
  previous CSS (left behind mismatched sizes and stray elements).

## Constraints
- No new dependencies. No component/route rewrites. Dark mode must keep working.
- Confirmation modals remain shadcn AlertDialog; JSON/key-value editing remains the large Dialog.
- Reduced radius retained (6–8px), neutral surfaces, accent only for primary actions and active state.

## What is left to the implementer
- Rewrite token blocks, base typography and the final admin design-system section.
- Verify with `pnpm --filter web build`, `pnpm --filter web typecheck`, and Playwright UI replay.
- Commit and push.
