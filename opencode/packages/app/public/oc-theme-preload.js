;(function () {
  var key = "opencode-theme-id"
  // EF's own theme became the default. Someone who was on the old default, chosen or not, moves to it once; any other
  // chosen theme stays, and the old one can be chosen again as "Classic grey".
  if (!localStorage.getItem("ef-theme-moved")) {
    if (localStorage.getItem(key) === "oc-2") {
      localStorage.removeItem(key)
      localStorage.removeItem("opencode-theme-css-light")
      localStorage.removeItem("opencode-theme-css-dark")
    }
    localStorage.setItem("ef-theme-moved", "1")
  }

  var themeId = localStorage.getItem(key) || "ef"

  var scheme = localStorage.getItem("opencode-color-scheme") || "system"
  var isDark = scheme === "dark" || (scheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  var mode = isDark ? "dark" : "light"

  document.documentElement.dataset.theme = themeId
  document.documentElement.dataset.colorScheme = mode
  document.documentElement.style.backgroundColor = isDark ? "#0b1420" : "#f6f9fa"

  // Update theme-color meta tag to match app color scheme
  var metas = document.querySelectorAll("meta[name='theme-color']")
  if (metas.length > 0) metas[0].setAttribute("content", isDark ? "#0b1420" : "#f6f9fa")

  // The default theme is applied by the app itself. Until it is, its two window colours keep the old grey out of sight.
  if (themeId === "ef") {
    var first = document.createElement("style")
    first.id = "oc-theme-preload"
    first.textContent =
      ":root{--v2-background-bg-deep:" +
      (isDark ? "#0b1420" : "#f6f9fa") +
      ";--v2-background-bg-base:" +
      (isDark ? "#101c2b" : "#ffffff") +
      "}"
    document.head.appendChild(first)
    return
  }

  var css = localStorage.getItem("opencode-theme-css-" + mode)
  if (css) {
    var style = document.createElement("style")
    style.id = "oc-theme-preload"
    style.textContent =
      ":root{color-scheme:" +
      mode +
      ";--text-mix-blend-mode:" +
      (isDark ? "plus-lighter" : "multiply") +
      ";" +
      css +
      "}"
    document.head.appendChild(style)
  }
})()
