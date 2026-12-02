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
