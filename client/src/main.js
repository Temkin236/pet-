import { CARE, eventAt, levelOf, moodOf, nextGrowth, refusal, simulate, stageOf, turnFor } from '../../shared/rules.js';
import { api, hasSession } from './api.js';
import { Creature } from './creature.js';
import { StreakGarden } from './garden.js';
import { playChallenge } from './minigames.js';
import { avatar, openPanel, refreshPanel } from './panels.js';
import { chirp, sound, thud, tone } from './sound.js';
import { World } from './world.js';

const $ = (sel) => document.querySelector(sel);
const world = new World($('#scene'));
const garden = new StreakGarden(world);

const state = { me: null, team: null, online: [], offset: 0, species: 'fox', playing: false };
const now = () => Date.now() + state.offset;
let creature = null;

const ACTIONS = {
  feed: { verb: 'Feed', need: 'Fullness', hint: 'Move under the ripe berries. Dodge the thorns. Mouse, touch or arrow keys.' },
  wash: { verb: 'Wash', need: 'Cleanness', hint: 'Rub off every patch of mud. Move to the side to turn your pet, or use arrows and space.' },
  play: { verb: 'Play', need: 'Joy', hint: 'Watch the toadstools light up and remember the tune.' },
  rest: { verb: 'Rest', need: 'Energy', hint: 'Rock it to sleep: tap or press space as each ring meets the glowing circle.' },
  heal: { verb: 'Heal', need: 'Health', hint: 'Steady its heartbeat: tap or press space as each ring meets the glowing circle.' },
};
const EVENT_TEXT = {
  storm: 'Thunderstorm! Joy is falling three times as fast.',
  mudrain: 'Mud rain! Your pet is getting filthy fast.',
  heatwave: 'Heatwave! Energy is draining three times as fast.',
  craving: 'Growth spurt! Your pet is starving.',
};
const ERRORS = {
  'too-full': 'It turns its head away. It is too full to eat.',
  'wide-awake': 'It is wide awake and will not settle.',
  'already-clean': 'It is already spotless.',
  'too-tired': 'It is too tired to play. Let it rest first.',
  'too-sick': 'It is too sick to play. It needs healing.',
  'not-sick': 'It is healthy and wants nothing to do with medicine.',
  busy: 'A teammate is looking after it right now.',
  waiting: 'It is a teammate’s turn.',
  'just-went': 'You just had your turn. Let a teammate go.',
  resting: 'Catch your breath before your next turn.',
  'challenge-over': 'That turn ran out of time.',
  'bad-invite': 'No team has that code. Check it and try again.',
  'team-full': 'That team already has six people.',
  'already-in-team': 'You are already in a team.',
  'pet-already-claimed': 'A teammate just claimed a pet for you all.',
  invalid: 'Use letters, numbers, spaces, hyphens, dots and apostrophes.',
  'no-github-user': 'GitHub has no user with that name.',
  'github-taken': 'Another player linked that account. If it’s yours, prove it under GitHub.',
  'no-proof': 'The code isn’t in that account’s bio yet. Save it on GitHub, then check again.',
  'github-down': 'GitHub isn’t answering right now. Try again in a minute.',
  'waking-up': 'Your pet’s home is waking up. Try again in a few seconds.',
  'slow-down': 'Too many tries. Wait a minute and try again.',
  forbidden: 'Only a warden can do that.',
  'not-signed-in': 'You have been signed out. Please sign in again.',
  'refresh-reused': 'You were signed out because this session was used somewhere else.',
};

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4200);
}
function fail(e) {
  if (e.status === 401) {
    signedOut();
    toast(ERRORS[e.message] ?? ERRORS['not-signed-in']);
    return;
  }
  toast(ERRORS[e.message] ?? 'Something went wrong. Please try again.');
  if (!e.status) console.error(e);
}
const guard = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (e) {
    fail(e);
  }
};

// ---- the pet in the scene ----------------------------------------------------------

function showCreature(key, species) {
  if (creature?.key === key) return;
  creature?.dispose();
  creature = null;
  if (!species) return;
  creature = new Creature(species);
  creature.key = key;
  world.scene.add(creature.root);
}

