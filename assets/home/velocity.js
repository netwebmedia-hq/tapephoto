/* tapephoto.com homepage hero "Velocity" (2026-12-09): the film loop plays full screen and
   Carlos's photos whoosh across it. The horizontal motion blur follows the slide's speed
   (an SVG feGaussianBlur with x-only deviation). Reduced motion: one still photo, no film.
   CSP-safe: external file, styles only through the CSSOM. */
(function () {
  var hero = document.getElementById('fr-01');
  if (!hero || !hero.classList.contains('vel')) return;
  var es = (document.documentElement.lang || 'es').toLowerCase().indexOf('es') === 0;
  var P = [
    ['isde-chile-enduro', '15', 'ISDE Chile'],
    ['wrc-rally-chile-2019', '01', 'WRC Rally Chile 2019'],
    ['rally-raid-atacama', '31', es ? 'Rally Raid · Atacama' : 'Rally Raid · Atacama'],
    ['indycar-long-beach-2018', '04', 'Long Beach 2018'],
    ['aerial-drone', '03', es ? 'Aérea · La Serena' : 'Aerial · La Serena'],
    ['andes-glaciers', '07', es ? 'Los Andes' : 'The Andes'],
    ['las-vegas-nights', '12', 'Las Vegas'],
    ['coast-travel-wildlife', '43', 'La Serena']
  ].map(function (p) { return { src: '/galleries/img/' + p[0] + '/' + p[0] + '-' + p[1] + '.jpg', t: p[2] }; });

  var slide = hero.querySelector('.vel__slide'), cap = hero.querySelector('.vel__cap'),
      blur = document.getElementById('vel-mbb'), film = hero.querySelector('.vel__film'),
      bar = document.querySelector('.bar');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var D = 3600, i = 0, t0 = 0, running = false, raf = 0, timer = 0;

  function show(p) { slide.style.backgroundImage = 'url(' + p.src + ')'; cap.textContent = p.t; }

  // Header: transparent over the hero, white once the hero has scrolled away.
  if (bar && 'IntersectionObserver' in window) {
    new IntersectionObserver(function (e) { bar.classList.toggle('bar--solid', !e[0].isIntersecting); },
      { rootMargin: '-64px 0px 0px 0px' }).observe(hero);
  }

  if (reduce) { show(P[0]); slide.classList.add('is-still'); return; }

  // The film only on wide screens with data to spare; phones keep the poster frame.
  var conn = navigator.connection || {};
  if (film && window.innerWidth > 860 && !conn.saveData) {
    film.src = '/assets/home/film/film-loop.mp4';
    var play = function () { var r = film.play(); if (r && r.catch) r.catch(function () {}); };
    play(); document.addEventListener('visibilitychange', function () { if (!document.hidden && running) play(); });
  }

  var cache = {};
  function preload(p) { if (!cache[p.src]) { cache[p.src] = new Image(); cache[p.src].src = p.src; } }

  function next() {
    var p = P[i++ % P.length]; show(p); preload(P[i % P.length]);
    slide.classList.remove('in'); void slide.offsetWidth; slide.classList.add('in'); t0 = performance.now();
  }
  function frame(now) {
    var k = (now - t0) / D, v = 0;
    if (k < 0.3) v = 90 * (1 - k / 0.3); else if (k > 0.8) v = 120 * Math.min(1, (k - 0.8) / 0.2);
    blur.setAttribute('stdDeviation', v.toFixed(1) + ' 0');
    raf = requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; next(); timer = setInterval(next, D + 200); raf = requestAnimationFrame(frame); if (film && film.src) film.play().catch(function () {}); }
  function stop() { running = false; clearInterval(timer); cancelAnimationFrame(raf); if (film) film.pause(); }

  preload(P[0]);
  // Only animate while the hero is on screen.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (e) { e[0].isIntersecting ? start() : stop(); }).observe(hero);
  } else start();
})();
