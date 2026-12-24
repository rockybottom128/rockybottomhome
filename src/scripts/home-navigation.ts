export {};
// Banner wrapping and text zoom change the sticky header height.
// Keep native anchor navigation and keyboard focus clear of the header.
// Only the header stays pinned: the preview banner scrolls away with the page,
// so the sticky block is offset upward by the banner's height.
const stickyHeader = document.getElementById('site-top');
const banner = document.getElementById('demo-banner');
if (stickyHeader) {
  const updateOffset = () => {
    const bannerHeight = banner?.getBoundingClientRect().height ?? 0;
    const root = document.documentElement.style;
    root.setProperty('--site-banner-height', `${bannerHeight}px`);
    root.setProperty('--site-top-height', `${stickyHeader.getBoundingClientRect().height - bannerHeight}px`);
  };
  updateOffset();
  new ResizeObserver(updateOffset).observe(stickyHeader);
}
