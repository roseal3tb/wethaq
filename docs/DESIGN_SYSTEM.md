# Wethaq UI design system

**Current visual identity (team decision, 12 Dec 2026; implementation after F2F parity):**

| Anchor | HEX | UI use |
|---|---|---|
| Charcoal olive | `#34382F` | Headings, main buttons and dark brand areas |
| Military olive | `#637545` | Brand accents and primary interactive accents |
| Sage | `#929E7D` | Secondary accents and dark-mode controls |
| Sand | `#D6C5A5` | Waiting/status tint, subtle trim and chart accents |
| Cream | `#EBEBD8` | Pale surfaces and contrast backing for the original logo |

**Canvas:** light `#F8F8F1`, dark `#24271F`; white light surfaces, derived olive-charcoal dark surfaces. Quiet borders and tonal variants preserve readable contrast. **Status:** olive success, sand/charcoal waiting, muted amber warning, brick-red failure; statuses always have text labels. Charts retain separate legends, stroke patterns and tabular alternatives. The previous navy/olive identity remains historical in GP1/GP2 frozen design and evidence documents; this change supersedes only its visual palette, not the functional baseline.

- Sidebar 265 px (79–80 px collapsed), light sage `#C9D0BC` in both themes; white, sticky top header; rounded 20 px cards.
- Most buttons 43px high with 13px radius; dialog radius 24px, inputs 12px radius.
- 8px-based spacing with 4px refinements. Responsive grids stack on narrower displays.
- Soft diffused borders and shadows. All interactive controls have hover/press/focus states.
- Type: Times New Roman headings, Plus Jakarta Sans text and JetBrains Mono codes. The last two are loaded from Google Fonts when a page opens (`src/theme/polish.css`); without internet, system fonts are used.
- Motion: mostly 150–250 ms. Reduced-motion media query turns off animations.
- The existing transparent PNG logos and icons already use the approved charcoal and military olive. Preserve the artwork; give it a subtle cream backing on dark surfaces.

Global brand anchors live in `src/styles.css`; light/dark surface variants, chart tokens and component-specific styles live under `src/theme/` and `src/gp2/gp2.css`.
