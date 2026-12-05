# Vela Design System

Portable design system for AI-assisted UI work in this repository.

This document is the single source of truth for design rules and token intent.
Theme values are defined in [styles.css](packages/ui/src/styles.css); do not maintain
a separate copy of their numeric color values in documentation.

This file is meant for coding agents. When generating or editing UI in this repo,
follow this file before inventing new visual rules.

**对齐来源**：`D:/web/zcode-ui-reference/DESIGN.md`。规则、命名与约束照搬 ZCode；
Vela 的差异只在主题色值与默认字号（见下）。

## Highest-priority UI constraint

The dedicated `text-ui-*` scale is a mandatory repository-wide constraint for
application interface typography:

- UI components must use `text-ui-xl`, `text-ui-lg`, `text-ui-base`, `text-ui-caption`,
  `text-ui-sm`, or `text-ui-xs`.
- Do not introduce Tailwind's built-in `text-base`, `text-sm`, or `text-xs` for application UI.
- Do not introduce arbitrary UI font sizes such as `text-[13px]` or inline `font-size` values.
- The only content-level exceptions are code, Diff, and terminal rendering that consume their
  independent numeric font-size settings. Their surrounding controls, labels, headers, and
  metadata must still use `text-ui-*`.
- Never implement interface font scaling by changing `html` or
  `document.documentElement.style.fontSize`; update only `--ui-font-size`.

Treat violations of this section as design-system defects, not stylistic preferences.

## Product Character

Vela is a desktop workspace for AI agents. The interface should feel quiet, dense,
precise, technical, neutral, and fast — operational rather than decorative.

Design for:

- long agent sessions
- high information density
- readable tool output and file diffs
- keyboard-driven workflows
- Windows-first, cross-platform potential
- internationalization and variable text length
- light and dark themes

Avoid:

- oversized marketing-style spacing
- gradients as the default UI language
- glassmorphism and blur-as-decoration
- bright full-surface brand fills
- decorative animation
- over-carding: not every region needs a card, border, and shadow
- ambiguous hierarchy between background, card, and popover surfaces
- looking like a generic AI chat UI

## Theme Modes

User-facing theme choices:

- System
- Light
- Dark

Vela ships its own neutral palette; it does not inherit ZCode's Zai variants. Token
**names** are the same as ZCode so that rules and components port directly.

## Color Palette

### Core semantic colors

- **Brand**: `--color-brand` — key emphasis, active indicators, brand-accented actions.
  Never use as a full-page background.
- **Accent Surface**: `--color-accent` — weak emphasis blocks, selected highlights,
  low-intensity branded surfaces.
- **Background**: `--color-background` — default page and app workspace background.
- **Background Alt**: `--color-background-alt` — alternate page region background.
- **Header / Panel / Sidebar**: `--color-header`, `--color-panel`, `--color-sidebar`
  Structural layout surfaces only. Do not reuse as generic card colors.
- **Surface**: `--color-surface` — low-elevation container surface.
- **Surface Hover**: `--color-surface-hover`
- **Card**: `--color-card` — standard content card background.
- **Card Selected**: `--color-card-selected`
- **Popover**: `--color-popover` — dialog, popover, floating panel background.
- **Menu**: `--color-menu` — dropdown and menu surface.
- **Menu Hover**: `--color-menu-hover`
- **Input**: `--color-input` — default editable field background.
- **Input Focused**: `--color-input-focused`

### Text colors

- `--color-foreground` — primary text.
- `--color-foreground-subtle` — secondary copy, supporting information.
- `--color-foreground-subtlest` — weak metadata, timestamps, hints.

Text hierarchy: `foreground` > `foreground-subtle` > `foreground-subtlest`.
Font size and color hierarchy are independent decisions; do not use color to
compensate for a wrong size role.

### Status colors

- `--color-success` / `--color-warning` / `--color-destructive` / `--color-info`

Use only for genuine semantic state. Never for decoration.

- running → `info`
- success → `success`
- needs approval / warning → `warning`
- failed → `destructive`
- idle / cancelled → `foreground-subtle`

## Color Usage Rules

- Use semantic tokens, not raw one-off color values.
- Prefer `bg-background + text-foreground` for page roots.
- Prefer `bg-card` or `bg-surface` for normal content containers.
- Prefer `bg-popover` or `bg-menu` for overlays; pair with `border-border`.
- Prefer `bg-hover` for generic hover and `bg-selected` for selection.
- Prefer `bg-primary text-primary-foreground` for the default primary button.
- Prefer text hierarchy to create information density before adding more borders or colors.
- Keep brand color usage sparse and intentional.
- Never mix `bg-background`, `bg-card`, and `bg-surface` without a clear layering reason.
- Never replace semantic tokens with ad hoc values like `text-white/60`, `border-white/10`,
  or arbitrary neutral alpha fills.

