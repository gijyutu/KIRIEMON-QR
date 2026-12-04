(() => {
  const storageKey = "kiriemon-qr-theme";
  const root = document.documentElement;

  function restoreTheme() {
    try {
      root.dataset.theme = localStorage.getItem(storageKey) === "default" ? "default" : "christmas";
    } catch {
      // 保存領域を使えない場合は、現在のページのテーマを保つ。
    }
  }

  restoreTheme();

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.querySelector(".theme-toggle");

    function updateToggle() {
      toggle.setAttribute("aria-pressed", String(root.dataset.theme === "christmas"));
    }

    updateToggle();
    toggle.hidden = false;

    toggle.addEventListener("click", () => {
      root.dataset.theme = root.dataset.theme === "christmas" ? "default" : "christmas";
      updateToggle();
      try {
        localStorage.setItem(storageKey, root.dataset.theme);
      } catch {
        // 保存できない場合も、このページでは切り替えられる。
      }
    });

    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        restoreTheme();
        updateToggle();
      }
    });
  });
})();
