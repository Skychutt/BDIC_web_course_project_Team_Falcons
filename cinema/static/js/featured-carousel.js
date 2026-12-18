// Local presentation state only. Routing owns and disposes each carousel instance.
// 首页轮播只绑定在当前页面内，离开页面时由外层调用清理函数。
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
  // 鼠标悬停、键盘焦点在轮播内或标签页不可见时暂停自动切换。
  function schedule() {
    // 每次重新安排轮播都先撤销上一个计时器，避免快速切换时同时触发多次翻页。
    cancel(timer);
    // 只有存在多张卡片且页面可见才自动播放，鼠标停留和键盘聚焦期间也暂停。
    if (!stopped && slides.length > 1 && !paused && !hovered && !focused && !doc.hidden) {
      timer = later(() => show(current + 1), interval);
    }
  }
  // 按循环顺序选择当前影片，同时更新幻灯片和对应的导航状态。
  function show(index) {
    if (stopped) return;
    // 加上总张数后再取余，从第一张往前会回到最后一张，从末张往后回到第一张。
    current = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => {
      const active = i === current;
      slide.classList.toggle('is-active', active);
      slide.setAttribute('aria-hidden', String(!active));
      // inert 让非当前幻灯片里的链接退出键盘交互，避免焦点移动到看不见的位置。
      slide.inert = !active;
    });
    schedule();
  }
  // 同步播放按钮和读屏提示，避免自动轮播持续打断读屏。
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
  // 检查焦点的去向。在轮播内部从一个按钮移到另一个按钮时仍保持暂停。
  const blur = event => { focused = carousel.contains(event.relatedTarget); syncPause(); };
  const visibility = () => schedule();
  const preference = () => { paused = motion.matches; syncPause(); };
  const handlers = { click, mouseenter: enter, mouseleave: leave, focusin: focus, focusout: blur };
  Object.entries(handlers).forEach(([type, handler]) => carousel.addEventListener(type, handler));
  doc.addEventListener('visibilitychange', visibility);
  motion.addEventListener('change', preference);
  syncPause();
  return () => {
    // 停止定时器并解绑监听，页面重新挂载后只留下新实例接收事件。
    stopped = true;
    cancel(timer);
    Object.entries(handlers).forEach(([type, handler]) => carousel.removeEventListener(type, handler));
    doc.removeEventListener('visibilitychange', visibility);
    motion.removeEventListener('change', preference);
  };
}
