/** Loaded when the section is first opened, never before: the page names it in "late". */
export function reveal(section) {
  section.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
}
