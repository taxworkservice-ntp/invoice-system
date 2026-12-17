/** Focus an alert/error anchor by DOM id (scrolls it into view for feedback). */
export function focusFormAlert(id: string): void {
  if (typeof window === "undefined") return;
  window.setTimeout(() => {
    const element = document.getElementById(id);
    if (!element) return;
    element.setAttribute("tabindex", "-1");
    element.scrollIntoView({ behavior: "smooth", block: "center" });
    element.focus({ preventScroll: true });
  }, 40);
}
