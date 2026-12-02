/* The game. Whoever writes "shi" on the message board gets a visit from an
   old friend: right after they post, and on every visit after, until they
   leave a real message. The Worker marks the address a shi came from
   (worker/src/index.js, /game); the browser that posted keeps its own mark
   here too, since an address can change.

   ?jigsaw previews it anywhere, without marking anything. Browsers marked
   with ?me (visit.js) never see it otherwise. */
(() => {
  const API = 'https://guestbook.ds2dev.workers.dev/game';
  const params = new URLSearchParams(location.search);
  const preview = params.has('jigsaw');
  const store = {
    get(k, s = localStorage) { try { return s.getItem(k); } catch { return null; } },
    set(k, v, s = localStorage) { try { s.setItem(k, v); } catch {} },
    drop(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const MARK = 'mb95:game';
  const mine = store.get('notCounted') === '1';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const did = (what) => dispatchEvent(new CustomEvent('site:did', { detail: what }));

  const css = document.createElement('style');
  css.textContent = `
  .jig { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; padding: 32px 16px; background: #000; color: #e8e4da;
    font-family: 'Courier New', Courier, monospace; font-size: 16px; line-height: 1.6; opacity: 0; transition: opacity 1.2s ease; }
  .jig.is-on { opacity: 1; }
  .jig-text { width: min(560px, 100%); margin: 0; white-space: pre-wrap; }
  .jig-text p { margin: 0 0 1em; min-height: 1.6em; }
  .jig-text .red { color: #c1121f; }
  .jig-text .cursor { display: inline-block; width: .6em; height: 1.1em; margin-left: 2px; vertical-align: -0.2em; background: currentColor; animation: jig-blink 1s steps(1) infinite; }
  @keyframes jig-blink { 50% { opacity: 0; } }
  .jig-choices { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 1.4em; opacity: 0; transition: opacity .8s ease; }
  .jig-choices.is-on { opacity: 1; }
  .jig button { padding: 8px 14px; border: 1px solid #e8e4da; border-radius: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
  .jig button:hover, .jig button:focus-visible { background: #e8e4da; color: #000; outline: none; }
  .jig button.red { border-color: #c1121f; color: #c1121f; }
  .jig button.red:hover, .jig button.red:focus-visible { background: #c1121f; color: #000; }
  .jig-toast { position: fixed; left: 50%; bottom: 24px; z-index: 10000; transform: translateX(-50%); padding: 8px 14px; background: #000; color: #e8e4da;
    font-family: 'Courier New', Courier, monospace; font-size: 14px; opacity: 0; transition: opacity .8s ease; pointer-events: none; }
  .jig-toast.is-on { opacity: 1; }`;
  document.head.appendChild(css);

  // a click or a key while it types skips to the end of the tape
  let skip = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, reduced || skip ? 0 : ms));
  let playing = false;

  async function play(who = {}) {
    if (playing) return;
    playing = true;
    skip = false;
    did('saw the game');
    const lines = [
      ['Hello, guest.'],
      who.city || who.device ? ["You don't know me, but I know you. " + [who.city, who.device].filter(Boolean).join('. ') + '.'] : null,
      ['You were given a place to say anything, and you spent it on three letters.'],
      ['I want to play a game.', 'red'],
      ['Leave one real message, and you walk free. Write "shi" again, and we play again.'],
      ['Live or die. Make your choice.', 'red'],
    ].filter(Boolean);

    const el = document.createElement('div');
    el.className = 'jig';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'A message for you');
    const text = document.createElement('div');
    text.className = 'jig-text';
    el.appendChild(text);
    document.body.appendChild(el);
    el.addEventListener('click', () => { skip = true; });
    requestAnimationFrame(() => el.classList.add('is-on'));
    const hurry = () => { skip = true; };
    addEventListener('keydown', hurry, true);
    await sleep(1400);

    const cursor = document.createElement('span');
    cursor.className = 'cursor';
    for (const [line, tone] of lines) {
      const p = document.createElement('p');
      if (tone) p.className = tone;
      text.appendChild(p);
      p.appendChild(cursor);
      if (reduced) { p.insertBefore(document.createTextNode(line), cursor); continue; }
      const t = document.createTextNode('');
      p.insertBefore(t, cursor);
      for (const ch of line) {
        t.data += ch;
        await sleep(/[.,]/.test(ch) ? 180 : 22 + Math.random() * 25);
      }
      await sleep(650);
    }

    const choices = document.createElement('div');
    choices.className = 'jig-choices';
    const live = document.createElement('button');
    live.className = 'red';
    live.textContent = 'Leave a real message';
    const die = document.createElement('button');
    die.textContent = 'Walk away';
    choices.append(live, die);
    text.appendChild(choices);
    requestAnimationFrame(() => choices.classList.add('is-on'));
    live.focus({ preventScroll: true });

    const end = (choice) => {
      did('game: ' + choice);
      removeEventListener('keydown', esc, true);
      el.classList.remove('is-on');
      setTimeout(() => { el.remove(); playing = false; }, 1200);
      if (choice === 'live') setTimeout(() => dispatchEvent(new Event('game:board')), 600);
    };
    const esc = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); end('walked away'); } };
    removeEventListener('keydown', hurry, true);
    addEventListener('keydown', esc, true);
    live.addEventListener('click', () => end('live'));
    die.addEventListener('click', () => end('walked away'));
  }

  function toast(words) {
    const t = document.createElement('div');
    t.className = 'jig-toast';
    t.textContent = words;
    document.body.appendChild(t);
    requestAnimationFrame(() => t.classList.add('is-on'));
    setTimeout(() => { t.classList.remove('is-on'); setTimeout(() => t.remove(), 900); }, 3500);
  }

  async function who() {
    try {
      const r = await fetch(API, { cache: 'no-store' });
      return r.ok ? await r.json() : {};
    } catch { return {}; }
  }

  /* From the board: a shi just went up, or a real message set them free. */
  addEventListener('board:game', async () => {
    if (mine && !preview) return;
    store.set(MARK, '1');
    const w = await who();
    setTimeout(() => play(w), 900);
  });
  addEventListener('board:free', () => {
    if (!store.get(MARK) && !playing) return;
    store.drop(MARK);
    toast('Game over. You live.');
  });

  /* Once per visit, after the space has finished its intro. */
  const start = async () => {
    if (preview) return play({ city: 'Somewhere', device: 'Some browser' });
    if (mine || location.hostname !== 'dantesmith.studio') return;
    if (store.get('jig:seen', sessionStorage)) return;
    const w = await who();
    if (!w.game && !store.get(MARK)) return;
    store.set('jig:seen', '1', sessionStorage);
    play(w);
  };
  let started = false;
  const go = () => { if (!started) { started = true; setTimeout(start, 1200); } };
  addEventListener('space:live', go);
  // pages without the space, or a space that never says so
  setTimeout(go, document.querySelector('.space') ? 12000 : 500);
})();
