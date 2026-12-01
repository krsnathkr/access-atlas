---
name: Access Atlas
description: A sitemap accessibility workspace with burgundy navigation, warm cream surfaces, and crimson actions.
colors:
  ground: "#f8f5ef"
  ground-deep: "#f1eae3"
  surface: "#fffdfa"
  shell: "#261b1e"
  shell-raised: "#463036"
  shell-line: "#59424a"
  shell-text: "#fff7f2"
  shell-muted: "#e7d3d4"
  ink: "#241c1e"
  muted: "#615653"
  line: "#e5dbd1"
  control-line: "#958580"
  accent: "#b3193b"
  accent-hover: "#8c1030"
  accent-soft: "#f8e8ec"
  danger: "#91291d"
  danger-soft: "#fff0ec"
  warning: "#694400"
  warning-soft: "#fdf3df"
  green: "#235a41"
  green-soft: "#e9f4ed"
typography:
  display:
    fontFamily: '"DM Sans", system-ui, sans-serif'
    fontSize: "3.25rem"
    fontWeight: 700
    lineHeight: 1.03
    letterSpacing: "-0.04em"
  body:
    fontFamily: '"DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1rem"
    lineHeight: 1.5
  title:
    fontFamily: '"DM Sans", system-ui, sans-serif'
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.026em"
  label:
    fontFamily: '"DM Sans", system-ui, sans-serif'
    fontSize: "0.875rem"
    fontWeight: 640
rounded:
  panel: "15px"
  button: "9px"
  navigation: "8px"
  badge: "4px"
spacing:
  control-gap: "8px"
  panel-inline: "24px"
  desktop-gutter: "clamp(24px, 3vw, 52px)"
  mobile-gutter: "16px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
    rounded: "{rounded.button}"
    padding: "8px 15px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
    textColor: "#ffffff"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
---

# Access Atlas design system

## Overview

The burgundy sidebar keeps navigation and scanner status in view. A sitemap diagram introduces the desktop and mobile checks on New scan. Cream panels hold forms and results, with crimson reserved for primary actions and selections.

**Key characteristics**

- Warm surfaces with clear rules and compact data rows.
- Strong page titles, familiar labels and native controls.
- Visible scan context and progressively revealed technical detail.
- Task copy without promotional slogans or filler.

## Colors

Crimson is the action and selection color. Use its deeper tone for hover and the pale accent surface for selected rows. The burgundy shell anchors navigation while cream separates the working area from near-white panels.

Ink and muted text form the reading hierarchy. Fine rules separate records, and the stronger control line identifies editable fields. Green, amber and red communicate completion, incomplete coverage and failure. Pair each status color with a readable label. Palette values in the frontmatter map to custom properties in `src/styles.css`.

## Typography

Self-hosted **DM Sans 400–700** provides headings, body text, labels, navigation and tables. It uses `font-display: swap` and retains sans-serif fallbacks.

Page headings use 3.25rem, with a 4.25rem title in the New scan masthead. At workspace widths of 42rem or less, they step down to 2.5rem and 2.75rem. Tables and buttons generally use .875rem, and secondary metadata uses .8125rem. Numbers in tables, progress and history use tabular figures. Code uses monospace.

The DM Sans files include the SIL Open Font License 1.1. [DM Sans license](public/fonts/OFL-DM-Sans.txt)

## Layout

A 14.5rem sidebar anchors the desktop layout. The main workspace fits within 83rem, with gutters from 24px to 52px. The page title and scan picker identify the current task and scan.

New scan places the sitemap form and recent scans below the masthead. At workspace widths of 50rem or less, the two panels stack. Scan history places saved scans beside the selected record when the workspace is wide enough, with the selected item kept in view. Long URLs wrap, and wider tables scroll inside their containers. Narrow check tables include device information and counts below each page.

At window widths of 56rem or less, a compact header places the five destinations behind a labeled Menu control. At 43rem or less, the workspace gutter and panel padding reduce to 16px. Mobile fields and primary controls have at least 44px of height.

## Elevation & Depth

Panels are flat, separated by borders and surface color. Resting controls have no decorative shadows. Native detail dialogs use a single soft shadow (`0 18px 48px #261b1e33`) and a burgundy translucent backdrop. Use dialogs for focused page details or visual finding previews; keep ordinary browsing inline.

## Shapes

Panels use the shared radius token. Controls have moderately rounded corners, and small badges use tighter corners. The custom A mark sits in a crimson tile and doubles as the tab favicon. Tables and lists use horizontal rules to separate records.

## Components

**Navigation and focus.** The five destinations are New scan, Scan progress, Findings, Scan history and Reports. Active navigation uses a crimson-tinted surface, a dot and `aria-current`. A skip link leads to main content. View changes focus the page heading. Native dialogs support Escape and return focus. Shared focus uses a 2px crimson outline offset 3px, with a light outline on burgundy surfaces. Selected records include text or control state. Text selection, checkbox accent and scrollbar colors follow the palette.

**Buttons and fields.** Primary buttons are crimson with white text; secondary controls use the surface and stronger border; ghost controls reduce visual weight. Hover darkens primary actions and tints secondary actions. Disabled controls reduce opacity to .62. Native inputs and selects retain visible labels. Icons come from Lucide and accompany clear action labels or accessible names. Color transitions last 140ms only when reduced motion is not requested; loading spinners stop rotating under reduced motion.

**New scan.** Lead with sitemap URL or file input. Preview the page inventory before creating a scan, with draft and start actions. Put the URL list and exclusions behind disclosures. Show recent scans as actionable rows with a link to full history.

**Scan progress.** Use the status heading, native meter, coverage counts and actions as one summary. Keep pause, resume and recheck controls with their scan. Disclose speed settings and technical measurements on request. Table and Folders share search, status filtering, selections and page-detail actions. Folder names open the folder, and breadcrumbs show its location. Pagination appears when more than one page exists.

**Findings.** Start with issue types, then affected pages, device occurrences and plain-language explanations. Keep Issues, Needs review and Best practice distinguishable. Show visual previews on request. Rule details, selectors, markup and additional filters belong in disclosure controls. Returning to issue types preserves orientation.

**Scan history.** Scan rows show name, source, date, status and pages with findings. Selection is explicit. Selected-scan actions open findings or recheck all pages. Comparison is inline; it names the comparison scan and separates finding changes from changed coverage. Compatibility advice appears when applicable. “No longer detected” does not assert that an issue is fixed.

**Reports.** Highlight the HTML report in a burgundy panel with a cream action. Put CSV and JSON exports below it and saved page audits in their own list. Label formats and new-tab behavior. Keep technical audit files secondary.

**Feedback.** Provide nearby loading, empty and error states. Errors explain recovery, and stored data remains visible during recoverable refresh failures. Plain status words accompany semantic badges.

## Do's and Don'ts

### Do:

- Do use crimson for actions and selection, cream for the workspace, and burgundy for the shell.
- Do preserve scan context, clear page titles and familiar controls across all five tabs.
- Do reveal technical evidence when requested and keep limitations accurate.
- Do preserve visible keyboard focus, readable status labels and responsive URL wrapping.

### Don't:

- Don't add promotional slogans, eyebrow labels or decorative dashboard metrics.
- Don't turn every record into a card or duplicate its row action.
- Don't treat failed or incomplete checks as fixed accessibility issues.
- Don't hide essential actions behind icons without accessible names.
