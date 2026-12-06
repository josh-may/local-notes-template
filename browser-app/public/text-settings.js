(() => {
  const key = "local-notes:text-size";
  let size = 21;
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isInteger(saved) && saved >= 16 && saved <= 28) size = saved;
  } catch {}
  const apply = () => document.documentElement.style.setProperty("--note-size", `${size}px`);
  apply();
  document.addEventListener("DOMContentLoaded", () => {
    const input = document.querySelector("#textSize");
    const output = document.querySelector("#textSizeValue");
    input.value = size;
    output.value = `${size}px`;
    input.addEventListener("input", () => {
      size = Number(input.value);
      apply();
      output.value = `${size}px`;
      try { localStorage.setItem(key, String(size)); } catch {}
    });
  });
})();
