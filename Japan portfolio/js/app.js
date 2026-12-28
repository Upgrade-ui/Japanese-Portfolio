// app.js
// ------------------------------------------------------------------
// Indo-Japanese Neo-Tokyo Portfolio Engine (Bug-Free Edition)
// Features:
//   - Anime Shoji-door loading screen (auto-play, skip anytime)
//   - Lenis inertial smooth scrolling + built-in offline RAF fallback
//   - GPU-composited Shinkansen progress bar & parallax (zero reflows)
//   - Multi-mode haptics (Vibration API + Web Audio SFX + ink ripple)
//     including Tokyo Suica gate chime & Cyber-Shrine suzu bell
//   - Working Omikuji Cyber-Shrine fortune drawer + copy button
//   - Dual Washi/Tokyo Night theme, EN/日本語 i18n, Gen-Z/Pro tone switch
//   - Multi-category project filtering, blueprint modal, quest filter
//   - HiDPI Sakura canvas (pauses automatically when tab is hidden)
// ------------------------------------------------------------------

(function () {
  "use strict";

  const htmlEl = document.documentElement;
  const bodyEl = document.body;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isCoarsePointer = window.matchMedia("(pointer: coarse)").matches;

  // Elements
  const langToggle = document.getElementById("lang-toggle");
  const themeToggle = document.getElementById("theme-toggle");
  const themeIcon = document.getElementById("theme-icon");
  const sfxToggle = document.getElementById("sfx-toggle");
  const menuBtn = document.getElementById("menu-btn");
  const navLinksContainer = document.getElementById("nav-links");
  const navLinks = document.querySelectorAll(".nav-links a");
  const scrollProgress = document.getElementById("scroll-progress");
  const scrollTrain = document.getElementById("scroll-train");
  const toastEl = document.getElementById("toast");

  // State
  let currentLang = "ja";
  let currentTone = "genz";
  let sfxEnabled = true;
  let audioCtx = null;
  let lenis = null;
  let toastTimer = null;
  let lastOmikujiIdx = -1;
  let omikujiDraws = 0;
  let lastFortuneText = "";
  let modalOpen = false;
  let lastFocusedEl = null;

  // Cached layout dimensions (eliminates scroll-time layout thrashing)
  let maxScroll = 1;
  let vpWidth = window.innerWidth;

  function updateMetrics() {
    vpWidth = window.innerWidth;
    maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  }

  // ---------- Storage Helpers ----------
  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch (e) {
      // Ignore private mode restrictions
    }
  }

  // ---------- Clipboard Helper (works on http://, https://, file://) ----------
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // Fallback below
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  // ---------- Toast ----------
  function showToast(msg) {
    if (!toastEl || !msg) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove("show");
    }, 2600);
  }

  // ---------- Haptics & Japanese Web Audio SFX ----------
  function ensureAudio() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(ctx, freq, startOffset, duration, type, peakGain, endFreq) {
    const t0 = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + duration);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  function playTactileSound(type) {
    if (!sfxEnabled || prefersReducedMotion) return;
    try {
      const ctx = ensureAudio();
      if (!ctx) return;

      if (type === "ic") {
        // Authentic Tokyo Suica / IC train-gate double chime
        playTone(ctx, 1320, 0, 0.08, "sine", 0.06);
        playTone(ctx, 1760, 0.075, 0.13, "sine", 0.065);
      } else if (type === "shrine") {
        // Soft bamboo stick rattle + golden suzu shrine bell chime
        playTone(ctx, 320, 0, 0.035, "triangle", 0.045, 220);
        playTone(ctx, 390, 0.06, 0.035, "triangle", 0.04, 260);
        playTone(ctx, 1046, 0.13, 0.28, "sine", 0.055);
        playTone(ctx, 1568, 0.13, 0.34, "sine", 0.035);
      } else if (type === "stamp") {
        // Crisp Hanko seal thud
        playTone(ctx, 210, 0, 0.095, "triangle", 0.09, 82);
      } else if (type === "success") {
        playTone(ctx, 523, 0, 0.08, "triangle", 0.055);
        playTone(ctx, 784, 0.07, 0.14, "sine", 0.06);
      } else if (type === "double") {
        playTone(ctx, 480, 0, 0.045, "sine", 0.04, 300);
        playTone(ctx, 640, 0.055, 0.055, "sine", 0.04, 420);
      } else {
        // Minimal wooden micro-tap
        playTone(ctx, 420, 0, 0.038, "sine", 0.04, 170);
      }
    } catch (e) {
      // Ignore blocked audio contexts
    }
  }

  function triggerHaptic(pattern = "light", event = null) {
    // 1. Hardware vibration on supported mobile devices
    if (navigator.vibrate && !prefersReducedMotion) {
      const patterns = {
        light: 8,
        double: [10, 26, 12],
        stamp: [18, 20, 12],
        ic: [12, 30, 12],
        shrine: [14, 28, 10, 24, 22],
        success: [12, 32, 18, 32, 26]
      };
      try {
        navigator.vibrate(patterns[pattern] || 8);
      } catch (e) {}
    }

    // 2. Synthesized Japanese tactile SFX
    playTactileSound(pattern);

    // 3. Visual ink ripple on target element
    if (event && event.currentTarget && !prefersReducedMotion) {
      const el = event.currentTarget;
      const rect = el.getBoundingClientRect();
      const ripple = document.createElement("span");
      ripple.className = "haptic-ripple";
      const size = Math.max(rect.width, rect.height, 44);
      const hasCoords = typeof event.clientX === "number" && (event.clientX !== 0 || event.clientY !== 0);
      const x = (hasCoords ? event.clientX - rect.left : rect.width / 2) - size / 2;
      const y = (hasCoords ? event.clientY - rect.top : rect.height / 2) - size / 2;
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${x}px`;
      ripple.style.top = `${y}px`;
      el.appendChild(ripple);
      setTimeout(() => ripple.remove(), 580);
    }
  }

  // Attach baseline light tap only to elements without a custom haptic sound
  document.querySelectorAll(".haptic-target").forEach((el) => {
    const customIds = ["hero-hanko", "eju-card", "draw-omikuji-btn", "copy-email-btn", "copy-omikuji-btn", "lang-toggle", "theme-toggle", "sfx-toggle"];
    if (!customIds.includes(el.id) && !el.classList.contains("tone-btn")) {
      el.addEventListener("click", (e) => triggerHaptic("light", e));
    }
  });

  // ---------- SFX Toggle ----------
  if (sfxToggle) {
    const savedSfx = safeGet("portfolio-sfx");
    if (savedSfx === "off") {
      sfxEnabled = false;
      sfxToggle.classList.add("muted");
      const icon = sfxToggle.querySelector(".sfx-icon");
      if (icon) icon.textContent = "🔇";
    }
    sfxToggle.addEventListener("click", (e) => {
      sfxEnabled = !sfxEnabled;
      safeSet("portfolio-sfx", sfxEnabled ? "on" : "off");
      sfxToggle.classList.toggle("muted", !sfxEnabled);
      const icon = sfxToggle.querySelector(".sfx-icon");
      if (icon) icon.textContent = sfxEnabled ? "🔊" : "🔇";
      triggerHaptic("double", e);
      showToast(
        sfxEnabled
          ? (currentLang === "ja" ? "🔊 タッチ効果音：ON" : "🔊 Tactile SFX: ON")
          : (currentLang === "ja" ? "🔇 タッチ効果音：ミュート" : "🔇 Tactile SFX: MUTED")
      );
    });
  }

  // ---------- Theme Switcher (Washi Day / Tokyo Night) ----------
  function applyTheme(theme) {
    htmlEl.setAttribute("data-theme", theme);
    if (themeIcon) {
      themeIcon.textContent = theme === "tokyo" ? "☀️" : "🌙";
    }
    safeSet("portfolio-theme", theme);
  }

  const savedTheme = safeGet("portfolio-theme");
  applyTheme(savedTheme === "tokyo" || savedTheme === "washi" ? savedTheme : "washi");

  if (themeToggle) {
    themeToggle.addEventListener("click", (e) => {
      const next = htmlEl.getAttribute("data-theme") === "tokyo" ? "washi" : "tokyo";
      applyTheme(next);
      triggerHaptic("double", e);
      showToast(
        next === "tokyo"
          ? (currentLang === "ja" ? "🌙 秋葉原ナイトモード" : "🌙 Akihabara Night Mode")
          : (currentLang === "ja" ? "☀️ 京都和紙モード" : "☀️ Kyoto Washi Mode")
      );
    });
  }

  // ---------- Translation & Tone Engine ----------
  function getNested(obj, path) {
    if (!obj || !path) return undefined;
    const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".");
    let cur = obj;
    for (const part of parts) {
      if (cur === undefined || cur === null) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function applyToneCopy() {
    if (typeof TRANSLATIONS === "undefined") return;
    const t = TRANSLATIONS[currentLang];
    const toneData = t?.about?.tones?.[currentTone];
    if (!toneData) return;

    const pairs = [
      ['[data-i18n="about.intro"]', toneData.intro],
      ['[data-i18n="about.whyJapan"]', toneData.whyJapan],
      ['[data-i18n="about.scholarshipNote"]', toneData.scholarshipNote]
    ];
    pairs.forEach(([sel, text]) => {
      const el = document.querySelector(sel);
      if (el && text) {
        el.textContent = text;
      }
    });
  }

  function updateHreflang(lang) {
    const jaLink = document.querySelector('link[hreflang="ja"]');
    const enLink = document.querySelector('link[hreflang="en"]');
    if (jaLink) jaLink.setAttribute("href", lang === "ja" ? "index.html" : "index.html?lang=ja");
    if (enLink) enLink.setAttribute("href", lang === "en" ? "index.html" : "index.html?lang=en");
  }

  function setLang(lang) {
    if (typeof TRANSLATIONS === "undefined" || !TRANSLATIONS[lang]) return;
    currentLang = lang;
    htmlEl.setAttribute("lang", lang);
    updateHreflang(lang);

    if (langToggle) {
      langToggle.textContent = lang === "ja" ? "EN" : "日本語";
    }

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      const val = getNested(TRANSLATIONS[lang], key);
      if (val !== undefined && val !== null) {
        el.textContent = val;
      }
    });

    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.getAttribute("data-i18n-placeholder");
      const val = getNested(TRANSLATIONS[lang], key);
      if (val !== undefined && val !== null) {
        el.setAttribute("placeholder", val);
      }
    });

    document.querySelectorAll("[data-i18n-status]").forEach((el) => {
      const statusKey = el.getAttribute("data-i18n-status");
      const val = getNested(TRANSLATIONS[lang], `opportunities.status.${statusKey}`);
      if (val) el.textContent = val;
    });

    // Keep drawn Omikuji fortune synced in the newly selected language
    if (lastOmikujiIdx >= 0) {
      const f = TRANSLATIONS[lang]?.omikuji?.fortunes?.[lastOmikujiIdx];
      if (f) renderOmikujiSlip(f, false);
    } else if (omikujiEn) {
      omikujiEn.textContent = lang === "ja" ? "運勢待機中" : "READY TO DRAW";
    }
    updateOmikujiCounter();

    applyToneCopy();
    document.title = TRANSLATIONS[lang].siteTitle || "Rupak Garude | Portfolio";
    safeSet("portfolio-lang", lang);
    requestAnimationFrame(updateMetrics);
  }

  function resolveLang() {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param === "en" || param === "ja") return param;
    const stored = safeGet("portfolio-lang");
    if (stored === "en" || stored === "ja") return stored;
    return "ja";
  }

  if (langToggle) {
    langToggle.addEventListener("click", (e) => {
      const next = currentLang === "en" ? "ja" : "en";
      setLang(next);
      triggerHaptic("double", e);
      try {
        const url = new URL(window.location.href);
        if (next === "ja") url.searchParams.delete("lang");
        else url.searchParams.set("lang", "en");
        window.history.replaceState({}, "", url);
      } catch (err) {
        // Ignore on file:// origins where replaceState may be restricted
      }
      showToast(next === "ja" ? "🇯🇵 日本語に切り替えました" : "🌐 Switched to English");
    });
  }

  // Tone Switcher (Gen-Z vs Recruiter)
  document.querySelectorAll(".tone-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const tone = btn.getAttribute("data-tone");
      if (!tone) return;
      currentTone = tone;
      document.querySelectorAll(".tone-btn").forEach((b) => b.classList.toggle("active", b === btn));
      applyToneCopy();
      triggerHaptic("double", e);
      showToast(
        tone === "genz"
          ? (currentLang === "ja" ? "⚡ 本音・Gen-Zモード" : "⚡ Gen-Z Honesty Mode")
          : (currentLang === "ja" ? "💼 採用担当・丁寧モード" : "💼 Recruiter Polish Mode")
      );
    });
  });

  // ---------- Anime Shoji-Door Loading Screen ----------
  function initEntrance(onRevealHero) {
    const entrance = document.getElementById("page-entrance");
    if (!entrance) {
      bodyEl.classList.remove("is-loading");
      onRevealHero();
      return;
    }

    const fillEl = document.getElementById("entrance-fill");
    const pctEl = document.getElementById("entrance-percent");
    const statusEl = document.getElementById("entrance-status");
    const skipBtn = document.getElementById("entrance-skip");

    const phrases = [
      "SYNCING NEURAL HUD...",
      "LOADING KANJI DECK...",
      "BRIDGING IND ⇄ TYO...",
      "READY // EP. 01"
    ];

    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      if (fillEl) fillEl.style.width = "100%";
      if (pctEl) pctEl.textContent = "100%";
      if (statusEl) statusEl.textContent = phrases[3];
      entrance.classList.add("done");
      bodyEl.classList.remove("is-loading");
      if (lenis && !modalOpen) lenis.start();
      onRevealHero();
      setTimeout(() => {
        entrance.remove();
        updateMetrics();
      }, 820);
    }

    if (prefersReducedMotion) {
      finish();
      return;
    }

    if (lenis) lenis.stop();
    if (skipBtn) {
      skipBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        finish();
      });
    }
    entrance.addEventListener("click", finish);

    const start = performance.now();
    const duration = 1280; // Snappy, cinematic ~1.28s load

    function step(now) {
      if (finished) return;
      const t = Math.min(1, (now - start) / duration);
      // Smooth easeOutCubic curve
      const eased = 1 - Math.pow(1 - t, 3);
      const pct = Math.round(eased * 100);
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (statusEl) {
        const idx = t < 0.34 ? 0 : t < 0.67 ? 1 : t < 0.96 ? 2 : 3;
        statusEl.textContent = phrases[idx];
      }
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        setTimeout(finish, 180);
      }
    }
    requestAnimationFrame(step);
  }

  // ---------- Smoothest Scroll Engine (Lenis + Built-in Inertial Fallback) ----------
  const parallaxEls = document.querySelectorAll("[data-parallax]");
  let scrollRafPending = false;
  let lastScrollY = 0;

  function applyScrollVisuals() {
    scrollRafPending = false;
    const scrollY = lastScrollY;
    const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, scrollY / maxScroll)) : 0;

    // 100% GPU-composited progress bar & Shinkansen train
    if (scrollProgress) {
      scrollProgress.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }
    if (scrollTrain) {
      const tx = ratio * Math.max(0, vpWidth - 22);
      scrollTrain.style.transform = `translate3d(${tx.toFixed(1)}px, 0, 0) scaleX(-1)`;
    }

    // Parallax only while hero is near viewport (zero wasted GPU work)
    if (!prefersReducedMotion && scrollY < window.innerHeight * 1.4) {
      parallaxEls.forEach((el) => {
        const speed = parseFloat(el.getAttribute("data-parallax")) || 0;
        el.style.transform = `translate3d(0, ${(scrollY * speed).toFixed(1)}px, 0)`;
      });
    }
  }

  function scheduleScrollVisuals(y) {
    lastScrollY = y;
    if (!scrollRafPending) {
      scrollRafPending = true;
      requestAnimationFrame(applyScrollVisuals);
    }
  }

  function initFallbackSmoothScroll() {
    let targetY = window.scrollY || 0;
    let currentY = targetY;
    let running = false;

    function tick() {
      const diff = targetY - currentY;
      if (Math.abs(diff) < 0.35) {
        currentY = targetY;
        window.scrollTo(0, currentY);
        scheduleScrollVisuals(currentY);
        running = false;
        return;
      }
      currentY += diff * 0.095;
      window.scrollTo(0, currentY);
      scheduleScrollVisuals(currentY);
      requestAnimationFrame(tick);
    }

    window.addEventListener("wheel", (e) => {
      if (modalOpen || bodyEl.classList.contains("is-loading")) return;
      if (e.target.closest("[data-lenis-prevent]")) return;
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      updateMetrics();
      targetY = Math.max(0, Math.min(maxScroll, targetY + e.deltaY * 0.92));
      if (!running) {
        running = true;
        requestAnimationFrame(tick);
      }
    }, { passive: false });

    window.addEventListener("scroll", () => {
      if (!running) {
        currentY = window.scrollY || 0;
        targetY = currentY;
      }
      scheduleScrollVisuals(window.scrollY || 0);
    }, { passive: true });
  }

  function initSmoothScroll() {
    if (!prefersReducedMotion && typeof window.Lenis === "function") {
      lenis = new window.Lenis({
        lerp: 0.08,
        smoothWheel: true,
        wheelMultiplier: 0.92,
        touchMultiplier: 1.35,
        infinite: false
      });

      lenis.on("scroll", ({ scroll }) => {
        scheduleScrollVisuals(scroll);
      });

      function raf(time) {
        lenis.raf(time);
        requestAnimationFrame(raf);
      }
      requestAnimationFrame(raf);
    } else if (!prefersReducedMotion && !isCoarsePointer) {
      initFallbackSmoothScroll();
    } else {
      window.addEventListener(
        "scroll",
        () => scheduleScrollVisuals(window.scrollY || window.pageYOffset),
        { passive: true }
      );
    }

    // Smooth anchor navigation
    document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
      anchor.addEventListener("click", (e) => {
        const id = anchor.getAttribute("href");
        if (!id || id === "#") return;
        const target = document.querySelector(id);
        if (!target) return;
        e.preventDefault();
        if (lenis) {
          lenis.scrollTo(target, { offset: -86, duration: 1.15 });
        } else {
          const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - 86);
          window.scrollTo({ top, behavior: prefersReducedMotion ? "auto" : "smooth" });
        }
      });
    });

    window.addEventListener("resize", () => {
      updateMetrics();
      scheduleScrollVisuals(window.scrollY || 0);
    }, { passive: true });
  }

  // ---------- Active Nav Highlight via IntersectionObserver (Zero Reflow) ----------
  function initActiveNavObserver() {
    const sections = document.querySelectorAll("main section[id]");
    if (!("IntersectionObserver" in window) || !sections.length) return;

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const id = entry.target.getAttribute("id");
            navLinks.forEach((link) => {
              link.classList.toggle("active-nav", link.getAttribute("href") === `#${id}`);
            });
          }
        });
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0 }
    );
    sections.forEach((sec) => io.observe(sec));
  }

  // ---------- Mobile Menu ----------
  if (menuBtn && navLinksContainer) {
    menuBtn.addEventListener("click", () => {
      const expanded = menuBtn.getAttribute("aria-expanded") === "true";
      menuBtn.setAttribute("aria-expanded", String(!expanded));
      navLinksContainer.classList.toggle("open");
    });

    navLinks.forEach((link) => {
      link.addEventListener("click", () => {
        navLinksContainer.classList.remove("open");
        menuBtn.setAttribute("aria-expanded", "false");
      });
    });

    document.addEventListener("click", (e) => {
      if (navLinksContainer.classList.contains("open") && !e.target.closest(".navbar")) {
        navLinksContainer.classList.remove("open");
        menuBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  // ---------- Scroll Reveals & Timeline Fill ----------
  function revealHero() {
    document.querySelectorAll(".reveal-hero").forEach((el, idx) => {
      setTimeout(() => el.classList.add("active"), prefersReducedMotion ? 0 : 65 * idx);
    });
  }

  function initReveals() {
    const revealEls = document.querySelectorAll(".reveal");
    const timelineEl = document.getElementById("shinkansen-timeline");

    if ("IntersectionObserver" in window && !prefersReducedMotion) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add("active");
              io.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.1, rootMargin: "0px 0px -36px 0px" }
      );
      revealEls.forEach((el) => io.observe(el));

      if (timelineEl) {
        const tlObserver = new IntersectionObserver(
          (entries) => {
            if (entries[0].isIntersecting) {
              timelineEl.classList.add("in-view");
              tlObserver.disconnect();
            }
          },
          { threshold: 0.2 }
        );
        tlObserver.observe(timelineEl);
      }
    } else {
      revealEls.forEach((el) => el.classList.add("active"));
      if (timelineEl) timelineEl.classList.add("in-view");
    }
  }

  // ---------- Custom Magnetic Cursor (Desktop, Event Delegation) ----------
  function initCursor() {
    if (prefersReducedMotion || isCoarsePointer) return;
    const dot = document.getElementById("cursor-dot");
    const ring = document.getElementById("cursor-ring");
    if (!dot || !ring) return;

    let mouseX = 0, mouseY = 0;
    let ringX = 0, ringY = 0;
    let visible = false;

    window.addEventListener("mousemove", (e) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
      dot.style.transform = `translate3d(${mouseX}px, ${mouseY}px, 0)`;
      if (!visible) {
        visible = true;
        dot.style.opacity = "1";
        ring.style.opacity = "1";
      }
    }, { passive: true });

    document.addEventListener("mouseover", (e) => {
      if (e.target.closest("a, button, .tilt-card, .trophy-card, .station-card")) {
        ring.classList.add("hovered");
      }
    });
    document.addEventListener("mouseout", (e) => {
      if (e.target.closest("a, button, .tilt-card, .trophy-card, .station-card")) {
        ring.classList.remove("hovered");
      }
    });

    function tick() {
      ringX += (mouseX - ringX) * 0.17;
      ringY += (mouseY - ringY) * 0.17;
      ring.style.transform = `translate3d(${ringX}px, ${ringY}px, 0)`;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // ---------- 3D Tilt Cards (Desktop) ----------
  if (!prefersReducedMotion && !isCoarsePointer) {
    document.querySelectorAll(".tilt-card").forEach((card) => {
      card.addEventListener("mousemove", (e) => {
        const rect = card.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        card.style.transform = `perspective(900px) rotateX(${(-y * 6.5).toFixed(2)}deg) rotateY(${(x * 6.5).toFixed(2)}deg) translate3d(0, -3px, 0)`;
      });
      card.addEventListener("mouseleave", () => {
        card.style.transform = "";
      });
    });
  }

  // ---------- Interactive Hero Hanko & 5x Drone Easter Egg ----------
  const heroHanko = document.getElementById("hero-hanko");
  let hankoClicks = 0;
  if (heroHanko) {
    heroHanko.addEventListener("click", (e) => {
      heroHanko.classList.remove("stamped");
      void heroHanko.offsetWidth;
      heroHanko.classList.add("stamped");
      triggerHaptic("stamp", e);

      hankoClicks += 1;
      if (hankoClicks === 5) {
        launchDrone();
        hankoClicks = 0;
        triggerHaptic("success", null);
        showToast(currentLang === "ja" ? "🚁 玩具ドローン発進！東京へ向けて出発！" : "🚁 Toy Drone Launched! Heading to Tokyo!");
      } else {
        showToast(currentLang === "ja" ? `印鑑押印！敬意 +10 💮 (${hankoClicks}/5)` : `💮 Hanko Stamped! +10 Respect (${hankoClicks}/5)`);
      }
    });
  }

  function launchDrone() {
    if (prefersReducedMotion) return;
    const drone = document.createElement("div");
    drone.className = "drone-easter";
    drone.textContent = "🚁";
    drone.style.cssText =
      "position:fixed;top:14%;left:-70px;font-size:2.5rem;z-index:9999;pointer-events:none;transition:transform 3.8s cubic-bezier(0.22,1,0.36,1);";
    document.body.appendChild(drone);
    requestAnimationFrame(() => {
      drone.style.transform = `translate3d(${window.innerWidth + 160}px, -18px, 0)`;
    });
    setTimeout(() => drone.remove(), 4000);
  }

  // ---------- Rotating Hero Ticker ----------
  const tickerEl = document.getElementById("rotating-status");
  if (tickerEl) {
    let idx = 0;
    setInterval(() => {
      const list = TRANSLATIONS?.[currentLang]?.hero?.tickerPool;
      if (!list || !list.length) return;
      idx = (idx + 1) % list.length;
      tickerEl.style.opacity = "0";
      setTimeout(() => {
        tickerEl.textContent = list[idx];
        tickerEl.style.opacity = "1";
      }, 220);
    }, 3900);
  }

  // ---------- EJU Suica Card Click (authentic IC gate chime!) ----------
  const ejuCard = document.getElementById("eju-card");
  if (ejuCard) {
    ejuCard.addEventListener("click", (e) => {
      triggerHaptic("ic", e);
      showToast(currentLang === "ja" ? "🚄 EJU 2025: 400点 — ピピッ！通過OK" : "🚄 EJU 2025 Pass: 400 PTS — Pi-Pi! Verified");
    });
  }

  // ---------- Project Filters (supports multi-category cards) ----------
  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", (e) => {
      const filter = pill.getAttribute("data-filter");
      document.querySelectorAll(".filter-pill").forEach((p) => p.classList.toggle("active", p === pill));
      document.querySelectorAll(".project-card").forEach((card) => {
        const cats = (card.getAttribute("data-category") || "").split(/\s+/);
        const show = filter === "all" || cats.includes(filter);
        card.classList.toggle("hidden-card", !show);
        if (show) {
          card.classList.remove("filter-enter");
          void card.offsetWidth;
          card.classList.add("filter-enter");
        }
      });
      triggerHaptic("light", e);
      requestAnimationFrame(updateMetrics);
    });
  });

  // ---------- Project Blueprint Modal ----------
  const modal = document.getElementById("project-modal");
  const modalClose = document.getElementById("modal-close");
  const modalFile = document.getElementById("modal-file");
  const modalTitle = document.getElementById("modal-title");
  const modalDesc = document.getElementById("modal-desc");
  const modalSpecs = document.getElementById("modal-specs");
  const modalRepoLink = document.getElementById("modal-repo-link");

  function closeModal() {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    modalOpen = false;
    bodyEl.classList.remove("modal-open");
    if (lenis) lenis.start();
    if (lastFocusedEl && typeof lastFocusedEl.focus === "function") {
      lastFocusedEl.focus();
    }
  }

  document.querySelectorAll(".project-inspect").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = parseInt(btn.getAttribute("data-project"), 10);
      const card = TRANSLATIONS?.[currentLang]?.projects?.cards?.[idx];
      if (!card || !modal) return;
      lastFocusedEl = btn;
      if (modalFile) modalFile.textContent = `FILE // 0${idx + 1}`;
      if (modalTitle) modalTitle.textContent = card.title;
      if (modalDesc) modalDesc.textContent = card.blueprint || card.desc;
      if (modalSpecs) {
        modalSpecs.innerHTML = "";
        (card.specs || [card.tech]).forEach((s) => {
          const row = document.createElement("div");
          row.textContent = `▸ ${s}`;
          modalSpecs.appendChild(row);
        });
      }
      if (modalRepoLink) {
        modalRepoLink.setAttribute("href", card.repo || "https://github.com/Upgrade-ui");
      }
      modal.hidden = false;
      modal.setAttribute("aria-hidden", "false");
      modalOpen = true;
      bodyEl.classList.add("modal-open");
      if (lenis) lenis.stop();
      if (modalClose) modalClose.focus();
      triggerHaptic("double", e);
    });
  });

  if (modalClose) modalClose.addEventListener("click", closeModal);
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
  }
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  // ---------- Quest Filters ----------
  document.querySelectorAll(".quest-filter").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const q = btn.getAttribute("data-quest");
      document.querySelectorAll(".quest-filter").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".quest-card").forEach((card) => {
        const show = q === "all" || card.getAttribute("data-status") === q;
        card.classList.toggle("hidden-card", !show);
        if (show) {
          card.classList.remove("filter-enter");
          void card.offsetWidth;
          card.classList.add("filter-enter");
        }
      });
      triggerHaptic("light", e);
      requestAnimationFrame(updateMetrics);
    });
  });

  // ---------- Cyber-Shrine Omikuji Drawer (BUG FIXED & UPGRADED!) ----------
  const omikujiBtn = document.getElementById("draw-omikuji-btn");
  const copyOmikujiBtn = document.getElementById("copy-omikuji-btn");
  const omikujiSlip = document.getElementById("omikuji-slip");
  const omikujiJp = document.getElementById("omikuji-rank-jp");
  const omikujiEn = document.getElementById("omikuji-rank-en");
  const omikujiText = document.getElementById("omikuji-text");
  const omikujiLucky = document.getElementById("omikuji-lucky");
  const omikujiCount = document.getElementById("omikuji-count");

  const FALLBACK_FORTUNES = [
    { rank: "daikichi", jp: "大吉", en: "GREAT BLESSING", text: "Your code compiles on the first try today, AND you remember that Kanji you only saw once in an anime.", lucky: "Lucky Item: Mechanical Keyboard" },
    { rank: "chukichi", jp: "中吉", en: "MIDDLE BLESSING", text: "A stubborn bug will vanish the moment you take a 10-minute walk. Respect the ma (間).", lucky: "Lucky Item: Matcha Latte" },
    { rank: "shokichi", jp: "小吉", en: "SMALL BLESSING", text: "You will catch a missing semicolon in under 30 seconds. Pure main-character energy.", lucky: "Lucky Item: Clean Git Commit" },
    { rank: "kichi", jp: "吉", en: "BLESSING", text: "Your Tokyo scholarship arc is loading cleanly. Keep shipping builds and reviewing N3 vocab!", lucky: "Lucky Item: Suica Card" },
    { rank: "daikichi", jp: "大吉", en: "MAX BLESSING", text: "A robotics professor in Tokyo just nodded approvingly at your GitHub commit graph.", lucky: "Lucky Item: Carbon Fiber Prop" }
  ];

  function updateOmikujiCounter() {
    if (!omikujiCount) return;
    if (omikujiDraws <= 0) {
      omikujiCount.textContent = "";
      return;
    }
    omikujiCount.textContent =
      currentLang === "ja"
        ? `おみくじ履歴：第 ${omikujiDraws} 回目`
        : `Shrine Draw #${omikujiDraws}`;
  }

  function renderOmikujiSlip(pick, animate = true) {
    if (!omikujiSlip || !pick) return;
    if (omikujiJp) omikujiJp.textContent = pick.jp;
    if (omikujiEn) omikujiEn.textContent = pick.en;
    if (omikujiText) omikujiText.textContent = pick.text;
    if (omikujiLucky) omikujiLucky.textContent = pick.lucky || "";
    omikujiSlip.setAttribute("data-rank", pick.rank || "kichi");
    lastFortuneText = `${pick.jp} (${pick.en}): ${pick.text}`;

    if (animate && !prefersReducedMotion) {
      omikujiSlip.classList.remove("shaking");
      void omikujiSlip.offsetWidth;
      omikujiSlip.classList.add("shaking");
    }
  }

  if (omikujiBtn && omikujiSlip) {
    omikujiBtn.addEventListener("click", (e) => {
      const fortunes = (typeof TRANSLATIONS !== "undefined" && TRANSLATIONS[currentLang]?.omikuji?.fortunes) || FALLBACK_FORTUNES;
      if (!fortunes.length) return;

      // Guarantee a fresh fortune on every click
      let nextIdx = Math.floor(Math.random() * fortunes.length);
      if (fortunes.length > 1 && nextIdx === lastOmikujiIdx) {
        nextIdx = (nextIdx + 1 + Math.floor(Math.random() * (fortunes.length - 1))) % fortunes.length;
      }
      lastOmikujiIdx = nextIdx;
      omikujiDraws += 1;

      renderOmikujiSlip(fortunes[nextIdx], true);
      updateOmikujiCounter();
      if (copyOmikujiBtn) copyOmikujiBtn.hidden = false;
      triggerHaptic("shrine", e);
    });
  }

  if (copyOmikujiBtn) {
    copyOmikujiBtn.addEventListener("click", async (e) => {
      if (!lastFortuneText) return;
      const ok = await copyText(lastFortuneText);
      triggerHaptic("success", e);
      showToast(
        ok
          ? (currentLang === "ja" ? "📋 おみくじ結果をコピーしました！" : "📋 Fortune copied to clipboard!")
          : (currentLang === "ja" ? "コピーできませんでした" : "Could not copy fortune")
      );
    });
  }

  // ---------- Copy Email & Quick Ping ----------
  const copyEmailBtn = document.getElementById("copy-email-btn");
  const emailLink = document.getElementById("email-link");
  if (copyEmailBtn && emailLink) {
    copyEmailBtn.addEventListener("click", async (e) => {
      const email = emailLink.textContent.trim();
      await copyText(email);
      triggerHaptic("success", e);
      showToast(currentLang === "ja" ? "📋 メールアドレスをコピーしました！" : `📋 Copied ${email}!`);
    });
  }

  const pingForm = document.getElementById("ping-form");
  if (pingForm) {
    pingForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = document.getElementById("ping-name")?.value.trim() || "Friend";
      triggerHaptic("success", e);
      showToast(
        currentLang === "ja"
          ? `⚡ ${name}さん、送信ありがとうございます！`
          : `⚡ Signal received from ${name}! Arigatou!`
      );
      pingForm.reset();
    });
  }

  // ---------- Lightweight HiDPI Sakura Canvas (pauses when hidden) ----------
  function initSakura() {
    if (prefersReducedMotion) return;
    const canvas = document.getElementById("sakura-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let rafId = null;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize, { passive: true });

    const petals = Array.from({ length: 16 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 4 + Math.random() * 5,
      speedY: 0.42 + Math.random() * 0.65,
      speedX: -0.28 + Math.random() * 0.56,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.02
    }));

    function draw() {
      ctx.clearRect(0, 0, width, height);
      const isNight = htmlEl.getAttribute("data-theme") === "tokyo";
      ctx.fillStyle = isNight ? "rgba(251, 113, 133, 0.25)" : "rgba(244, 114, 182, 0.30)";

      for (const p of petals) {
        p.y += p.speedY;
        p.x += p.speedX + Math.sin(p.y * 0.01) * 0.32;
        p.rot += p.rotSpeed;

        if (p.y > height + 16) {
          p.y = -16;
          p.x = Math.random() * width;
        }
        if (p.x > width + 16) p.x = -16;
        if (p.x < -16) p.x = width + 16;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      rafId = requestAnimationFrame(draw);
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (!document.hidden && rafId === null) {
        rafId = requestAnimationFrame(draw);
      }
    });

    rafId = requestAnimationFrame(draw);
  }

  // ---------- Init ----------
  function init() {
    setLang(resolveLang());
    updateMetrics();
    initSmoothScroll();
    initActiveNavObserver();
    initReveals();
    initCursor();
    initSakura();
    scheduleScrollVisuals(window.scrollY || 0);
    initEntrance(revealHero);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
