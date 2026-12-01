import type { FindingDraft } from './types.js';

export interface FindingExplanation {
  title: string;
  impact: string;
  check: string;
}

const contrastReview: FindingExplanation = {
  title: 'Text contrast needs verification',
  impact: 'The automated contrast check was inconclusive for this text.',
  check: 'Compare the text color with its visible background. WCAG AA requires at least 4.5:1 for regular text and 3:1 for large text.',
};

export function isContrastReview(finding: Pick<FindingDraft, 'ruleId' | 'kind'>): boolean {
  return finding.ruleId === 'color-contrast' && finding.kind === 'review';
}

export function contrastReviewReason(finding: FindingDraft): string {
  // axe uses the same repair prompt for measured failures and inconclusive results.
  return finding.failureSummary?.replace(/^Fix (?:any|all) of the following:\s*/i, '').trim() ?? '';
}

const explanations: Record<string, FindingExplanation> = {
  'aria-allowed-attr': {
    title: 'An accessibility setting does not fit this control',
    impact: 'People using screen readers may hear an incorrect or incomplete description of the control.',
    check: 'Check the highlighted control and remove or replace accessibility settings that its role does not support.',
  },
  'aria-allowed-role': {
    title: 'An element may have the wrong accessibility role',
    impact: 'People using screen readers may hear a control described as something it is not.',
    check: 'Compare the highlighted element’s role with what it actually does and choose a supported role.',
  },
  'aria-hidden-focus': {
    title: 'A hidden area may still receive keyboard focus',
    impact: 'People using a keyboard and screen reader may reach a control that the screen reader cannot describe.',
    check: 'Use Tab to check whether the highlighted hidden area contains a reachable control and keep its visibility and keyboard access consistent.',
  },
  'aria-prohibited-attr': {
    title: 'An element has an accessibility setting it cannot use',
    impact: 'People using screen readers may receive confusing information or miss information that was intended for them.',
    check: 'Check the highlighted element and remove the prohibited accessibility setting or use an element that supports it.',
  },
  'aria-required-attr': {
    title: 'A control is missing an accessibility setting',
    impact: 'People using screen readers may not hear the control’s current state or value.',
    check: 'Add the required accessibility setting shown in the finding and confirm that it matches the control’s current state.',
  },
  'aria-required-parent': {
    title: 'An item is outside its required group',
    impact: 'People using screen readers may not understand how an item belongs to a menu, list, or other control.',
    check: 'Place the highlighted item inside the parent group required by its role.',
  },
  'aria-valid-attr': {
    title: 'An accessibility setting has an unrecognized name',
    impact: 'People using screen readers may miss information because the browser cannot recognize the setting.',
    check: 'Correct the spelling of the highlighted accessibility setting using the supported attribute name.',
  },
  'aria-valid-attr-value': {
    title: 'An accessibility setting may have an invalid value',
    impact: 'People using screen readers may hear the wrong state or miss a connection to other page content.',
    check: 'Check the highlighted setting’s value and any element it refers to against the intended behavior.',
  },
  'button-name': {
    title: 'A button has no accessible name',
    impact: 'People using screen readers may hear only “button” and cannot tell what it does.',
    check: 'Give the highlighted button a clear text label that describes its action.',
  },
  'color-contrast': {
    title: 'Text contrast is below the required minimum',
    impact: 'People with low vision or reduced color sensitivity may have difficulty reading the text.',
    check: 'Measure the highlighted text against its actual background and adjust the colors if they do not meet the required contrast.',
  },
  'document-title': {
    title: 'The page is missing a useful browser title',
    impact: 'People using screen readers may struggle to identify this page or distinguish it from other open tabs.',
    check: 'Set the browser tab title to a short description of this page’s subject or purpose.',
  },
  'duplicate-id-aria': {
    title: 'A screen reader may announce the wrong heading or label',
    impact: 'People using screen readers may hear the wrong heading, label, or description when a reference points to more than one element.',
    check: 'Listen to each affected item with a screen reader and check that it announces its own heading or label.',
  },
  'empty-heading': {
    title: 'A heading has no readable text',
    impact: 'People using screen readers to move between headings may encounter an empty stop with no indication of the section’s purpose.',
    check: 'Add a meaningful section heading or remove the empty heading element.',
  },
  'empty-table-header': {
    title: 'A table heading cell is empty',
    impact: 'People using screen readers may not hear what a table column or row represents.',
    check: 'Give the highlighted table heading cell a meaningful label or make it a regular cell if it is not a heading.',
  },
  'frame-tested': {
    title: 'An embedded area needs a separate accessibility check',
    impact: 'People with disabilities may encounter barriers inside embedded content that this scan could not fully check.',
    check: 'Open the embedded content and check its keyboard access, labels, and reading order directly.',
  },
  'frame-title': {
    title: 'An embedded area has no accessible title',
    impact: 'People using screen readers may not know what an embedded video, form, or other area contains.',
    check: 'Give the highlighted embedded area a title that describes its content.',
  },
  'frame-title-unique': {
    title: 'Embedded areas may have indistinguishable titles',
    impact: 'People using screen readers may struggle to choose between embedded areas with the same title.',
    check: 'Compare the embedded areas and give different content distinct, descriptive titles.',
  },
  'heading-order': {
    title: 'Heading levels skip a step',
    impact: 'People using screen readers may have difficulty understanding how the page’s sections fit together.',
    check: 'Review the highlighted heading and choose a level that follows the surrounding section structure.',
  },
  'image-alt': {
    title: 'An image is missing a text alternative',
    impact: 'People who cannot see the image may miss its information or purpose.',
    check: 'Add text describing the image’s purpose or mark it as decorative if it adds no information.',
  },
  label: {
    title: 'A form field has no accessible label',
    impact: 'People using screen readers may not know what information to enter in the field.',
    check: 'Connect a clear label to the highlighted form field.',
  },
  'label-content-name-mismatch': {
    title: 'A control’s spoken name does not include its visible label',
    impact: 'People using voice commands may be unable to activate the control by saying the words they see.',
    check: 'Update the control’s accessible name so that it includes the visible label’s words in the same order.',
  },
  'label-title-only': {
    title: 'A form field relies on a tooltip for its label',
    impact: 'People using touch, magnification, or a keyboard may have trouble finding or remembering what the field asks for.',
    check: 'Add a visible label connected to the highlighted form field.',
  },
  'landmark-banner-is-top-level': {
    title: 'The page header is nested inside another page region',
    impact: 'People using screen readers may have difficulty finding the page header through region navigation.',
    check: 'Move the page header outside other page regions or remove its banner role if it is only a section header.',
  },
  'landmark-contentinfo-is-top-level': {
    title: 'The page footer is nested inside another page region',
    impact: 'People using screen readers may have difficulty finding the page footer through region navigation.',
    check: 'Move the page footer outside other page regions or remove its contentinfo role if it is only a section footer.',
  },
  'landmark-main-is-top-level': {
    title: 'The main content region is nested inside another region',
    impact: 'People using screen readers may have difficulty locating the page’s main content.',
    check: 'Move the main content region outside the surrounding page region.',
  },
  'landmark-no-duplicate-banner': {
    title: 'The page has more than one page header region',
    impact: 'People using screen readers may not know which header represents the whole page.',
    check: 'Keep one page header region and remove the banner role from headers belonging only to sections.',
  },
  'landmark-no-duplicate-contentinfo': {
    title: 'The page has more than one page footer region',
    impact: 'People using screen readers may not know which footer contains information about the whole page.',
    check: 'Keep one page footer region and remove the contentinfo role from footers belonging only to sections.',
  },
  'landmark-no-duplicate-main': {
    title: 'The page has more than one main content region',
    impact: 'People using screen readers may have difficulty identifying where the page’s primary content starts.',
    check: 'Keep one visible main content region for the page.',
  },
  'landmark-unique': {
    title: 'Page regions are difficult to tell apart',
    impact: 'People using screen readers may not know which navigation menu or other repeated region to choose.',
    check: 'Give regions with the same role distinct names that describe their purposes.',
  },
  'link-in-text-block': {
    title: 'A link may blend into the surrounding text',
    impact: 'People with reduced color sensitivity may not recognize a link if color is its only distinguishing feature.',
    check: 'Check the link in its normal state and add an underline or another clear visual cue if needed.',
  },
  'link-name': {
    title: 'A link has no accessible name',
    impact: 'People using screen readers may not know where the link goes or what it does.',
    check: 'Give the highlighted link text that describes its destination or action.',
  },
  'presentation-role-conflict': {
    title: 'An element has conflicting accessibility instructions',
    impact: 'People using screen readers may encounter unexpected content because the element is marked as both decorative and meaningful.',
    check: 'Decide whether the highlighted element is meaningful and make its role, accessibility settings, and keyboard behavior agree.',
  },
  region: {
    title: 'Some content is outside the page’s named regions',
    impact: 'People using screen readers to navigate by region may have difficulty finding this content.',
    check: 'Place the highlighted content inside the appropriate main, navigation, header, footer, or other named region.',
  },
  'scrollable-region-focusable': {
    title: 'A scrolling area cannot be reached with the keyboard',
    impact: 'People using a keyboard may be unable to scroll to content inside the area.',
    check: 'Make the scrolling area keyboard reachable and confirm that arrow keys can reveal its hidden content.',
  },
  'select-name': {
    title: 'A dropdown has no accessible label',
    impact: 'People using screen readers may not know what choice the dropdown asks them to make.',
    check: 'Connect a clear label to the highlighted dropdown.',
  },
  'target-size': {
    title: 'A clickable target may be too small or too close to others',
    impact: 'People with limited hand control or using touch may activate the wrong control.',
    check: 'Check the target’s size and spacing against the rule’s requirements and enlarge or separate it if needed.',
  },
  'th-has-data-cells': {
    title: 'A table heading may have no associated data cells',
    impact: 'People using screen readers may hear a table heading without understanding which data it describes.',
    check: 'Check which data cells belong to the highlighted heading and correct their table heading associations.',
  },
  'video-caption': {
    title: 'A video needs a caption check',
    impact: 'People who are deaf or hard of hearing may miss speech and meaningful sounds if accurate captions are unavailable.',
    check: 'Play the video and confirm that synchronized captions accurately include speech and meaningful sounds.',
  },
};

export function findingExplanation(ruleId: string, kind: FindingDraft['kind']): FindingExplanation | undefined {
  if (isContrastReview({ ruleId, kind })) return contrastReview;
  return Object.hasOwn(explanations, ruleId) ? explanations[ruleId] : undefined;
}

export function matchingFindingExplanationRuleIds(query: string, kind: FindingDraft['kind']): string[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [];
  return Object.keys(explanations).filter(ruleId => {
    const { title, impact, check } = findingExplanation(ruleId, kind)!;
    return [ruleId, title, impact, check].some(value => value.toLocaleLowerCase().includes(normalized));
  });
}
