export function bindSearchScroll(shell: HTMLElement): () => void {
  let startX = 0;
  let startY = 0;
  const start = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    startX = touch.clientX;
    startY = touch.clientY;
  };
  const keepSearchInPlace = (event: TouchEvent) => {
    if (!event.cancelable || !(event.target instanceof Element)) return;
    const touch = event.touches[0];
    if (event.touches.length === 1 && touch) {
      const list = event.target.closest(".session-results-list, .filter-tray");
      if (list && list.scrollHeight > list.clientHeight) return;
      const horizontal = Math.abs(touch.clientX - startX) > Math.abs(touch.clientY - startY);
      const ribbon = horizontal && event.target.closest(".filter-tab-ribbon");
      if (ribbon && ribbon.scrollWidth > ribbon.clientWidth) return;
    }
    // iOS ではキーボードの表示中に、スクロールできない要素からも画面全体を動かせる。
    event.preventDefault();
  };
  shell.addEventListener("touchstart", start, { passive: true });
  shell.addEventListener("touchmove", keepSearchInPlace, { passive: false });
  return () => {
    shell.removeEventListener("touchstart", start);
    shell.removeEventListener("touchmove", keepSearchInPlace);
  };
}
