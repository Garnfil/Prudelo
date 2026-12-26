---
name: Prudelo
description: A dark personal finance workspace with a blue weekly balance and tabular peso amounts.
colors:
  primary: "#4b8dff"
  cobalt: "#2863cf"
  midnight: "#070b14"
  panel: "#101a2a"
  field: "#0b1321"
  secondary: "#111c2d"
  border: "#26344a"
  text: "#edf3ff"
  muted: "#a4b2c9"
  error: "#ff8d99"
typography:
  balance:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "clamp(32px, 4vw, 48px)"
    fontWeight: 650
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "clamp(28px, 3vw, 40px)"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-1.3px"
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  action:
    fontFamily: "Manrope, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
rounded:
  control: "8px"
  panel: "12px"
  dialog: "15px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "6": "24px"
  "8": "32px"
  "12": "48px"
components:
  button-primary:
    backgroundColor: "{colors.cobalt}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    typography: "{typography.action}"
    padding: "10px 14px"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "#dce8fa"
    rounded: "{rounded.control}"
    typography: "{typography.action}"
    padding: "10px 14px"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "10px"
  navigation:
    typography: "{typography.action}"
    rounded: "9px"
    padding: "10px 12px"
  navigation-active:
    backgroundColor: "#152644"
    textColor: "#eaf2ff"
  count:
    backgroundColor: "#152641"
    textColor: "#dce8ff"
    rounded: "6px"
    padding: "1px 7px"
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.panel}"
    padding: "{spacing.6}"
  weekly-balance:
    textColor: "#f3f7ff"
    rounded: "15px"
    padding: "27px 30px 21px"
---

# Design System: Prudelo

## Overview

**Creative North Star: "Midnight Ledger"**

Prudelo puts the largest peso figure on a broad blue band. Five thin curves fade in behind it, leaving the left edge clear for the amount.

The darker workspace keeps navigation and supporting figures in view. Right-aligned amounts and narrow bars make amounts easy to compare down a list.

**Key Characteristics:**

- Midnight panels with fine blue-gray borders
- Tabular peso amounts and date ranges
- Outline icons paired with short labels

## Colors

Use primary blue for links and cobalt for the filled action. White text marks the strongest values, muted blue-gray gives context, and pink flags errors.

**The Budget Status Rule.** When the remaining amount falls below zero, switch the blue gradient to plum and show “Over budget” above the amount.

## Typography

Manrope carries headings, labels and figures. Use the balance style for the principal amount, the headline for page titles and the action style for navigation and buttons. Finance section headings use 17px at weight 650. Set monetary values and week ranges in tabular numerals.

## Layout

The 232px sidebar narrows to 190px at 1150px. The budget spans both workspace columns and centers within 1180px. Other pages move their context column below the main content at 950px.

At 700px, use bottom navigation and 17px side gutters. At 600px, give paired actions a full row, stack form columns and place income below spending.

## Elevation & Depth

A radial navy wash separates the workspace from its frame. Keep category rows flat. Use a blue shadow under the balance (`0 14px 32px #0c4da333`) and a deeper shadow under the entry dialog (`0 24px 70px #0009`).

## Shapes

Use compact rounded controls, larger panel corners and a single fine border. Clip progress fills to their rounded tracks. Keep Lucide strokes clear against the darker navigation surface.

## Components

- **Navigation** pairs an 18px icon with text. Hover lightens the row. A blue fill and border identify the current page. Review counts sit at the trailing edge.
- **Entry actions** pair a secondary income button with a filled expense button. Both use a 16px plus and dim to half opacity when disabled.
- **Forms** place 12px labels above dark fields. Increase field text from 14px to 16px on small screens. Keep the dialog scrollable within 90dvh.
- **Balance** shows spending against the limit on a 6px track. Category rows use a 4px track and retain the amount above it.

## Do's and Don'ts

### Do:

- **Do** keep standard finance buttons and fields at least 44px tall.
- **Do** preserve the default 3px blue focus outline with a 4px offset.

### Don't:

- **Don't** let the spending fill extend past 100% of the track.
- **Don't** animate navigation transitions when reduced motion is requested.