## Typography

### Font families

- **UI Sans**: the app's default `font-sans` stack for almost all interface text.
- **UI Mono**: `font-mono` for paths, commands, code, identifiers, shortcuts, commit hashes,
  model IDs, and terminal-like data.

### UI font tokens

Each `text-ui-*` utility maps to the corresponding `--text-ui-*` CSS token.

All interface typography must use the dedicated `text-ui-*` scale. The Appearance setting
controls `--ui-font-size`, whose default in Vela is `13px` (ZCode defaults to 14px):

| Token             | Formula                | Default |
| ----------------- | ---------------------- | ------: |
| `text-ui-xl`      | `--ui-font-size + 4px` |    17px |
| `text-ui-lg`      | `--ui-font-size + 2px` |    15px |
| `text-ui-base`    | `--ui-font-size`       |    13px |
| `text-ui-caption` | `--ui-font-size - 1px` |    12px |
| `text-ui-sm`      | `--ui-font-size - 2px` |    11px |
| `text-ui-xs`      | `--ui-font-size - 4px` |     9px |

- Changing the interface font size updates only `--ui-font-size`;
  never mutate the root `html` font size.
- Icons, spacing, radii, and other `rem`-based geometry must not scale with the
  interface font setting.
- Code, Diff, and terminal content retain their independent font-size settings; only their
  surrounding interface controls use `text-ui-*`.

### Type roles

| Token             | Primary roles                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `text-ui-xl`      | Markdown `h1` and equivalent first-level reading headings                                              |
| `text-ui-lg`      | Markdown `h2` and equivalent second-level reading headings                                             |
| `text-ui-base`    | Markdown `h3`-`h6`, body copy, common buttons, workspace and section titles, and other primary UI text |
| `text-ui-caption` | Compact supporting copy that must remain one step below body text                                      |
| `text-ui-sm`      | Secondary copy, supporting information, helper text, Tooltip copy, Markdown inline code                |
| `text-ui-xs`      | Tooltip keyboard shortcuts, badges, compact labels, counters, very weak metadata                       |

- Markdown `h3`-`h6` share `text-ui-base`; distinguish hierarchy through weight:
  `h3`-`h4` use `font-semibold`, `h5` uses `font-medium`, `h6` uses `font-normal`.
- Body copy and common controls normally use `text-ui-base font-normal`; titles and labels
  may strengthen weight without changing their semantic size role.
- Pair secondary copy with `text-foreground-subtle`. Pair weak metadata with
  `text-foreground-subtlest`.

### Markdown type scale

- User and assistant message containers: `text-ui-base`
- Body: `text-ui-base`
- Links: `text-ui-base`
- Inline code: `font-mono text-ui-sm`
- Code block body: default `14px`, configurable through code preview settings
- Code block header: `text-ui-base`
- Tables: `text-ui-base`
- h1: `text-ui-xl` / h2: `text-ui-lg` / h3–h6: `text-ui-base`

### Typography rules

- Keep UI text compact and readable.
- Prefer `font-medium` for headings and labels; avoid heavy weights unless there is a strong reason.
- Use monospace only where the content is inherently technical.
- Respect i18n expansion. Do not hard-code layouts that only work for short English labels.
- Do not depend on tight truncation as the only way a component survives translation.

## Spacing

Base spacing unit is `4px`.

Recommended rhythm:

- `4px`: tight icon/text spacing
- `8px`: compact control padding and inline gaps
- `12px`: dense list items and menu rows
- `16px`: standard card and panel padding
- `20px` to `24px`: larger sections or dialog interiors

Spacing rules:

- Keep dense operational UI compact by default.
- Prefer a small set of repeated gaps and paddings instead of arbitrary values.
- In flex layouts with text, add `min-w-0` where truncation or shrink is required.
- In nested scroll or split-panel layouts, add `min-h-0` where scrolling must be allowed.
- Prefer `w-full + max-w-*` over hard-coded widths when possible.

## Radius

Radius follows the nesting of visible rounded containers, not component importance.
Layout regions, ordinary wrappers, groups, and separators do not count as radius levels.

### Container hierarchy

- The first rounded container starts at `rounded-xl`, whether inside or outside a layout region.
- Nested rounded containers step down through `rounded-lg` → `rounded-md` → `rounded-sm`;
  `rounded-sm` is the minimum.
- Count the nearest actual rounded container, not intermediate DOM wrappers.
  Peer containers at the same level use the same radius.
