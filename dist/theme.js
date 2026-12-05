(() => {
  const storageKey = "kiriemon-qr-theme";
  const root = document.documentElement;
  const effectsByTheme = {
    default: [],
    snow: ["snow"],
    lights: ["lights"],
    christmas: ["snow", "lights"],
  };

  function restoreTheme() {
    try {
      const savedTheme = localStorage.getItem(storageKey);
      root.dataset.theme = Object.hasOwn(effectsByTheme, savedTheme) ? savedTheme : "christmas";
    } catch {
      // 保存領域を使えない場合は、現在のページのテーマを保つ。
    }
  }

  restoreTheme();

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.querySelector(".theme-toggle");
    const modes = document.querySelector(".mode-switch");
    const buttons = modes?.querySelectorAll("[data-theme-effect]");

    function updateControls() {
      const effects = effectsByTheme[root.dataset.theme];
      toggle?.setAttribute("aria-pressed", String(effects.length > 0));
      buttons?.forEach((button) => {
        button.setAttribute("aria-pressed", String(effects.includes(button.dataset.themeEffect)));
      });
    }

    function applyTheme(theme) {
      root.dataset.theme = theme;
      updateControls();
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // 保存できない場合も、このページでは切り替えられる。
      }
    }

    updateControls();
    if (toggle) toggle.hidden = false;
    if (modes) modes.hidden = false;

    toggle?.addEventListener("click", () => {
      applyTheme(root.dataset.theme === "default" ? "christmas" : "default");
    });
    buttons?.forEach((button) => {
      button.addEventListener("click", () => {
        const effect = button.dataset.themeEffect;
        const effects = new Set(effectsByTheme[root.dataset.theme]);
        if (effects.has(effect)) {
          effects.delete(effect);
        } else {
          effects.add(effect);
        }
        const [theme] = Object.entries(effectsByTheme).find(([, active]) => (
          active.length === effects.size && active.every((item) => effects.has(item))
        ));
        applyTheme(theme);
      });
    });

    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        restoreTheme();
        updateControls();
      }
    });
  });
})();
