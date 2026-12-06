# Design system

Premium Automotive × Professional SaaS × BMW M. Dark first. Clean, dense but readable desktop; mobile responsive, no horizontal overflow. English interface. Brand MBoard, three diagonal stripes and wordmark, tagline YOUR M. IN FOCUS. Final independent logo/vector not supplied; approved visual reference in overview mockup. Create own wordmark/stripes with user review; check trademark/asset permissions before public product. Do not crop generated logos as final production assets without review.

| Token | Hex |
|---|---|
| background | #0D0F13 |
| surface | #171A21 |
| border | #292E38 |
| accent | #67B9EC |
| primary | #2855A9 |
| red / overdue / error text (`danger`, M5d) | #F4646E |
| strong red fill (`danger-strong`, M5d) | #DE303B |
| primary text (proposed) | #F4F4F5 |
| muted (proposed) | #A1A5AF |
| success (proposed) | #54B98A |
| warning (proposed) | #D5A351 |

Use neutral grays and restrained blue accents; red for overdue/errors; no status by color alone. Typography: system/Inter-like sans, tabular numerals, 14–16px body, 24–32px page title, 12–14px metadata; 8px spacing rhythm, ~12px card radii. Proposed values; verify contrast (WCAG AA), focus and keyboard accessibility. Touch targets ≥44px. Desktop sidebar ~220px; responsive content grid; mobile bottom bar and safe areas. Desktop split panels for record lists/details; mobile opens full detail. Use sticky navigation where useful, no unnecessary animation; honor reduced motion. Charts have text/empty-state alternative; distinct unknown/zero. Skeleton only for pending loading. Dark MVP; light/system later, keep theme tokens. Same original station logos in both themes; use permitted transparent assets, fallback colored CK/N/T/O/A, other generic fuel icon. Use actual vehicle image if permitted via provider; custom cover override; no generated image as factual record. Photo previews optional, only uploaded real media. Avoid excessive repeated hero banners if content density suffers.

## Priority badge tokens (M5d)

Action-item priority is shown as a small pill badge that always carries its text ("High", "Medium", "Low", with a screen-reader prefix "Priority:"), so colour is never the only signal. The same `PriorityBadge` component is used on Maintenance and in the Overview "Open action items" card. Text colours are CSS tokens in `apps/web/app/globals.css` (`--priority-*`, exposed to Tailwind as `priority-*`); the badge uses a 50 % border and a 10 % background tint of the same colour (low: the neutral border and a 4 % white tint).

| Token | Hex | On background `#0D0F13` | On surface `#171A21` | On raised `#1C2028` | On its own tint over surface |
|---|---|---|---|---|---|
| priority-high (red) | #F87171 | 6.93:1 | 6.29:1 | 5.90:1 | 5.47:1 |
| priority-medium (amber, = warning) | #D5A351 | 8.39:1 | 7.62:1 | 7.14:1 | 6.42:1 |
| priority-low (neutral grey, = muted) | #A1A5AF | 7.78:1 | 7.06:1 | 6.62:1 | 5.98:1 |

