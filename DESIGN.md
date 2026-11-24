---
name: Access Atlas
description: A practical accessibility workspace with a warm university-inspired identity.
colors:
  ground: "#f8f5ef"
  surface: "#fffdfa"
  shell: "#261b1e"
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
    fontFamily: '"Barlow Condensed", "DM Sans", system-ui, sans-serif'
    fontSize: "3.5rem"
    fontWeight: 800
    lineHeight: 0.97
    letterSpacing: "-0.012em"
  body:
    fontFamily: '"DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1rem"
    lineHeight: 1.5
  title:
    fontFamily: '"DM Sans", system-ui, sans-serif'
    fontSize: "1.25rem"
    fontWeight: 680
    lineHeight: 1.3
    letterSpacing: "-0.024em"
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
  desktop-gutter: "32px"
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

# Design System: Access Atlas

## Overview

**Creative North Star: "The Campus Workbench"**

Warm cream, crimson actions, a dark burgundy shell and condensed page headings give the tool a clear identity. The workspace stays quiet and direct: people choose pages, follow checks, understand findings and share results. This replaces the earlier muted blue direction.

The user requested light inspiration from [SEMO.edu](https://semo.edu/). This is an independent application identity, not a reproduction of the university website or a claim of affiliation.

**Key Characteristics:**

- Warm surfaces with clear rules and compact data rows.
- Strong page titles; familiar labels and native controls.
- Visible scan context and progressively revealed technical detail.
- Task copy without promotional slogans or filler.

## Colors

Crimson is the action and selection color. Use its deeper hover tone for interaction; use the pale accent surface for selected rows. The burgundy shell anchors navigation while cream separates the working area from near-white panels.

Ink and muted text form the reading hierarchy. Fine rules separate records; the stronger control line identifies editable fields. Green, amber and red communicate completion, incomplete coverage and failure respectively. Always include a readable status label; color alone carries no essential meaning. Normative values are in the frontmatter and map directly to `src/styles.css` custom properties.

## Typography

Self-hosted **Barlow Condensed 800** provides page headings and the recent-scans title. Self-hosted **DM Sans 400–700** provides body text, labels, navigation and tables. Both use `font-display: swap` and retain sans-serif fallbacks.

Page headings use the display role; setup enlarges its title to 4rem. At 700px and below, standard page headings become 2.75rem and setup headings 3.25rem. Working section headings use DM Sans. Tables and buttons generally use .875rem; metadata uses .8125rem. Numbers in tables, progress and history use tabular figures. Code alone uses monospace.

Font licenses are bundled in [OFL-Barlow-Condensed.txt](public/fonts/OFL-Barlow-Condensed.txt) and [OFL-DM-Sans.txt](public/fonts/OFL-DM-Sans.txt), both SIL Open Font License 1.1. Retain these files when distributing the self-hosted fonts.

## Layout

The shared header and main area align within a 75rem maximum width. Desktop gutters are 32px, reduce to 24px at 870px, and become 16px at 700px. Main content begins below a compact horizontal header; page title and selected-scan picker identify the current task and data.

New scan uses a broad setup area and a narrower recent-scans list when records exist. At 700px these stack. Working tabs use full-width sections, filters and compact rows. Long URLs wrap; tables keep horizontal overflow inside their own scroll regions. Mobile check tables consolidate device and count information into page metadata. Folder navigation preserves selection, names and status in three columns.

At 700px navigation moves behind a labeled Menu control. Opening it reveals all five destinations beneath the brand. Mobile fields and standard buttons have a 44px minimum height. Panels and table headings reduce their padding; history becomes a two-column row and detail layouts stack.

## Elevation & Depth

Panels are flat, separated by borders and surface color. Resting controls have no decorative shadows. Native detail dialogs use a single soft shadow (`0 18px 48px #261b1e33`) and a burgundy translucent backdrop. Use dialogs for focused page details or visual finding previews; keep ordinary browsing inline.

## Shapes

Panels use the shared radius token. Controls have moderately rounded corners; small badges use tighter corners. The circular brand mark and recent-scan arrows are limited signatures. Tables and lists use horizontal rules rather than a separate card for each record.

## Components

**Navigation and focus.** The five destinations are New scan, Scan progress, Findings, Scan history and Reports. Active navigation has a warm light surface and `aria-current`. A skip link leads to main content. Tab changes focus the page heading; native dialogs support Escape and return focus. Shared focus is a 2px crimson outline offset 3px, with light outlines on the dark header and crimson setup area. Selected records include text or control state. Text selection, checkbox accent and scrollbar colors follow the palette.

**Buttons and fields.** Primary buttons are crimson with white text; secondary controls use the surface and stronger border; ghost controls reduce visual weight. Hover darkens primary actions and tints secondary actions. Disabled controls reduce opacity to .62. Native inputs and selects retain visible labels. Icons come from Lucide and accompany clear action labels or accessible names. Color transitions last 140ms only when reduced motion is not requested; loading spinners stop rotating under reduced motion.

**New scan.** Lead with sitemap URL or file input. Preview the page inventory before creating a scan, with draft and start actions. Put exclusions, warnings, URL lists and help behind relevant disclosure. Show recent scans as compact actionable rows.

**Scan progress.** Show scan status, native progress bar, completion counts and incomplete coverage. Keep pause, resume and recheck controls with their scan. Speed settings and technical measurements are secondary disclosures. Table and Folders share search, status filtering, selections and page-detail actions. Folder names are the sole row navigation controls; breadcrumbs expose the current location. Pagination appears only when more than one page exists. Refresh errors preserve loaded rows and offer Retry.

**Findings.** Start with issue types, then affected pages, device occurrences and plain-language explanations. Keep Issues, Needs review and Best practice distinguishable. Show visual previews on request. Rule details, selectors, markup and additional filters belong in disclosure controls. Returning to issue types preserves orientation.

**Scan history.** Scan rows show name, source, date, status and pages with findings. Selection is explicit. Selected-scan actions open findings or recheck all pages. Comparison is inline; it names the comparison scan and separates finding changes from changed coverage. Compatibility advice appears when applicable. “No longer detected” does not assert that an issue is fixed.

**Reports.** Lead with the HTML report, followed by data exports and saved page audits. Label formats and new-tab behavior. Keep technical audit files secondary. Reports retain coverage and automated-check limitations.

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