/** The team as it is this instant, worked out from the last word from the server. */
function live() {
  const { team } = state;
  if (!team?.pet) return team;
  return { ...team, pet: simulate(structuredClone(team.pet), now()) };
}

world.tickers.add((dt, time) => {
  world.lookY = view === 'play' && !state.playing ? 0.72 : innerWidth < 760 && view !== 'play' ? 0.1 : 1.12;
  world.covered = innerWidth >= 1000 && !$('#panel').hidden ? $('#panel').offsetWidth : 0;
  if (!creature) return;
  world.home.visible = !state.playing; // clear the floor for the games
  garden.root.visible = ['play', 'welcome'].includes(view) && !state.playing;
  if (!state.playing) {
    const k = 1 - Math.exp(-dt * 5);
    const { root, rig } = creature;
    const wide = innerWidth > 900;
    const aside = ['welcome', 'join', 'claim'].includes(view) && wide ? 1.3 : 0;
    world.home.position.x = root.position.x;
    root.position.x += (aside - root.position.x) * k;
    root.rotation.y += (Math.atan2(Math.sin(-aside * 0.2 - root.rotation.y), Math.cos(-aside * 0.2 - root.rotation.y))) * k;
    rig.rotation.z += -rig.rotation.z * k;
    const dx = world.pointer.x - root.position.x / 3;
    creature.gaze.x += (Math.max(-1, Math.min(1, dx)) - creature.gaze.x) * k;
    creature.gaze.y += (world.pointer.y * 0.8 - creature.gaze.y) * k;
  }
  creature.update(dt, time);
});

$('#scene').addEventListener('pointerdown', () => {
  if (state.playing || !creature || !creature.root.visible) return;
  creature.jump(0.45);
  chirp();
});

// ---- drawing the interface ----------------------------------------------------------

// Point at the garden to read a day.
let pointed = false;
$('#scene').addEventListener('pointermove', () => { pointed = true; });
$('#scene').addEventListener('pointerleave', () => { $('#day-tip').hidden = true; });
world.tickers.add(() => {
  if (state.playing) $('#day-tip').hidden = true;
  if (!pointed) return;
  pointed = false;
  const day = view === 'play' ? garden.dayAt(world.pointer) : null;
  const tip = $('#day-tip');
  tip.hidden = !day;
  if (!day) return;
  const when = day.today ? 'Today' : day.date.toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  tip.textContent = `${when}: ${day.by.length ? day.by.map(([name, n]) => `${name} ${n}`).join(', ') : 'no contributions'}`;
  tip.style.transform = `translate(${Math.min(innerWidth - 230, Math.max(8, (world.pointer.x + 1) / 2 * innerWidth - 90))}px, ${(1 - world.pointer.y) / 2 * innerHeight - 56}px)`;
});

let view = '';
function setView(next) {
  if (next === view) return;
  view = next;
  for (const id of ['welcome', 'join', 'claim', 'play']) $(`#${id}`).hidden = id !== next;
  $('#top').hidden = next === 'welcome';
  $('#pet-card').hidden = !['play', 'gone'].includes(next);
  $('#today').hidden = next !== 'play';
  if (next === 'welcome' || next === 'join') $('#panel').hidden = true;
}

const svg = (icon) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${icon}`);
  node.append(use);
  return node;
};
const make = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const dock = Object.entries(ACTIONS).map(([action, { verb, need }]) => {
  const value = make('b');
  const fill = make('i');
  const b = make('button', '', make('span', `chip ${action}`, svg(action)), make('span', 'verb', verb),
    make('span', 'need', `${need} `, value), make('span', 'track', fill));
  b.addEventListener('click', guard(() => care(action)));
  $('#dock').append(b);
  return { action, b, value, fill };
});

const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const age = (ms) => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just arrived';
  if (m < 60) return `${m} min old`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min old`;
  return `${Math.floor(m / 1440)} days old`;
};

