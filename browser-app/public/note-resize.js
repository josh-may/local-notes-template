(() => {
  const handle = document.getElementById('noteResize');
  const note = document.getElementById('body');
  const main = note.closest('main');
  let drag;

  function resize(width, height) {
    const available = main.parentElement.clientWidth;
    main.style.width = `${Math.max(Math.min(280, available), Math.min(available, width))}px`;
    main.style.maxWidth = '100%';
    if (height !== undefined) {
      note.style.height = `${Math.max(parseFloat(getComputedStyle(note).minHeight) || 0, height)}px`;
    }
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      width: main.getBoundingClientRect().width, height: note.getBoundingClientRect().height };
    handle.setPointerCapture(event.pointerId);
    document.documentElement.classList.add('note-resizing');
  });
  handle.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    // Ignore small vertical drift during a horizontal drag. Keep automatic
    // height so wider lines don't leave extra blank space below the text.
    if (!drag.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 8) {
      drag.axis = Math.abs(dx) > Math.abs(dy) * 2 ? 'width' : 'both';
    }
    if (!drag.axis) return;
    // The note stays centered, so both sides move as its width changes.
    resize(drag.width + 2 * dx, drag.axis === 'width' ? undefined : drag.height + dy);
  });
  function finish() {
    drag = null;
    document.documentElement.classList.remove('note-resizing');
  }
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  handle.addEventListener('lostpointercapture', finish);
  handle.addEventListener('keydown', event => {
    const steps = { ArrowRight: [20, 0], ArrowLeft: [-20, 0], ArrowDown: [0, 20], ArrowUp: [0, -20] };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    resize(main.getBoundingClientRect().width + step[0], step[1] ? note.getBoundingClientRect().height + step[1] : undefined);
  });
})();
