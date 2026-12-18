// Local presentation state only. Routing owns and disposes each carousel instance.
// Bind the home page carousel to this page only. The caller runs the cleanup function when the user leaves.
export function bindFeaturedCarousel(root, {
  interval = 6000, doc = document, motion = window.matchMedia('(prefers-reduced-motion: reduce)'),
  later = setTimeout, cancel = clearTimeout,
} = {}) {
  const carousel = root.querySelector('[data-featured-carousel]');
  if (!carousel) return;
  const slides = [...carousel.querySelectorAll('[data-featured-slide]')];
  if (slides.length < 2) return;
  const stage = carousel.querySelector('[data-featured-stage]');
  let current = Math.max(0, slides.indexOf(carousel.querySelector('[data-featured-slide].is-active')));
  let timer, stopped = false, hovered = false, focused = false;
  let paused = motion.matches;
  // Pause autoplay on hover, while focus is inside the carousel or when the tab is hidden.
  function schedule() {
    // Cancel the previous timer before scheduling another so rapid navigation cannot trigger multiple advances.
    cancel(timer);
    // Autoplay requires multiple slides and a visible page. Hovering or focusing within the carousel pauses it.
    if (!stopped && slides.length > 1 && !paused && !hovered && !focused && !doc.hidden) {
      timer = later(() => show(current + 1), interval);
    }
  }
  // Cycle through the films and update the slides and navigation state together.
  function show(index) {
    if (stopped) return;
    // Add the slide count before taking the remainder so navigation wraps in both directions.
    current = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => {
      const active = i === current;
      slide.classList.toggle('is-active', active);
      slide.setAttribute('aria-hidden', String(!active));
      // Mark inactive slides as inert to keep keyboard focus off hidden links.
      slide.inert = !active;
    });
    schedule();
  }
  // Keep the playback button and live region in sync so autoplay does not repeatedly interrupt screen readers.
  function syncPause() {
    stage.setAttribute('aria-live', paused || focused || hovered ? 'polite' : 'off');
    const toggle = carousel.querySelector('[data-featured-action="pause"], [data-featured-action="play"]');
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(paused));
      toggle.dataset.featuredAction = paused ? 'play' : 'pause';
      toggle.setAttribute('aria-label', paused ? toggle.dataset.playLabel || 'Play featured films' : toggle.dataset.pauseLabel || 'Pause featured films');
      if (toggle.dataset.pauseText && toggle.dataset.playText) {
        toggle.textContent = paused ? toggle.dataset.playText : toggle.dataset.pauseText;
      }
    }
    schedule();
  }
  function click(event) {
    const button = event.target.closest('button');
    if (!button || !carousel.contains(button)) return;
    if (button.dataset.featuredAction === 'prev') show(current - 1);
    else if (button.dataset.featuredAction === 'next') show(current + 1);
    else if (button.dataset.featuredAction === 'pause') { paused = true; syncPause(); }
    else if (button.dataset.featuredAction === 'play') { paused = false; syncPause(); }
  }
  const enter = () => { hovered = true; syncPause(); };
  const leave = () => { hovered = false; syncPause(); };
  const focus = () => { focused = true; syncPause(); };
  // Check where focus is moving. Keep autoplay paused when focus moves between carousel buttons.
  const blur = event => { focused = carousel.contains(event.relatedTarget); syncPause(); };
  const visibility = () => schedule();
  const preference = () => { paused = motion.matches; syncPause(); };
  const handlers = { click, mouseenter: enter, mouseleave: leave, focusin: focus, focusout: blur };
  Object.entries(handlers).forEach(([type, handler]) => carousel.addEventListener(type, handler));
  doc.addEventListener('visibilitychange', visibility);
  motion.addEventListener('change', preference);
  syncPause();
  return () => {
    // Cancel the timer and remove listeners so only the new instance handles events after a remount.
    stopped = true;
    cancel(timer);
    Object.entries(handlers).forEach(([type, handler]) => carousel.removeEventListener(type, handler));
    doc.removeEventListener('visibilitychange', visibility);
    motion.removeEventListener('change', preference);
  };
}
