// The last five songs I played, as a cover flow: drag sideways to run through
// them. The now-playing Worker (~/now-playing) remembers them from my Spotify
// app.
(() => {
  const ENDPOINT = 'https://now-playing.ds2dev.workers.dev/recent';
  const EVERY = 10000;
  const FULL = 5; // with this many, the row goes round instead of ending
  // In covers: how far the first one sits from the middle, and each one after.
  const FIRST = 0.62;
  const REST = 0.3;
  const TURN = 62; // degrees the side covers face away
  const BACK = 0.45; // how far behind the front one they stand
  // The spring that settles the row: a touch under critical, so it lands
  // with a little life and no wobble.
  const PULL = 150;
  const DRAG = 21;
  // And a gentler one, for when a new song brings itself to the front.
  const ARRIVE = [40, 12];

  const root = document.querySelector('.songs');
  const flow = root.querySelector('.songs-flow');
  const row = flow.querySelector('.songs-row');
  const title = root.querySelector('.songs-title');
  const artist = root.querySelector('.songs-artist');
  const when = root.querySelector('.songs-when');
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let songs = [];
  let at = 0; // where the row is, in songs; between two while it moves
  let goal = 0;
  let speed = 0; // songs a second
  let frame = 0;
  let held = null; // the drag under way
  let checking = false;
  const cards = new Map(); // by song link, so a cover isn't loaded twice

  const clamp = (n, low, high) => Math.min(Math.max(n, low), high);
  const round = () => songs.length >= FULL;
  const index = () => ((Math.round(at) % songs.length) + songs.length) % songs.length;
  const inRow = (n) => (round() ? n : clamp(n, 0, songs.length - 1));

  function ago(iso) {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.round(hours / 24);
    return days === 1 ? 'Yesterday' : `${days} days ago`;
  }

  // Fades something in, or out with `to` as 0.
  function fade(piece, from, ms, to) {
    if (still.matches) return null;
    const frames = [{ opacity: from, offset: 0 }];
    if (to !== undefined) frames.push({ opacity: to, offset: 1 });
    return piece.animate(frames, { duration: ms, easing: 'ease', fill: to === undefined ? 'none' : 'forwards' });
  }

  function place() {
    const n = songs.length;
    songs.forEach((song, i) => {
      let d = i - at;
      if (round()) d -= n * Math.round(d / n);
      const past = Math.max(Math.abs(d) - 1, 0) * Math.sign(d);
      // Eased, so a cover sweeps out of the middle early and clears the next
      // one coming in, then settles against the side.
      const near = Math.sin(clamp(d, -1, 1) * Math.PI / 2);
      const x = near * FIRST + past * REST;
      const z = -Math.abs(near) * BACK - Math.abs(past) * 0.08;
      const card = cards.get(song.url);
      const { style } = card;
      card.spot = d;
      style.transform = `translate3d(calc(var(--cover) * ${x.toFixed(4)}), 0, calc(var(--cover) * ${z.toFixed(4)})) rotateY(${(-near * TURN).toFixed(2)}deg)`;
      // Going round, a cover leaves one end and joins the other unseen.
      style.opacity = round() ? clamp((n / 2 - Math.abs(d)) * 2, 0, 1) : 1;
    });
    label();
  }

  function label() {
    const song = songs[index()];
    const time = song.playing ? 'Now playing' : ago(song.playedAt);
    if (title.href !== song.url && title.href) fade(title.parentElement, 0, 300);
    if (title.textContent !== song.track) title.textContent = song.track;
    if (title.href !== song.url) title.href = song.url;
    if (artist.textContent !== (song.artist || '')) artist.textContent = song.artist || '';
    if (when.textContent !== time) when.textContent = time;
  }

  function glide(to, [pull, drag] = [PULL, DRAG]) {
    goal = inRow(to);
    cancelAnimationFrame(frame);
    if (still.matches) { at = goal; speed = 0; place(); return; }
    let last = performance.now();
    const step = (now) => {
      // Small fixed steps, so it moves the same on a 60 and a 120Hz screen.
      for (let left = clamp((now - last) / 1000, 0, 0.05); left > 0; left -= 0.004) {
        const dt = Math.min(left, 0.004);
        speed += ((goal - at) * pull - speed * drag) * dt;
        at += speed * dt;
      }
      last = now;
      if (Math.abs(goal - at) < 0.001 && Math.abs(speed) < 0.01) { at = goal; speed = 0; }
      else frame = requestAnimationFrame(step);
      place();
    };
    frame = requestAnimationFrame(step);
  }

  function makeCard(song) {
    const card = document.createElement('span');
    card.className = 'songs-card';
    if (!song.art) return card;
    const cover = new Image();
    cover.alt = '';
    cover.draggable = false;
    // Spotify's 300px copy is plenty at this size; the full one stands by.
    cover.onerror = () => {
      if (cover.src === song.art) cover.remove();
      else cover.src = song.art;
    };
    cover.src = song.art.replace('/ab67616d0000b273', '/ab67616d00001e02');
    card.append(cover);
    return card;
  }

  // Makes any covers it doesn't have yet, and waits for them to load, though
  // not forever.
  function prepare(latest) {
    const covers = [];
    for (const song of latest) {
      if (cards.has(song.url)) continue;
      const card = makeCard(song);
      cards.set(song.url, card);
      const cover = card.querySelector('img');
      if (cover) covers.push(cover.decode().catch(() => {}));
    }
    return Promise.race([Promise.all(covers), new Promise((done) => setTimeout(done, 3000))]);
  }

  function update(latest) {
    const first = !songs.length;
    const same = latest.length === songs.length && latest.every((song, i) => song.url === songs[i].url);
    const was = first ? 0 : index();
    const shown = first ? null : songs[was].url;
    const arrived = !first && latest[0].playing && latest[0].url !== songs[0].url;
    songs = latest;

    if (!same) {
      // Stay on the cover that was showing, wherever it is in the list now.
      const now = songs.findIndex((song) => song.url === shown);
      at = (now < 0 ? Math.min(was, songs.length - 1) : now) + (at - Math.round(at));
      for (const [url, card] of cards) {
        if (songs.some((song) => song.url === url)) continue;
        cards.delete(url);
        const out = card.isConnected && fade(card, card.style.opacity, 400, 0);
        if (out) out.onfinish = () => card.remove();
        else card.remove();
      }
    }
    const spots = new Map(songs.map((song) => [song.url, cards.get(song.url).spot]));
    for (const song of songs) {
      const card = cards.get(song.url);
      if (!card.isConnected) row.append(card);
    }
    place();
    root.hidden = false;
    root.classList.add('ready');
    if (first || same) return;

    // A cover that's new, or now sits somewhere else, fades in where it is.
    for (const song of songs) {
      const card = cards.get(song.url);
      const before = spots.get(song.url);
      if (before === undefined || Math.abs(card.spot - before) > 0.5) fade(card, 0, 600);
    }
    // Then the row goes to a song that just came on, the short way round.
    const newest = round() && at > songs.length / 2 ? songs.length : 0;
    glide(arrived || was === 0 ? newest : Math.round(at), ARRIVE);
  }

  async function check() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const response = await fetch(ENDPOINT, { cache: 'no-store' });
      if (!response.ok) throw new Error(response.status);
      const { songs: latest } = await response.json();
      if (latest.length) {
        await prepare(latest);
        // Not under someone's hand; the next check will do.
        if (!held) update(latest);
      }
    } catch {} finally {
      checking = false;
    }
    if (!songs.length) root.hidden = true;
  }

  flow.addEventListener('pointerdown', (e) => {
    if (held || e.button !== 0 || !songs.length) return;
    cancelAnimationFrame(frame);
    speed = 0;
    held = { id: e.pointerId, x: e.clientX, from: at, lastX: e.clientX, time: e.timeStamp };
    flow.setPointerCapture(e.pointerId);
    flow.classList.add('held');
  });
  flow.addEventListener('pointermove', (e) => {
    if (held?.id !== e.pointerId) return;
    const width = flow.offsetHeight * FIRST; // of dragging, to move one song
    const gap = e.timeStamp - held.time;
    if (gap > 0) speed = speed * 0.4 + (held.lastX - e.clientX) / width / gap * 1000 * 0.6;
    held.lastX = e.clientX;
    held.time = e.timeStamp;
    at = held.from + (held.x - e.clientX) / width;
    // Past the end of a short row, it gives a little and no more.
    const end = inRow(at);
    at = end + (at - end) * 0.25;
    place();
  });
  function letGo(e) {
    if (held?.id !== e.pointerId) return;
    // A flick carries on at the speed it had; a pause before letting go stops it.
    speed = e.type === 'pointerup' && e.timeStamp - held.time < 80 ? clamp(speed, -14, 14) : 0;
    held = null;
    flow.classList.remove('held');
    glide(Math.round(at + speed * 0.14));
  }
  flow.addEventListener('pointerup', letGo);
  flow.addEventListener('pointercancel', letGo);

  function move(by) {
    glide(Math.round(goal) + by);
  }
  // Covers are dragged, not clicked, but Enter, Space and screen readers
  // arrive as a click with no detail.
  flow.addEventListener('click', (e) => {
    if (e.detail || !songs.length) return;
    if (!round() && goal >= songs.length - 1) move(-goal);
    else move(1);
  });
  flow.addEventListener('keydown', (e) => {
    if (!songs.length || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    move(e.key === 'ArrowRight' ? 1 : -1);
  });

  document.addEventListener('visibilitychange', check);
  setInterval(check, EVERY);
  check();
})();
