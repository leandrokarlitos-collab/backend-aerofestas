/* ============================================================
   AERO FESTAS · LANDING PAGE INSTITUCIONAL · INTERATIVIDADE
   ============================================================ */
(() => {
  'use strict';

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouch = matchMedia('(hover: none)').matches;

  /* ---------- 1. SCROLL PROGRESS BAR ---------- */
  const bar = document.querySelector('.scroll-progress');
  let scrollRaf = 0;
  function updateScrollProgress() {
    const h = document.documentElement;
    const scrollable = h.scrollHeight - h.clientHeight;
    const ratio = scrollable > 0 ? Math.min(1, h.scrollTop / scrollable) : 0;
    if (bar) bar.style.transform = `scaleX(${ratio})`;
  }
  window.addEventListener('scroll', () => {
    if (!scrollRaf) {
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateScrollProgress();
      });
    }
  }, { passive: true });
  updateScrollProgress();

  /* ---------- 2. SCROLL REVEAL (IO + STAGGER) ---------- */
  const revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduceMotion) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const el = e.target;
        const parent = el.closest('.reveal-group');
        let delay = 0;
        if (parent) {
          const siblings = [...parent.querySelectorAll('.reveal:not([hidden])')];
          const idx = siblings.indexOf(el);
          delay = Math.max(0, Math.min(idx, 8)) * 65;
        }
        el.style.transitionDelay = `${delay}ms`;
        el.classList.add('is-visible');
        io.unobserve(el);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  /* ---------- 3. STAT COUNTERS ---------- */
  const counters = document.querySelectorAll('[data-counter]');
  if ('IntersectionObserver' in window && !reduceMotion) {
    const cio = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const el = e.target;
        const target = +el.dataset.counter;
        const prefix = el.dataset.prefix || '';
        const suffix = el.dataset.suffix || '';
        const dur = 1200;
        const start = performance.now();
        const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
        function tick(now) {
          const t = Math.min(1, (now - start) / dur);
          el.textContent = `${prefix}${Math.round(target * easeOutCubic(t))}${suffix}`;
          if (t < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        cio.unobserve(el);
      });
    }, { threshold: 0.5 });
    counters.forEach((c) => cio.observe(c));
  } else {
    counters.forEach((c) => {
      const prefix = c.dataset.prefix || '';
      const suffix = c.dataset.suffix || '';
      c.textContent = `${prefix}${c.dataset.counter}${suffix}`;
    });
  }

  /* ---------- 4. HERO PARALLAX ---------- */
  const heroBg = document.querySelector('.hero-bg');
  const floatCards = document.querySelectorAll('.float-card');
  if (heroBg && !reduceMotion) {
    let ticking = false;
    function onParallax() {
      const y = window.scrollY;
      if (y <= 800) {
        heroBg.style.transform = `translate3d(0, ${y * 0.16}px, 0)`;
        floatCards.forEach((card, i) => {
          const factor = 0.04 + i * 0.022;
          card.style.translate = `0 ${y * factor}px`;
        });
      }
      ticking = false;
    }
    window.addEventListener('scroll', () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(onParallax);
      }
    }, { passive: true });
  }

  /* ---------- 5. MAGNETIC BUTTONS (DESKTOP) ---------- */
  if (!isTouch && !reduceMotion) {
    const magnets = document.querySelectorAll('.btn-magnetic');
    magnets.forEach((btn) => {
      btn.addEventListener('mousemove', (e) => {
        const r = btn.getBoundingClientRect();
        const x = e.clientX - r.left - r.width / 2;
        const y = e.clientY - r.top - r.height / 2;
        btn.style.transform = `translate(${x * 0.16}px, ${y * 0.25}px)`;
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.transform = '';
      });
    });
  }

  /* ---------- 6. STICKY MOBILE CTA ---------- */
  const stickyCta = document.querySelector('.sticky-mobile-cta');
  const hero = document.querySelector('.hero');
  if (stickyCta && hero && 'IntersectionObserver' in window) {
    const sio = new IntersectionObserver(
      ([entry]) => stickyCta.classList.toggle('is-visible', !entry.isIntersecting),
      { threshold: 0, rootMargin: '-25% 0px 0px 0px' }
    );
    sio.observe(hero);
  }

  /* ---------- 7. CATALOG CATEGORY FILTER ---------- */
  const filterBtns = [...document.querySelectorAll('[data-filter]')];
  const allToyCards = [...document.querySelectorAll('#toyGrid .toy-card')];

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.filter;
      filterBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      let visibleIndex = 0;
      allToyCards.forEach((card) => {
        const cardCats = (card.dataset.cat || '').split(/\s+/);
        const match = cat === 'todos' || cardCats.includes(cat);
        if (match) {
          card.removeAttribute('hidden');
          card.classList.add('is-visible');
          visibleIndex++;
          const numBadge = card.querySelector('.toy-num');
          if (numBadge && !numBadge.dataset.fixed) {
            numBadge.textContent = String(visibleIndex).padStart(2, '0');
          }
        } else {
          card.setAttribute('hidden', '');
        }
      });
      updateScrollProgress();
    });
  });

  /* ---------- 8. LIGHTBOX (GALERIA EM TELA CHEIA) ---------- */
  const dlg = document.getElementById('lightbox');
  const track = document.getElementById('lbTrack');
  const counter = document.getElementById('lbCounter');
  const titleEl = document.getElementById('lbTitle');
  const btnPrev = dlg && dlg.querySelector('.lb-prev');
  const btnNext = dlg && dlg.querySelector('.lb-next');
  const btnClose = dlg && dlg.querySelector('.lb-close');

  const zoomables = [...document.querySelectorAll('[data-lightbox-item]')];
  const slides = zoomables.map((item, index) => {
    const img = item.querySelector('img');
    const titleAttr = item.dataset.lightboxTitle;
    const titleNode = item.querySelector('.toy-name, h3');
    const title = titleAttr || (titleNode ? titleNode.textContent.trim().replace(/\s+/g, ' ') : 'Aero Festas');
    const src = img ? img.getAttribute('src') : '';
    const sourceEl = img && img.parentElement ? img.parentElement.querySelector('source') : null;
    const srcset = sourceEl ? sourceEl.getAttribute('srcset') : '';
    item.dataset.lbIndex = String(index);
    return { index, src, srcset, title };
  });

  let current = 0;

  function buildLightboxSlides() {
    if (!track) return;
    track.innerHTML = '';
    slides.forEach((s) => {
      const slide = document.createElement('div');
      slide.className = 'lb-slide';
      const pic = document.createElement('picture');
      if (s.srcset) {
        const source = document.createElement('source');
        source.type = 'image/webp';
        source.srcset = s.srcset.replace(/-400\.webp/g, '-1200.webp').replace(/-800\.webp/g, '-1200.webp');
        pic.appendChild(source);
      }
      const im = document.createElement('img');
      im.src = s.src.replace(/-800\.webp/g, '-1200.webp');
      im.alt = s.title;
      im.loading = 'lazy';
      im.decoding = 'async';
      pic.appendChild(im);
      slide.appendChild(pic);
      track.appendChild(slide);
    });
  }

  function goTo(i, animate = true) {
    if (!track || !slides.length) return;
    current = (i + slides.length) % slides.length;
    track.style.transition = animate ? '' : 'none';
    track.style.transform = `translateX(${-current * 100}%)`;
    if (counter) counter.textContent = `${current + 1} / ${slides.length}`;
    if (titleEl) titleEl.textContent = slides[current].title;
    [-1, 1].forEach((d) => {
      const ni = (current + d + slides.length) % slides.length;
      const im = new Image();
      im.src = slides[ni].src.replace(/-800\.webp/g, '-1200.webp');
    });
  }

  function openLightbox(idx) {
    if (!dlg) return;
    if (track && !track.children.length) buildLightboxSlides();
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    document.body.style.overflow = 'hidden';
    goTo(idx, false);
  }

  function closeLightbox() {
    if (!dlg) return;
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
    document.body.style.overflow = '';
  }

  zoomables.forEach((item) => {
    const idx = +item.dataset.lbIndex;
    const mediaArea = item.querySelector('.toy-img, .flagship-media, .ice-media');
    const zoomBtn = item.querySelector('.toy-zoom');
    if (mediaArea) {
      mediaArea.addEventListener('click', (e) => {
        if (e.target.closest('a, .toy-ask-btn')) return;
        openLightbox(idx);
      });
    }
    if (zoomBtn) {
      zoomBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openLightbox(idx);
      });
    }
  });

  if (btnPrev) btnPrev.addEventListener('click', () => goTo(current - 1));
  if (btnNext) btnNext.addEventListener('click', () => goTo(current + 1));
  if (btnClose) btnClose.addEventListener('click', closeLightbox);

  if (dlg) {
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') goTo(current - 1);
      else if (e.key === 'ArrowRight') goTo(current + 1);
      else if (e.key === 'Escape') closeLightbox();
    });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) closeLightbox();
    });
  }

  if (track) {
    let startX = 0, startY = 0, dx = 0, dragging = false, locked = false;
    track.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dx = 0;
      dragging = true;
      locked = false;
      track.style.transition = 'none';
    }, { passive: true });

    track.addEventListener('touchmove', (e) => {
      if (!dragging) return;
      const x = e.touches[0].clientX;
      const y = e.touches[0].clientY;
      dx = x - startX;
      const dy = y - startY;
      if (!locked) {
        if (Math.abs(dy) > Math.abs(dx)) { dragging = false; return; }
        locked = true;
      }
      const pct = (dx / window.innerWidth) * 100;
      track.style.transform = `translateX(calc(${-current * 100}% + ${pct}%))`;
    }, { passive: true });

    track.addEventListener('touchend', () => {
      if (!dragging) return;
      dragging = false;
      track.style.transition = '';
      if (Math.abs(dx) > 50) goTo(current + (dx < 0 ? 1 : -1));
      else goTo(current);
    });
  }

  /* ---------- 9. FOOTER YEAR, PWA MANIFEST & TEAM SESSION HINT ---------- */
  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const manifestLink = document.createElement('link');
    manifestLink.rel = 'manifest';
    manifestLink.href = 'manifest.json';
    document.head.appendChild(manifestLink);
  }

  try {
    const hasToken = Boolean(localStorage.getItem('authToken'));
    if (hasToken) {
      document.querySelectorAll('.js-team-link').forEach((link) => {
        link.setAttribute('href', 'Dashboard.html');
        const label = link.querySelector('span');
        if (label) label.textContent = 'Painel da Equipe';
      });
    }
  } catch (e) {
    /* ignore storage errors */
  }
})();
