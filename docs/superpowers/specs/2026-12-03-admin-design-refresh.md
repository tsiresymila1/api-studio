# Design — Admin design refresh

## Intent

Replace the cluttered, multi-colored interface with a calm, predictable admin panel: neutral surfaces, one primary color, semantic status colors only, consistent spacing and typography.

## Decisions

- Tokens: neutral grayscale, near-black primary in light mode, near-white in dark mode, 6 px radius.
- Home: single project table with search, one primary CTA, no stat cards or mixed button groups.
- Editor: 240 px sidebar, grouped navigation, 56 px topbar, 366 px inspector, no shadows.
- Typography: 13 px base, 12 px labels, 11 px metadata, 20 px page title.
- Status: green `live`, neutral `draft`; all other colors are reserved for errors/warnings.

## Non-goals

- No component library replacement; shadcn/ui stays.
- No routing changes.
- No dark-mode inversion of brand colors.
