(() => {
  // Clips live at /tv/<channel>-<clip>.mp4, both counted from 1.
  // Raise ?v= here and on the script tag when replacing a clip, or browsers may play the old one.
  const channels = [
    { name: 'The O.C.', clips: 6 },
    { name: 'One Tree Hill', clips: 3 },
    { name: 'Gilmore Girls', clips: 5 }
  ];
  const clips = channels.flatMap(({ name, clips }, channel) =>
    Array.from({ length: clips }, (_, clip) => ({ name, src: `/tv/${channel + 1}-${clip + 1}.mp4?v=3` })));
  const tv = document.querySelector('.tv');
  const video = tv.querySelector('video');
  const noise = tv.querySelector('.tv-static');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let queue = [], current, retry, frame, wobble;

  // Deals every clip once in random order, then reshuffles, never repeating one back to back.
  function nextClip() {
    if (!queue.length) {
      queue = [...clips];
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.random() * (i + 1) | 0;
        [queue[i], queue[j]] = [queue[j], queue[i]];
      }
      if (queue.at(-1) === current) queue.reverse();
    }
    current = queue.pop();
  }

  function advance() {
    nextClip();
    tune();
  }

  function play() {
    video.play().catch(error => {
      // The browser refused sound: carry on muted.
      if (error.name === 'NotAllowedError' && !video.muted) {
        video.muted = true;
        play();
      }
    });
  }

  function tune() {
    clearTimeout(retry);
    video.hidden = true;
    video.src = current.src;
    tv.setAttribute('aria-label', current.name + '. Change channel');
    showStatic();
    play();
  }

  // Covers every change of clip: a quick burst, or longer if the next one is still loading.
  function showStatic() {
    cancelAnimationFrame(frame);
    if (reduced.matches) return;
    const ctx = noise.getContext('2d');
    const pixels = ctx.createImageData(noise.width, noise.height);
    const data = new Uint32Array(pixels.data.buffer);
    const start = performance.now();
    (function burst(now) {
      noise.hidden = now - start >= 250 && !video.hidden;
      if (noise.hidden) return;
      for (let i = 0; i < data.length; i++) {
        data[i] = 0xff000000 | (Math.random() * 210 | 0) * 0x010101;
      }
      ctx.putImageData(pixels, 0, 0);
      frame = requestAnimationFrame(burst);
    })(start);
  }

  function shake() {
    wobble?.cancel();
    if (reduced.matches) return;
    wobble = tv.animate([0, -1.8, 1.2, -0.55, 0.2, 0].map(angle => ({
      transform: 'rotate(' + angle + 'deg)'
    })), { duration: 370, easing: 'ease-out' });
  }

  // The TV starts off. The first click turns it on with sound; later ones change the clip.
  tv.addEventListener('click', () => {
    tv.title = 'Change channel';
    video.muted = false;
    advance();
    shake();
  });
  document.addEventListener('visibilitychange', () => { video.muted = document.hidden; });
  video.addEventListener('loadeddata', () => { video.hidden = false; });
  video.addEventListener('ended', advance);
  video.addEventListener('error', () => { retry = setTimeout(advance, 2000); });
})();
