/** Fired on window by scrollToTop, so lists can treat it as the user scrolling. */
export const SCROLL_TO_TOP_EVENT = 'app:scroll-to-top';

/**
 * Jump to the top of the page. Not animated: the virtualized list corrects the
 * scroll position as it measures rows, which stops a smooth scroll partway.
 */
export function scrollToTop() {
  window.dispatchEvent(new Event(SCROLL_TO_TOP_EVENT));
  window.scrollTo({ top: 0, behavior: 'instant' });
}
