// Keep a small, local history for comparing monitor sizes and browser zoom.
(() => {
  const storageKey = "local-notes:display-diagnostics";
  let timer;
  let previous;

  function capture() {
    const editor = document.querySelector("#body");
    const bounds = editor?.getBoundingClientRect();
    const style = editor && getComputedStyle(editor);
    const metrics = {
      screenCssPx: `${screen.width} × ${screen.height}`,
      availableScreenCssPx: `${screen.availWidth} × ${screen.availHeight}`,
      viewportCssPx: `${innerWidth} × ${innerHeight}`,
      devicePixelRatio,
      // This measures pinch zoom, not the desktop browser's zoom percentage.
      visualViewportScale: window.visualViewport?.scale ?? null,
      editorWidthCssPx: bounds ? Math.round(bounds.width) : null,
      editorFontSize: style?.fontSize ?? null,
      editorLineHeight: style?.lineHeight ?? null,
    };
    const signature = JSON.stringify(metrics);
    if (signature === previous) return;
    previous = signature;
    const sample = { capturedAt: new Date().toISOString(), ...metrics };
    console.info("[Notes display]", JSON.stringify(sample));
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
      const history = Array.isArray(stored) ? stored.slice(-19) : [];
      localStorage.setItem(storageKey, JSON.stringify([...history, sample]));
    } catch {
      // Console logging still works when browser storage is unavailable.
    }
  }

  function scheduleCapture() {
    clearTimeout(timer);
    timer = setTimeout(capture, 250);
  }

  window.addEventListener("resize", scheduleCapture);
  window.addEventListener("focus", scheduleCapture);
  window.visualViewport?.addEventListener("resize", scheduleCapture);
  capture();
})();
