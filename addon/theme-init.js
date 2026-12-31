(function() {
  const COLOR_THEME_STORAGE_KEY = "colorTheme";
  const LEGACY_POPUP_DARK_KEY = "popupDarkTheme";
  const COLOR_THEMES = ["system", "light", "dark"];
  const COLOR_SCHEME_CLASSES = {
    system: "slds-color-scheme--system",
    light: "slds-color-scheme--light",
    dark: "slds-color-scheme--dark"
  };

  /**
   * Reads the persisted color theme ("system", "light", or "dark").
   * Defaults to "light" and auto-migrates legacy popupDarkTheme === "true" to "dark".
   * @returns {"system"|"light"|"dark"}
   */
  function getColorTheme() {
    let theme = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
    if (theme === null) {
      if (localStorage.getItem(LEGACY_POPUP_DARK_KEY) === "true") {
        theme = "dark";
        localStorage.setItem(COLOR_THEME_STORAGE_KEY, theme);
      } else {
        theme = "light";
      }
    }
    return COLOR_THEMES.includes(theme) ? theme : "light";
  }

  /**
   * Applies the SLDS color scheme class and data attribute to document.documentElement.
   * @param {"system"|"light"|"dark"} theme
   * @returns {"system"|"light"|"dark"}
   */
  function applyColorTheme(theme) {
    const resolved = COLOR_THEMES.includes(theme) ? theme : "light";
    const root = document.documentElement;
    root.classList.remove(
      COLOR_SCHEME_CLASSES.system,
      COLOR_SCHEME_CLASSES.light,
      COLOR_SCHEME_CLASSES.dark
    );
    root.classList.add(COLOR_SCHEME_CLASSES[resolved]);
    root.setAttribute("data-sfir-theme", resolved);
    window.dispatchEvent(new CustomEvent("sfir-theme-change", {detail: resolved}));
    return resolved;
  }

  /**
   * Persists and immediately applies the color theme.
   * @param {"system"|"light"|"dark"} theme
   * @returns {"system"|"light"|"dark"}
   */
  function setColorTheme(theme) {
    const resolved = COLOR_THEMES.includes(theme) ? theme : "light";
    localStorage.setItem(COLOR_THEME_STORAGE_KEY, resolved);
    return applyColorTheme(resolved);
  }

  /**
   * Cycles the color theme in order: system -> light -> dark -> system.
   * @returns {"system"|"light"|"dark"}
   */
  function cycleColorTheme() {
    const current = getColorTheme();
    const nextIndex = (COLOR_THEMES.indexOf(current) + 1) % COLOR_THEMES.length;
    return setColorTheme(COLOR_THEMES[nextIndex]);
  }

  window.sfirTheme = {
    COLOR_THEMES,
    COLOR_THEME_STORAGE_KEY,
    getColorTheme,
    applyColorTheme,
    setColorTheme,
    cycleColorTheme
  };

  applyColorTheme(getColorTheme());

  window.addEventListener("storage", (event) => {
    if (event.key === COLOR_THEME_STORAGE_KEY || event.key === null) {
      applyColorTheme(getColorTheme());
    }
  });

  function toggleLightDarkTheme() {
    const current = getColorTheme();
    const isCurrentlyDark = current === "dark"
      || (current === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    return setColorTheme(isCurrentlyDark ? "light" : "dark");
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((request) => {
      if (request.msg === "shortcut_pressed" && request.command === "toggle-theme" && document.hasFocus()) {
        toggleLightDarkTheme();
      }
    });
  }
})();