- Cards, tool blocks, and ordinary composite input shells follow this hierarchy;
  size or importance alone does not justify `rounded-2xl`.

### Basic controls

Buttons, menu trigger buttons, ordinary Input, Textarea, and Select triggers default to
`rounded-lg`. Adjust according to the nearest rounded parent container:

| Nearest rounded parent          | Control radius |
| ------------------------------- | -------------- |
| None, or `rounded-xl` and above | `rounded-lg`   |
| `rounded-lg`                    | `rounded-md`   |
| `rounded-md` / `rounded-sm`     | `rounded-sm`   |

### Dialogs

Dialog shells, including alert and confirmation dialogs, use `rounded-2xl`. The dialog shell
does not count toward its content hierarchy; the first rounded content container restarts
at `rounded-xl`.

### Menus and selection overlays

- Dropdown menus, context menus, Select expanded panels use `rounded-lg` shells.
- Menu items and option hover/selected backgrounds use `rounded-md`.
- Rounded containers or controls nested inside an option use `rounded-sm`.

### Shape exceptions

- `rounded-full` is reserved exclusively for deliberate pill shapes or circles.
  Buttons, tags, counters, and icon buttons do not qualify merely by component type.
- Do not introduce arbitrary radius values or use the ambiguous bare `rounded` utility.

## Sizing

### Common size baselines

- **Icon sizes**: `size-3`, `size-3.5`, `size-4`, `size-5`, `size-6`
- **Control heights**: `h-6`, `h-7`, `h-8`, `h-9`
- **Square icon buttons**: `size-6`, `size-7`, `size-8`, `size-9`

### Sizing rules

- `size-4` is the default UI icon baseline.
- Reuse existing button sizes instead of creating new height systems.
- Prefer fluid widths for content containers.
- Fixed widths are acceptable for menus, popovers, dialogs, and stable side panels.
- Avoid arbitrary `w-[...]` and `h-[...]` for ordinary business UI.
- Regular inputs prefer `h-9`; compact filters and inline inputs may use `h-7` or `h-8`.
- Page roots use `h-full` or `min-h-screen`. Nested scroll containers need `min-h-0`
  and `min-w-0`; `overflow-auto` alone does not establish a shrinkable flex region.
- Prefer `max-h-*` to a fixed height for scrollable content.

## Elevation and Depth

Vela should use restrained depth. Layer primarily through background contrast, borders,
and radius before relying on heavy shadows.

- **Base**: no shadow, structure comes from background contrast
- **Surface**: very subtle border-led separation
- **Overlay**: `shadow-md` for menus, popovers, dialogs
- **Attention**: `shadow-lg` only for toast or rare emphasized panels

Do not rely on large soft shadows for ordinary layout. Background layering is usually
more important than shadow strength.

## Motion

- Keep transitions fast and low-drama.
- Favor subtle fade and directional slide for overlays.
- Motion should clarify state change, not decorate the screen.
- Avoid long, springy, or playful animations in the main workspace.

## Workspace layout

The workspace uses independent frames: conversation, bottom terminal, and side pane.
The conversation frame contains the workspace header and the conversation; the optional
terminal has its own frame below it; the side pane owns its tab bar.

Frames use their own background and border, with resizable gaps. Resize handles keep a
transparent hit area and show a thin line on hover, focus, or drag. Layout frames do not
count toward content radius levels.

## Accessibility and Internationalization

- All interactive elements must be keyboard reachable.
- Focus states must be visible in both themes.
- Do not rely on color alone to convey state; pair with text or icon.
- Respect i18n expansion; avoid layouts that only work for short English labels.

## Implementation Guidance

- Reuse existing semantic Tailwind utilities before adding new tokens.
- Reuse component primitives in `packages/ui/src/components/ui/` before inventing
  one-off variants.
- Match current density and component proportions already established in the repo.
- When in doubt, prefer quieter UI and stronger information hierarchy.
- **`cn()` must register every `text-ui-*` token in tailwind-merge's `font-size` class group**,
  otherwise `text-ui-base` and `text-foreground` will be treated as the same group and
  one will silently overwrite the other.

## Do

- use semantic color tokens consistently
- preserve the distinction between page background, card, and overlay surfaces
- keep controls compact and operational
- use text hierarchy to express density
- use monospace for technical values and command-like content
- support both themes
- account for localization and long labels

## Don't

- use raw one-off colors in ordinary UI work
- fill large surfaces with brand color
- add arbitrary radii, shadows, widths, or heights without a stable system reason
- make menus and dialogs airy when they should be dense
- use semantic error or success colors for non-semantic decoration
- create components that only look correct in one theme
- trade clarity for visual novelty in tool-heavy screens
- use gradients, glassmorphism, or decorative animation