All meet WCAG AA (4.5:1) for 12 px text; `action-item-presentation.test.ts` recomputes these ratios from `globals.css`. The high-priority red (#F87171) and the overdue/error `danger` red (#F4646E, below) are separate tokens with similar AA-safe tints.

## Overdue and error red (M5d follow-up)

The original red #DE303B reaches only 3.81:1 on the card surface, below WCAG AA for small text. It is now split into two tokens in `globals.css`:

| Token | Hex | Used for | Contrast |
|---|---|---|---|
| `danger` | #F4646E | All red **text and outlines**: overdue status badges, error and alert messages, field errors | 6.30:1 on background, 5.84:1 on the card (`surface/80`), 5.72:1 on surface, 5.36:1 on raised dialogs, 4.70:1 on its own 10 % tint |
| `danger-strong` | #DE303B | **Solid fills** only: the destructive confirm button (white text 4.57:1), the overdue progress bar, the brand stripe and the Overview hero stripe | unchanged appearance |

Rule: `text-danger`/`border-danger` for text and outlines, `bg-danger-strong` for fills; `design-tokens.test.ts` recomputes the ratios from `globals.css` and fails on a `bg-danger` fill or `text-danger-strong` text in `app/` or `components/`.

## Interaction cursor (M5d follow-up)

One base-layer rule in `globals.css` gives enabled buttons and button-like controls the pointer cursor app-wide: `button` and `[role="button"]` unless `disabled` or `aria-disabled="true"`, `input` buttons and `summary` disclosures. Disabled controls keep their own cursor (the default, or `cursor-not-allowed` where a component sets it); utilities still override the base layer. Links keep the browser's pointer.

## Wheels & Tires (M6)

- **Type icons** (Lucide 1.80.0): Summer `Sun`, Winter – friction and Winter – studded `Snowflake` (the visible label tells them apart), All-season `SunSnow`, Track `Flag`, Other no icon (text only). An icon always has an accessible name and tooltip with the type label (`TireTypeIcon`, `role="img"`), and rows show the label next to it (`TireTypeBadge`), so meaning never depends on the icon or colour alone.
- **Setup boxes:** a rounded bordered box per axle headed "Front"/"Rear" (small uppercase accent heading) with a two-column definition list whose labels (Tires, Wheels, Spacers) are always shown; from 768 px the boxes size to their content. From 768 px a decorative top-down car outline (`currentColor` strokes in the muted tone, body filled with the surface token so the wheels tuck under it, 1 : 2.4 proportions, `aria-hidden`) sits in a 6 rem column, the Front box aligned with its front axle and the Rear box with its rear axle; below 768 px the outline is hidden and the boxes stack Front first.
- **No dots on Overview cards:** facts are separate lines; brackets join two values of the same quantity ("27 L (≈ 52 %)", "Next at 65,000 km (1,000 km remaining)") and a source with its age ("BMW (2 h ago)", M6 follow-up). The one exception is the vehicle card's dense metadata line "F87 · 2020 · S55".
- **Tire icon (M6 follow-up):** Lucide has no tire icon, so `components/icons/tire-icon.ts` draws one with Lucide's own `createLucideIcon` factory: a tire (r 10) around a rim (r 6) with a hub (r 2) and five spokes, on Lucide's 24 × 24 grid with a 2 px stroke, round caps and joins, `currentColor` and no fills (`tire-icon.test.ts` compares its attributes with a stock Lucide icon). It is the Wheels & Tires navigation icon (sidebar and the mobile "More" sheet), the page-header icon, the Overview "Current tire setup" card icon and (M9 follow-up) the Wheels and hubs modification category icon, and takes the same accent/active colours as the other icons. The former `Disc3` icon is no longer used.
- **Overview grid (M6 follow-up):** primary cards in one column below 768 px, 2 × 2 from 768 px and four across from 1280 px (Odometer, Fuel, Current tire setup, 12 V battery; each only with data). The secondary grid has two columns from 1024 px: Next service | Open action items, then Recent history spanning both columns with one line per entry.

## Fuel (M7)

- **Chain badges:** circles with initials in near-black ink `#0D0F13` on a chain colour (Circle K "CK" `#EB6263`, Neste "N" `#338CED`, Olerex "O" `#E76624`, Alexela "A" `#9887EF`, Terminal "T" `#00A888`; 5.5:1 or more). Other is a neutral outlined badge with the Lucide `Fuel` icon. The chain name is the accessible name and tooltip; where the adjacent text already names the station (the dialog's station chips) the badge is decorative. No chain logos.
- **Charts (Recharts):** recessive chrome (1 px solid grid in `--border`, axis text 11 px in `--muted`, no vertical grid). Monthly spending is a single series in the accent `#67B9EC`, bars at most 24 px with 4 px rounded tops, no legend; months without refuels keep their place on the axis with no bar. The price chart has one series per grade with fixed colours (98 `#338CED`, 95 `#E76624`, Diesel `#00A888`, validated for colour-vision deficiency on the card surface), 2 px lines, 5 px markers with a 2 px surface ring and a larger transparent hit area, a line-key legend when there are two grades, whole-cent price ticks and evenly spaced date ticks. Tooltips lead with the value. Each chart has one header line (title with the legend or single grade beside it) so side-by-side charts align, and "Show as table"; the SVG itself is hidden from assistive technology.
- **Fuel page layout:** summary cards 2 × 2 on phones and four across from 1024 px; Top stations full width; the two charts side by side from 1024 px only when both are shown (a single chart spans the card); the empty state is one line without a button; refuel rows put Edit/Delete beside the total from 640 px.

## Expenses (M8)

- **Shared pieces.** The year chips (`components/year-filter.tsx`) and the chart chrome (`components/chart-parts.tsx`: grid, axis ticks, tooltip card, "Show as table") are shared by the Fuel and Expenses pages.
- **Per year chart:** the Fuel chart chrome; a single series in the accent `#67B9EC`, bars at most 40 px with 4 px rounded tops, no legend (the title names it); years without expenses keep their place on the axis with no bar; the tooltip leads with the amount ("≈" when approximate).
- **Category bars:** plain HTML rows, each a link at least 44 px tall: name, then the amount and share as text, then an 8 px track (`white/6 %`) with an accent fill of the category's share of the total (at least 1 % wide when the amount is positive). The bar is decorative (`aria-hidden`); amount and percentage are always text, never colour alone.
- **Layout:** summary cards: Total spent full width with Average per month and Expenses side by side on phones, three across from 1024 px; By category and Biggest expenses side by side from 1024 px; the per-year chart and the cost of ownership card full width (hero total at the page-title scale, an 8 px two-part bar with the purchase price in neutral grey `#7A7F8A` and expenses in the accent with a 2 px gap, colour dots matching the bar beside each label; from 640 px two left-aligned content-width columns (min 10 rem) with a 1 px `--border` divider and 32 px gaps, two rows below); the empty state is one line.

## Modifications (M9)

- **Category icons** (M9 follow-up; decorative glyph in a 40 px box at 20 px, the category label as its accessible name and tooltip; `MODIFICATION_CATEGORY_ICONS` in `components/icons/modification-icons.ts`): Intake and engine Lucide `Engine`, Wheels and hubs the M6 `TireIcon` (reused, not duplicated), Exterior `Car`, Electronics and coding `Cpu`, Other `Wrench`, and four custom icons. The former `Wind`, `ArrowUpDown`, `Disc`, `Filter`, `CircleDot` and `Armchair` are no longer used here.
- **Custom icons:** Lucide lacks these shapes, so each is drawn with Lucide's own `createLucideIcon`, exactly like the tire icon: 24 × 24 viewBox, 2 px stroke, round caps and joins, `currentColor`, no fills (`modification-icons.test.ts` compares their attributes with a stock Lucide icon). The shapes are the owner's choice from previews (6 Dec 2026) and are used as given:
  - `TireIcon` (M6): a tire on a five-spoke rim (see Wheels & Tires).
  - `ExhaustIcon`: two round tailpipes seen straight from behind (r 4.5), each inner pipe (r 2) set slightly off-centre to show depth; the inner and outer strokes touch at the upper right.
  - `SuspensionIcon`: a coil spring with five rounded turns and no end plates.
  - `BrakesIcon`: a drilled disc (r 8) with its centre hat (r 3.2) and a caliper over the upper right. The one documented exception to "no fills": the six drilled holes are filled dots (r 0.8, `fill="currentColor"`, no stroke).
  - `InteriorIcon`: a three-spoke steering wheel (rim r 9, hub r 2.5).
- **Layout:** the Add modification button in the page-actions row; Installed/Removed/All chips (44 px targets, `aria-current` on the active chip) above one card of compact rows (icon, name, category · brand · installed line, a warning-coloured removal line, the derived cost right-aligned with its note below, a chevron); the detail replaces the list (`?mod=<id>`) with a back link, actions (Edit, Mark as removed, Delete only when deletable, otherwise a short note), label/value facts in a two-column grid (6.5 rem labels on phones, 8.5 rem from 640 px; long links wrap anywhere), linked expenses linking to History and "Photos and documents". The empty state is a short card of two lines without a button of its own (the header's Add button is the only one).
