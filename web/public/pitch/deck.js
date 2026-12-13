// Kaja pitch: arrows, keyboard, swipe, #slide in the address, and clips that play only on the slide in view.
(function () {
  "use strict";
  var track = document.getElementById("track");
  var slides = Array.prototype.slice.call(track.querySelectorAll(".slide"));
  var prev = document.getElementById("prev");
  var next = document.getElementById("next");
  var fill = document.getElementById("fill");
  var count = document.getElementById("count");
  var n = slides.length;
  var i = 0;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function fromHash() {
    var m = /^#(\d+)$/.exec(location.hash);
    var k = m ? parseInt(m[1], 10) - 1 : 0;
    return Math.max(0, Math.min(n - 1, k));
  }

  function fit() {
    var k = Math.min(window.innerWidth / 1280, window.innerHeight / 720);
    document.documentElement.style.setProperty("--k", String(Math.max(0.3, k)));
  }

  function clips() {
    slides.forEach(function (s, j) {
      var vids = s.querySelectorAll("video");
      for (var v = 0; v < vids.length; v++) {
        var el = vids[v];
        if (j === i && !reduce) {
          if (el.preload !== "auto") el.preload = "auto";
          var p = el.play();
          if (p && p.catch) p.catch(function () { /* autoplay refused: the poster stays */ });
        } else if (!el.paused) {
          el.pause();
        }
      }
    });
    // Warm the next slide's clips so they start at once.
    var nx = slides[i + 1];
    if (nx) nx.querySelectorAll("video").forEach(function (el) { if (el.preload === "none") el.preload = "metadata"; });
  }

  function go(k, fromUser) {
    i = Math.max(0, Math.min(n - 1, k));
    track.style.transform = "translateX(" + (-100 * i) + "%)";
    slides.forEach(function (s, j) {
      s.setAttribute("aria-hidden", j === i ? "false" : "true");
      if (j === i) s.removeAttribute("inert"); else s.setAttribute("inert", "");
    });
    prev.disabled = i === 0;
    next.disabled = i === n - 1;
    fill.style.width = ((i + 1) / n) * 100 + "%";
    count.textContent = i + 1 + " / " + n;
    if (fromUser && location.hash !== "#" + (i + 1)) history.replaceState(null, "", "#" + (i + 1));
    slides[i].scrollTop = 0;
    clips();
  }

  prev.addEventListener("click", function () { go(i - 1, true); });
  next.addEventListener("click", function () { go(i + 1, true); });

  document.addEventListener("keydown", function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
    var k = e.key;
    if (k === "ArrowRight" || k === "PageDown" || (k === " " && !e.shiftKey)) { e.preventDefault(); go(i + 1, true); }
    else if (k === "ArrowLeft" || k === "PageUp" || (k === " " && e.shiftKey)) { e.preventDefault(); go(i - 1, true); }
    else if (k === "Home") { e.preventDefault(); go(0, true); }
    else if (k === "End") { e.preventDefault(); go(n - 1, true); }
  });

  // Swipe: a mostly horizontal drag moves the deck; vertical drags scroll the slide.
  var sx = 0, sy = 0, dx = 0, mode = "", w = 1;
  track.addEventListener("touchstart", function (e) {
    if (e.touches.length !== 1) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0; mode = ""; w = track.clientWidth || 1;
  }, { passive: true });
  track.addEventListener("touchmove", function (e) {
    if (e.touches.length !== 1) return;
    var x = e.touches[0].clientX - sx, y = e.touches[0].clientY - sy;
    if (!mode) {
      if (Math.abs(x) < 8 && Math.abs(y) < 8) return;
      // Inside the sideways row of phones, a horizontal drag scrolls that row.
      var row = e.target.closest && e.target.closest(".steps");
      mode = Math.abs(x) > Math.abs(y) * 1.2 && !(row && row.scrollWidth > row.clientWidth) ? "x" : "y";
      if (mode === "x") track.classList.add("dragging");
    }
    if (mode !== "x") return;
    dx = x;
    var edge = (i === 0 && dx > 0) || (i === n - 1 && dx < 0) ? 0.3 : 1;
    track.style.transform = "translateX(calc(" + (-100 * i) + "% + " + dx * edge + "px))";
  }, { passive: true });
  function end() {
    if (mode === "x") {
      track.classList.remove("dragging");
      if (Math.abs(dx) > Math.min(80, w * 0.18)) go(i + (dx < 0 ? 1 : -1), true); else go(i, false);
    }
    mode = ""; dx = 0;
  }
  track.addEventListener("touchend", end);
  track.addEventListener("touchcancel", end);

  window.addEventListener("resize", fit);
  window.addEventListener("hashchange", function () { go(fromHash(), false); });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) document.querySelectorAll("video").forEach(function (v) { v.pause(); });
    else clips();
  });

  fit();
  go(fromHash(), false);
})();