function turnLine(team, turn) {
  const name = (id) => team.members.find((m) => m.id === id)?.name ?? 'A teammate';
  const wait = turn.at && clock(turn.at - now());
  const { current } = team.turn;
  if (turn.can) {
    if (turn.mode === 'stepin') return `${name(current)} hasn't moved. You can step in.`;
    if (turn.mode === 'cover') return 'Nobody else is around. You can cover, at 60% effect.';
    if (turn.mode === 'solo') return 'You can go again, at 80% effect. Teammates make care stronger.';
    return 'Your turn. Choose one thing to do.';
  }
  if (turn.why === 'busy') return turn.by === state.me.id ? 'Finishing your turn…' : `${name(turn.by)} is caring for it now.`;
  if (turn.why === 'resting') return `Rest for ${wait}, or invite a teammate to go now.`;
  if (turn.why === 'just-went') return `${name(current)}'s turn. You can cover in ${wait}.`;
  return `${name(current)}'s turn. You can step in in ${wait}.`;
}

// The front page grows an example garden: made-up activity, busier towards today.
const EXAMPLE = (() => {
  const levels = Array.from({ length: 112 }, (_, i) => Math.max(0, Math.min(4, Math.round(2.2 * Math.sin(i * 1.7) * Math.cos(i * 0.6) + 0.6 + i / 45)))).join('');
  const counts = Array(112).fill(0);
  return [{ streak: 30, today: true }, { streak: 9, today: true }, { streak: 4, today: false }].map((m, i) => ({ id: `example-${i}`, levels, counts, ...m }));
})();

function render() {
  if (state.hatching) return;
  const team = live();
  if (!state.me) {
    setView('welcome');
    showCreature('welcome', 'fox');
    creature.setStage('grown');
    creature.setCrown('flowers');
    creature.mood = 'happy';
    garden.show(EXAMPLE, now());
    return;
  }
  $('#admin-tab').hidden = state.me.role !== 'admin';
  if (!team) {
    setView('join');
    showCreature('join', 'panda');
    creature.setStage('baby');
    creature.mood = 'happy';
    world.setWeather('clear');
    world.marker.visible = false;
    return;
  }

  const { pet } = team;
  if (!pet || pet.diedAt) {
    if (state.claiming || !pet) {
      setView('claim');
      showCreature(`claim-${state.species}`, state.species);
      creature.setStage('baby');
      creature.mood = 'happy';
      world.marker.visible = false;
      world.setWeather('clear');
    } else {
      setView('gone');
      $('#pet-name').textContent = pet.name;
      const why = { fullness: 'It went hungry', clean: 'It was left dirty and fell ill', joy: 'It was left alone too long', energy: 'It never got to rest' }[pet.cause];
      $('#pet-line').textContent = `${why}. It reached level ${levelOf(pet.xp)}.`;
      $('#growth').hidden = true;
      showCreature(null);
      world.marker.visible = true;
      world.setWeather('gone');
    }
    $('#again').hidden = !(pet?.diedAt && !state.claiming);
    $('#event').hidden = true;
    return;
  }
  state.claiming = false;
  $('#again').hidden = true;
  setView('play');

  const level = levelOf(pet.xp);
  const mood = moodOf(pet);
  showCreature(pet.id, pet.species);
  creature.setStage(stageOf(pet.teamStreak));
  creature.setCrown(pet.teamStreak >= 30 ? 'gold' : pet.teamStreak >= 7 ? 'flowers' : null);
  creature.mood = mood;
  if (!state.playing) creature.asleep = false;
  creature.fur.uMud.value = Math.max(0, (62 - pet.needs.clean) / 80);
  creature.fur.uPale.value = pet.sick ? 1 : Math.max(0, (50 - pet.health) / 70);
  world.marker.visible = false;

  const event = eventAt(pet, now());
  world.setWeather(event?.type ?? 'clear');
  $('#event').hidden = !event || state.playing;
  if (event) $('#event').textContent = `${EVENT_TEXT[event.type]} ${clock(event.until - now())}`;

  $('#pet-name').textContent = pet.name;
  const moodText = { happy: 'happy', calm: 'content', hungry: 'hungry', dirty: 'filthy', sad: 'lonely', sleepy: 'exhausted', sick: 'sick' }[mood];
  $('#pet-line').textContent = `Level ${level}, ${moodText}, ${age(now() - pet.bornAt)}`;
  $('#growth').hidden = false;
  drawStreaks(team);
  garden.show(team.members, now());
  const left = Math.ceil((86_400_000 - (now() % 86_400_000)) / 60_000);
  const waiting = team.members.filter((m) => m.github && !m.today).length;
  $('#day-ends').textContent = waiting ? `GitHub’s day ends in ${Math.floor(left / 60)} h ${left % 60} min` : 'Everyone linked has committed today.';

  const turn = turnFor(team, state.me.id, now());
  $('#turn-line').textContent = turnLine(team, turn);
  drawRoster(team);
  for (const { action, b, value, fill } of dock) {
    const need = CARE[action].need;
    const v = need === 'health' ? pet.health : pet.needs[need];
    value.textContent = Math.round(v);
    fill.style.transform = `scaleX(${v / 100})`;
    b.className = v < 30 ? 'low' : v < 60 ? 'mid' : '';
    const no = refusal(pet, action);
    b.disabled = !turn.can || Boolean(no) || state.playing;
    b.title = turn.can && no ? ERRORS[no] : '';
  }
}

