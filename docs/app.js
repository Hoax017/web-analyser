// Language switcher: English is the page's own markup, other languages come from i18n/*.js.
(function () {
  var SUPPORTED = ["en", "zh", "hi", "es", "fr", "ar", "bn", "pt", "ru", "ur"];
  var RTL = { ar: true, ur: true };
  var DICT = window.I18N || {};
  var EN = {};
  document.querySelectorAll("[data-i18n]").forEach(function (el) { EN[el.getAttribute("data-i18n")] = el.innerHTML; });
  document.querySelectorAll("[data-i18n-content]").forEach(function (el) { EN[el.getAttribute("data-i18n-content")] = el.getAttribute("content"); });
  document.querySelectorAll("[data-i18n-alt]").forEach(function (el) { EN[el.getAttribute("data-i18n-alt")] = el.getAttribute("alt"); });
  var lang = document.documentElement.lang || "en";

  function t(key) {
    var d = DICT[lang];
    if (d && d[key] != null) return d[key];
    return EN[key] != null ? EN[key] : key;
  }

  function applyLang(next) {
    if (SUPPORTED.indexOf(next) < 0) next = "en";
    lang = next;
    var root = document.documentElement;
    root.lang = next;
    root.dir = RTL[next] ? "rtl" : "ltr";
    document.querySelectorAll("[data-i18n]").forEach(function (el) { el.innerHTML = t(el.getAttribute("data-i18n")); });
    document.querySelectorAll("[data-i18n-content]").forEach(function (el) { el.setAttribute("content", t(el.getAttribute("data-i18n-content"))); });
    document.querySelectorAll("[data-i18n-alt]").forEach(function (el) { el.setAttribute("alt", t(el.getAttribute("data-i18n-alt"))); });
    document.title = t("meta.title");
    document.getElementById("lang-select").value = next;
    root.style.visibility = "";
  }

  document.getElementById("lang-select").addEventListener("change", function (e) {
    try { localStorage.setItem("lang", e.target.value); } catch (err) {}
    applyLang(e.target.value);
  });
  applyLang(lang);
})();

// Reveal blocks as they scroll into view. Without JS or with reduced motion, everything stays visible.
(function () {
  var items = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window) || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    items.forEach(function (el) { el.classList.add("in"); });
    return;
  }
  // Stagger siblings in the same grid.
  items.forEach(function (el) {
    var parent = el.parentElement;
    var peers = parent ? parent.querySelectorAll(":scope > .reveal") : [];
    var i = Array.prototype.indexOf.call(peers, el);
    if (i > 0) el.style.setProperty("--d", Math.min(i, 8) * 0.07 + "s");
  });
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    });
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
  items.forEach(function (el) { io.observe(el); });
})();
