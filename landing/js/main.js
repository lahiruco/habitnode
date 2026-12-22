{
  /* Set this to a URL that accepts POST {"email": "..."} to start collecting sign-ups. */
  const WAITLIST_ENDPOINT = '';

  const $ = id => document.getElementById(id);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const HABITS = {
    water: { name: 'Drink water', c: 'var(--blue)' },
    room:  { name: 'Clean room',  c: 'var(--green)' },
    work:  { name: 'Deep work',   c: 'var(--red)' },
    gym:   { name: 'Workout',     c: 'var(--yellow)' },
  };
  // The logo, as lights. The last two are off.
  const L = { b: '#2f6bff', y: '#f2b705', r: '#e5494d', g: '#30a36c' };
  const LOGO = [...'bbybrybygrybrgoo'].map(k => L[k]);

  /* ---------- the device ---------- */
  function Device(el, onPress) {
    el.innerHTML = '<div class="glass" aria-hidden="true">' +
      Array.from({ length: 16 }, (_, i) => `<i class="led" style="--i:${i}"></i>`).join('') +
      '</div><div class="edge">' +
      ['Left', 'Middle', 'Right'].map(s => `<button type="button" aria-label="${s} button, mark this block done"></button>`).join('') + '</div>';
    const leds = [...el.querySelectorAll('.led')];
    el.querySelectorAll('button').forEach(b => b.addEventListener('click', onPress));
    return {
      // light: index -> {b: brightness 0..1, l: own color}
      show(color, light = () => ({})) {
        el.style.setProperty('--c', color);
        leds.forEach((led, i) => {
          const { b = 1, l } = light(i);
          led.classList.toggle('off', b === 0);
          led.style.setProperty('--b', b);
          l ? led.style.setProperty('--l', l) : led.style.removeProperty('--l');
        });
      },
    };
  }
  const logo = i => (LOGO[i] ? { l: LOGO[i] } : { b: 0 });
  const dim = () => ({ b: .3 });

  /* ---------- hero: runs through the habits once, then waits for a press ---------- */
  {
    const order = ['water', 'gym', 'work', 'room'];
    let at = -1, timer;
    const say = t => { $('hero-now').textContent = t; };
    const next = () => { at = (at + 1) % order.length; const h = HABITS[order[at]]; hero.show(h.c); say(`Now, ${h.name.toLowerCase()}`); };
    const hero = Device($('hero-node'), () => {
      clearTimeout(timer);
      if (at < 0) return next();
      const h = HABITS[order[at]];
      hero.show(h.c, dim);
      say(`${h.name}, done`);
      timer = setTimeout(next, 1100);
    });
    const rest = () => { at = -1; hero.show('var(--brand)', logo); say('Press a button'); };
    if (still) rest();
    else {
      hero.show('var(--brand)', () => ({ b: 0 }));
      timer = setTimeout(() => {
        hero.show('var(--brand)', logo);
        const tour = () => { if (at === order.length - 1) return rest(); next(); timer = setTimeout(tour, 2200); };
        timer = setTimeout(tour, 1900);
      }, 350);
    }
  }

  /* ---------- a day you can scrub through ---------- */
  {
    const day = [
      { h: 'water', from: 450, to: 480 },
      { h: 'room',  from: 480, to: 510 },
      { h: 'work',  from: 510, to: 600 },
      { h: 'gym',   from: 600, to: 660 },
    ];
    const start = 450, end = 660, range = $('day-range');
    const clock = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    range.max = end - 5;
    $('day-blocks').innerHTML = day.map(b => `<i style="flex:${b.to - b.from} 1 0"></i>`).join('');
    $('day-ticks').innerHTML = day.map(b => `<span style="left:${(b.from - start) / (end - start) * 100}%">${clock(b.from)}</span>`).join('');
    const bars = [...$('day-blocks').children];
    const current = () => day.findIndex(b => +range.value < b.to);
    let wait;
    const draw = () => {
      const i = current(), b = day[i], h = HABITS[b.h];
      $('day').style.setProperty('--hue', h.c);
      device.show(h.c, b.done ? dim : undefined);
      $('day-time').textContent = clock(+range.value);
      $('day-habit').textContent = h.name;
      $('day-state').textContent = b.done ? 'Done' : `${clock(b.from)} to ${clock(b.to)}`;
      range.setAttribute('aria-valuetext', `${clock(+range.value)}, ${h.name}`);
      bars.forEach((el, n) => { el.classList.toggle('on', n === i); el.classList.toggle('done', !!day[n].done); });
    };
    const device = Device($('day-node'), () => {
      clearTimeout(wait);
      const i = current(), b = day[i];
      b.done = !b.done;
      draw();
      if (b.done && day[i + 1]) wait = setTimeout(() => { range.value = day[i + 1].from; draw(); }, 1000);
    });
    range.addEventListener('input', () => { clearTimeout(wait); draw(); });
    draw();
  }

  /* ---------- display options ---------- */
  {
    let mode = 'full', done = false, step = 0, timer;
    const buttons = [...$('modes').children];
    const COLOR = { full: 'var(--red)', fill: 'var(--blue)', days: 'var(--green)' };
    const draw = () => {
      const lit = { full: 16, fill: step, days: 11 + (done ? 1 : 0) }[mode];
      cube.show(COLOR[mode], i => ({ b: i < lit ? (done && mode !== 'days' ? .3 : 1) : 0 }));
    };
    const run = () => {
      clearInterval(timer);
      step = still ? 10 : 0;
      if (mode === 'fill' && !still) timer = setInterval(() => { step++; draw(); if (step >= 10) clearInterval(timer); }, 260);
      draw();
    };
    const cube = Device($('mode-node'), () => { clearInterval(timer); done = !done; if (mode === 'fill') step = done ? 16 : 10; draw(); });
    buttons.forEach(b => b.addEventListener('click', () => {
      mode = b.dataset.mode; done = false;
      buttons.forEach(x => x.setAttribute('aria-pressed', x === b));
      run();
    }));
    run();
  }

  /* ---------- sample calendar and coach ---------- */
  {
    // [day 0-4, first half-hour row from 7:00, rows, habit]
    const week = [
      [0, 2, 1, 'room'], [0, 3, 3, 'work'], [0, 8, 2, 'gym'],
      [1, 1, 1, 'water'], [1, 4, 4, 'work'],
      [2, 2, 1, 'room'], [2, 3, 4, 'work'],
      [3, 1, 1, 'water'], [3, 3, 3, 'work'], [3, 7, 2, 'gym'],
      [4, 2, 1, 'room'], [4, 4, 3, 'work'], [4, 9, 1, 'water'],
    ];
    const block = (d, r, n, c, name, extra = '') => `<div class="b ${extra}" style="grid-column:${d + 2};grid-row:${r + 2}/span ${n};--c:${c};--n:${d}">${name}</div>`;
    const cal = $('cal'), add = $('coach-add');
    cal.innerHTML = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d, i) => `<div class="d" style="grid-column:${i + 2};grid-row:1">${d}</div>`).join('') +
      [7, 8, 9, 10, 11].map((h, i) => `<div class="h" style="grid-column:1;grid-row:${i * 2 + 2}">${h}:00</div><div class="ln" style="grid-row:${i * 2 + 2}"></div>`).join('') +
      week.map(([d, r, n, h]) => block(d, r, n, HABITS[h].c, HABITS[h].name)).join('');
    $('key').innerHTML = [...Object.values(HABITS), { name: 'Run', c: '#c9a7ff' }].map(h => `<span style="--c:${h.c}">${h.name}</span>`).join('');
    add.addEventListener('click', () => {
      const on = add.getAttribute('aria-pressed') !== 'true';
      add.setAttribute('aria-pressed', on);
      add.textContent = on ? 'Remove from calendar' : 'Place on calendar';
      cal.querySelectorAll('.new').forEach(e => e.remove());
      if (on) cal.insertAdjacentHTML('beforeend', [0, 2, 4].map(d => block(d, 0, 1, '#c9a7ff', 'Run', 'new')).join(''));
    });
  }

  /* ---------- lineup: one square per day ---------- */
  {
    const pal = ['#2f6bff', '#f2b705', '#e5494d', '#30a36c'];
    const grid = (days, cols) => {
      const rows = Math.ceil(days / cols);
      let s = '';
      for (let i = 0; i < days; i++) s += `<rect x="${i % cols * 10}" y="${Math.floor(i / cols) * 10}" width="8" height="8" rx="1.6" fill="${pal[(i * 7 + (i >> 2) * 3 + (i >> 4)) % 4]}"/>`;
      return `<svg viewBox="0 0 ${cols * 10 - 2} ${rows * 10 - 2}" aria-hidden="true">${s}</svg>`;
    };
    $('lineup').innerHTML = [['Two weeks', 14, 4], ['A month', 30, 6], ['A year', 365, 31]]
      .map(([n, d, c]) => `<li>${grid(d, c)}<h3>${n}</h3></li>`).join('');
  }

  /* ---------- waitlist ---------- */
  $('wait-form').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('wait-email'), msg = $('wait-msg'), btn = e.target.querySelector('button');
    const bad = !email.value.trim() || !email.checkValidity();
    email.setAttribute('aria-invalid', bad);
    if (bad) { msg.textContent = 'Enter a full email address, like you@example.com.'; email.focus(); return; }
    if (!WAITLIST_ENDPOINT) { msg.textContent = 'This is a preview. Sign-ups are not being saved yet.'; return; }
    btn.disabled = true;
    msg.textContent = 'Sending…';
    try {
      const r = await fetch(WAITLIST_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.value.trim() }) });
      if (!r.ok) throw new Error(r.status);
      msg.textContent = 'You are on the waitlist.';
      e.target.reset();
    } catch {
      msg.textContent = 'That did not go through. Check your connection and try again.';
    }
    btn.disabled = false;
  });
}