const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
let streaksKey = '';
function drawStreaks({ members, pet }) {
  const key = JSON.stringify([members, pet.teamStreak, pet.name]);
  if (key === streaksKey) return;
  streaksKey = key;
  const next = nextGrowth(pet.teamStreak);
  const unlinked = members.filter((m) => !m.github);
  const broken = members.filter((m) => m.github && !m.streak);
  $('#team-streak').textContent = `Team streak: ${days(pet.teamStreak)}`;
  $('#growth-text').textContent = unlinked.length ? `Waiting for ${unlinked.map((m) => m.name).join(', ')} to link GitHub`
    : broken.length ? `${broken.map((m) => m.name).join(', ')} broke the chain. ${pet.name} is lonely.`
      : next ? `${days(next[1] - pet.teamStreak)} more until it’s ${next[0] === 'young' ? 'bigger' : 'fully grown'}` : pet.teamStreak < 30 ? `Fully grown. ${days(30 - pet.teamStreak)} more for a golden crown` : 'Crowned in gold. Don’t break the chain!';
  // The three milestones sit evenly on the track, so each stretch fills on its own scale.
  const at = pet.teamStreak;
  $('#growth-bar i').style.transform = `scaleX(${at >= 7 ? 1 : at >= 3 ? 0.5 + (at - 3) / 8 : at / 6})`;
  [0, 3, 7].forEach((need, i) => $('#milestones').children[i].classList.toggle('reached', at >= need));

  $('#streaks').replaceChildren(...members.map((m) => {
    const note = !m.github ? 'GitHub not linked yet' : m.today ? 'Committed today' : m.streak ? 'Commit today to keep it' : 'Commit to start a new streak';
    const li = make('li', '', avatar(m), make('span', 'who', m.name), make('span', m.streak ? 'count' : 'count cold', svg('flame'), String(m.streak ?? 0)), make('small', '', note));
    if (m.week) {
      const week = make('span', 'week', ...m.week.map((on) => make('i', on ? 'on' : '')));
      week.setAttribute('role', 'img');
      week.setAttribute('aria-label', `${m.week.filter(Boolean).length} of the last 7 days`);
      li.append(week);
    }
    return li;
  }));
  $('#github-form').hidden = Boolean(members.find((m) => m.id === state.me.id)?.github);
}

let rosterKey = '';
function drawRoster(team) {
  const key = JSON.stringify([team.members, team.turn.current, state.online]);
  if (key === rosterKey) return;
  rosterKey = key;
  $('#roster').replaceChildren(...team.members.map((m) => {
    const li = document.createElement('li');
    li.textContent = [...m.name][0].toUpperCase();
    li.classList.toggle('current', m.id === team.turn.current);
    li.classList.toggle('online', state.online.includes(m.id));
    li.title = `${m.name}${state.online.includes(m.id) ? ', here now' : ', away'}`;
    return li;
  }));
}

