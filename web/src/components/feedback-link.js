import { ISSUES_URL } from '../../../core/citation.js';
import { h } from './h.js';

export const FEEDBACK_TEXT = 'Report a problem or suggest something';
export const FEEDBACK_HINT = 'Needs a GitHub account. Your message will be public.';
export const FEEDBACK_TITLE = 'Feedback from the app';

/** A new GitHub issue, prefilled with the question, the page's address and the data version. */
export const feedbackUrl = ({ page, dataVersion = null }) => {
  const body = ['What happened, or what is missing?', '', '', `Page: ${page}`, `Data version: ${dataVersion ?? 'none loaded'}`].join('\n');
  return `${ISSUES_URL}/new?title=${encodeURIComponent(FEEDBACK_TITLE)}&body=${encodeURIComponent(body)}`;
};

/** The link and its hint. The address is rebuilt as the link is pressed, so it carries the current hash. */
export const feedbackLink = ({ dataVersion = null } = {}) => {
  const url = () => feedbackUrl({ page: location.href, dataVersion });
  const link = h('a', { class: 'feedback-link', href: url(), rel: 'noopener noreferrer', target: '_blank', text: FEEDBACK_TEXT });
  for (const type of ['pointerdown', 'focus', 'click']) link.addEventListener(type, () => { link.href = url(); });
  return [link, ' ', h('span', { class: 'feedback-hint', text: FEEDBACK_HINT })];
};