// ---- taking a turn ------------------------------------------------------------------

async function care(action) {
  if (state.playing) return;
  state.playing = true;
  render();
  try {
    const reply = await api('POST', '/care/start', { action });
    accept(reply);
    for (const id of ['play', 'top', 'panel', 'pet-card', 'today']) $(`#${id}`).hidden = true;
    $('#game').hidden = false;
    $('#game-hint').textContent = ACTIONS[action].hint;
    $('#game-tally').textContent = '';
    const input = await playChallenge({
      world, pet: creature, ch: reply.challenge, action,
      progress: (p) => { $('#game-time i').style.transform = `scaleX(${1 - p})`; },
      tally: (text) => { $('#game-tally').textContent = text; },
      hint: (text) => { $('#game-hint').textContent = text; },
    });
    const { result, ...rest } = await api('POST', '/care/finish', { id: reply.challenge.id, ...input });
    accept(rest);
    celebrate(result);
  } finally {
    state.playing = false;
    world.steady = false;
    if (creature) creature.asleep = false;
    $('#game').hidden = true;
    for (const id of ['play', 'pet-card', 'today']) $(`#${id}`).hidden = view !== 'play';
    $('#top').hidden = view === 'welcome';
    render();
  }
}

function celebrate({ action, score, gain, xp, leveled, level, streak, repeated, botched }) {
  const need = ACTIONS[action].need.toLowerCase();
  const percent = Math.round(score * 100);
  if (botched) {
    thud();
    toast(`${percent}%. That upset your pet. Hardly any ${need} gained.`);
    return;
  }
  const at = creature.root.position.clone().setY(1.3);
  world.burst(at, 0xffd27a, 30 + Math.round(percent / 2), { speed: 2.4 });
  creature.jump(0.6 + score * 0.5);
  chirp();
  if (leveled) {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, { delay: i * 0.12, length: 0.35, type: 'triangle' }));
    world.burst(at, 0xa4cf5d, 90, { speed: 3.4 });
    toast(`Level ${level}! Care pays more, but its needs fall faster now.`);
    return;
  }
  toast(`${percent}%. +${gain} ${need}, +${xp} points${repeated ? '. Same care twice in a row counts half' : streak > 1 ? `. Team streak: ${streak}` : ''}.`);
}

// ---- keeping in step with the server ---------------------------------------------------

/** Everyone on the team watches the egg break, whoever claimed it. */
async function hatch() {
  state.hatching = true;
  $('#claim').hidden = $('#again').hidden = true;
  world.marker.visible = false;
  world.setWeather('clear');
  showCreature(null);
  thud();
  await world.hatch();
  chirp();
  state.hatching = false;
  render();
}

function accept({ now: serverNow, team }) {
  const before = state.team;
  state.offset = serverNow - Date.now();
  state.team = team;
  if (before && team?.pet && !team.pet.diedAt && team.pet.id !== before.pet?.id && !state.hatching) hatch();
  const entry = team?.log[0];
  if (before && entry && entry.id !== before.log[0]?.id && entry.who !== state.me.name) announce(entry);
  render();
  refreshPanel(context);
}

function announce(e) {
  const text = {
    care: () => `${e.who} scored ${Math.round(e.score * 100)}% on ${ACTIONS[e.action].verb.toLowerCase()}.`,
    joined: () => `${e.who} joined the team.`,
    left: () => `${e.who} left the team.`,
    abandoned: () => `${e.who} walked away mid-turn. The streak is broken.`,
    claimed: () => `${e.who} claimed ${e.pet} for the team.`,
    commit: () => `${e.who} committed on GitHub. ${e.pet} got a treat!`,
    grew: () => `${e.pet} is ${{ baby: 'little again: the team streak broke', young: 'growing up', grown: 'fully grown' }[e.stage]}.`,
    revived: () => `A warden brought ${e.pet} back.`,
  }[e.kind]?.();
  if (!text || state.playing) return;
  toast(text);
  if (['care', 'commit'].includes(e.kind) && creature) {
    creature.jump(0.6);
    world.burst(creature.root.position.clone().setY(1.3), 0xffd27a, 24);
  }
}

let stream;
let retry;
function connect() {
  stream?.close();
  clearTimeout(retry);
  if (!state.team) return;
  stream = new EventSource('/api/team/live');
  stream.addEventListener('team', (e) => accept(JSON.parse(e.data)));
  stream.addEventListener('online', (e) => {
    state.online = JSON.parse(e.data);
    render();
  });
  stream.onerror = () => {
    // The stream cannot renew an expired sign-in, so reload through the API first.
    stream.close();
    clearTimeout(retry);
    retry = setTimeout(() => load().catch((e) => {
      if (e.status === 401) fail(e);
      else retry = setTimeout(() => stream.onerror(), 4000);
    }), 1500);
  };
}

async function load() {
  state.me = await api('GET', '/me');
  accept(await api('GET', '/team'));
  connect();
}

function signedOut() {
  stream?.close();
  clearTimeout(retry);
  Object.assign(state, { me: null, team: null, online: [] });
  $('#event').hidden = $('#again').hidden = true;
  world.setWeather('clear');
  world.marker.visible = false;
  render();
}

const context = { state, live, api, toast, guard, accept, connect, now, ACTIONS };

// ---- controls -------------------------------------------------------------------------

const again = document.createElement('button');
again.id = 'again';
again.className = 'primary';
again.textContent = 'Claim a new pet';
again.hidden = true;
again.addEventListener('click', () => { state.claiming = true; render(); });
$('main').append(again);

for (const b of document.querySelectorAll('[data-panel]')) {
  b.addEventListener('click', guard(() => openPanel(b.dataset.panel, context)));
}
$('#panel-close').addEventListener('click', () => { $('#panel').hidden = true; });
addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#panel').hidden = true; });

const drawSpecies = () => {
  for (const b of document.querySelectorAll('[data-species]')) b.setAttribute('aria-checked', String(b.dataset.species === state.species));
};
for (const b of document.querySelectorAll('[data-species]')) {
  b.addEventListener('click', () => {
    state.species = b.dataset.species;
    drawSpecies();
    render();
    creature.jump(0.5);
  });
}
drawSpecies();

const onSubmit = (id, fn) => $(id).addEventListener('submit', guard(async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  await fn(Object.fromEntries(new FormData(form)));
  form.reset();
}));
onSubmit('#create-form', async (data) => {
  accept(await api('POST', '/team', data));
  connect();
});
onSubmit('#join-form', async (data) => {
  accept(await api('POST', '/team/join', data));
  connect();
});
onSubmit('#claim-form', async (data) => {
  accept(await api('POST', '/pet', { ...data, species: state.species }));
});
onSubmit('#github-form', async ({ login }) => {
  accept(await api('POST', '/github', { login }));
  const { streak } = state.team.members.find((m) => m.id === state.me.id);
  toast(streak ? `Linked. You bring a ${streak}-day streak.` : 'Linked. Commit today to start your streak.');
});

if (innerWidth > 760) $('#today').open = true;
const drawSound = () => {
  $('#sound').textContent = sound.on ? 'Sound on' : 'Sound off';
  $('#sound').setAttribute('aria-pressed', String(sound.on));
};
$('#sound').addEventListener('click', () => {
  sound.on = !sound.on;
  localStorage.setItem('sound', sound.on ? 'on' : 'off');
  drawSound();
});
drawSound();
$('#logout').addEventListener('click', guard(async () => {
  await api('POST', '/auth/logout');
  signedOut();
}));

setInterval(() => { if (state.team) render(); }, 500);

if (new URLSearchParams(location.search).get('login') === 'failed') {
  $('#login-error').hidden = false;
  history.replaceState(null, '', '/');
}
// Asking early also wakes a sleeping server while the visitor is still reading.
api('GET', '/auth/methods').then(({ github }) => {
  state.githubLogin = github;
  $('#github-login').hidden = !github;
  if (!github) return;
  $('#own-login').textContent = 'Use a username instead';
  $('#own-login').className = 'plain';
}).catch(() => {});
if (hasSession()) load().catch((e) => (e.status === 401 ? signedOut() : fail(e)));
else render();
