const $ = (sel) => document.querySelector(sel);

// Every string goes in as text, never as HTML, so a name can't carry markup.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
/** Their GitHub picture, or their initial until they link an account. */
export function avatar(m) {
  if (!m.github) return el('span', { className: 'avatar', textContent: [...m.name][0].toUpperCase() });
  return el('img', { className: `avatar ${m.today ? 'lit' : ''}`, src: `https://github.com/${encodeURIComponent(m.github)}.png?size=80`, alt: '', loading: 'lazy' });
}
/** Opens Telegram's own chat picker with a link that fills in the invite code. */
export const inviteLink = (team) => `https://t.me/share/url?${new URLSearchParams({
  url: `${location.origin}/?join=${team.invite}`,
  text: `Join ${team.name} on Streakling and help me keep our pet alive!`,
})}`;
const button = (text, onclick) => el('button', { textContent: text, onclick });
const ago = (ms) => {
  const m = Math.floor(ms / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
};
const span = (ms) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
};
const SPECIES = { fox: 'fox', panda: 'red panda', bunny: 'rabbit' };
const MOOD = { happy: 'happy', calm: 'content', hungry: 'hungry', dirty: 'filthy', sad: 'lonely', sleepy: 'exhausted', sick: 'sick', gone: 'gone' };

let current = null;

export async function openPanel(name, ctx) {
  current = name;
  $('#panel-title').textContent = { github: 'GitHub', team: 'Team', board: 'Rankings', admin: 'Warden' }[name];
  await draw(ctx);
  $('#panel').hidden = false;
  $('#panel-close').focus();
}
export function refreshPanel(ctx) {
  if (!$('#panel').hidden && (current === 'team' || (current === 'github' && !$('#panel-body').contains(document.activeElement)))) draw(ctx);
}

const fill = (...nodes) => $('#panel-body').replaceChildren(...nodes);
const draw = (ctx) => ({ github, team, board, admin })[current](ctx);

function describe(e, ctx) {
  const verb = ctx.ACTIONS[e.action]?.verb.toLowerCase();
  return {
    care: () => `${e.who}: ${verb}, ${Math.round(e.score * 100)}%`,
    joined: () => `${e.who} joined`,
    left: () => `${e.who} left`,
    claimed: () => `${e.who} claimed ${e.pet}`,
    abandoned: () => `${e.who} left a turn unfinished (${verb})`,
    died: () => `${e.pet} died`,
    commit: () => `${e.who} made ${e.count} ${e.count === 1 ? 'contribution' : 'contributions'} on GitHub. ${e.pet} got a treat`,
    grew: () => `${e.pet} changed size at a ${e.days}-day team streak`,
    revived: () => `${e.pet} was brought back by a warden`,
    event: () => `A warden sent a ${e.type}`,
  }[e.kind]?.() ?? '';
}

const plural = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

function calendar(m, now) {
  const first = now - (m.levels.length - 1) * 86_400_000;
  // Rows are weekdays, as on GitHub, so the first column may start partway down.
  const lead = new Date(first).getUTCDay();
  const graph = el('div', { className: 'graph', role: 'img', ariaLabel: `${m.name}: ${m.counts.filter(Boolean).length} active days in the last 16 weeks` });
  for (let i = 0; i < lead; i++) graph.append(el('i', { className: 'none' }));
  [...m.levels].forEach((level, i) => {
    const date = new Date(first + i * 86_400_000).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    graph.append(el('i', { className: `l${level}`, title: `${date}: ${plural(m.counts[i], 'contribution')}` }));
  });
  return graph;
}

async function github(ctx) {
  const { state, api, guard, accept, toast } = ctx;
  if (!state.team) return fill(el('p', { textContent: 'Join a team first.' }));
  const me = state.team.members.find((m) => m.id === state.me.id);
  state.proof ??= (await api('GET', '/github/proof')).code;
  const people = state.team.members.map((m) => el('article', { className: 'coder' },
    el('header', {}, avatar(m), el('div', {},
      el('strong', { textContent: m.name }),
      m.github
        ? el('a', { href: `https://github.com/${encodeURIComponent(m.github)}`, target: '_blank', rel: 'noopener noreferrer', textContent: `@${m.github}${m.verified ? ', verified' : ''}` })
        : el('small', { textContent: 'GitHub not linked yet' }))),
    m.levels ? el('dl', {}, ...[['Streak', m.streak], ['Best', m.best], ['Past year', m.total]].map(([name, n]) => el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: n.toLocaleString('en') })))) : null,
    m.levels ? calendar(m, ctx.now()) : null));

  const input = el('input', { name: 'login', maxLength: 39, required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, value: me.github ?? '' });
  const form = el('form', { className: 'link' }, el('label', { textContent: 'Your GitHub username' }, input));
  const save = (path, done) => guard(async () => {
    if (!form.reportValidity()) return;
    accept(await api('POST', path, { login: input.value }));
    document.activeElement?.blur();
    await github(ctx);
    toast(done);
  });
  const linkIt = save('/github', 'GitHub linked.');
  form.addEventListener('submit', (e) => { e.preventDefault(); linkIt(); });
  form.append(el('button', { textContent: me.github ? 'Change account' : 'Link my streak' }));
  const proof = me.verified ? [] : state.githubLogin ? [
    el('h3', { textContent: 'Prove it’s yours' }),
    el('p', { className: 'note', textContent: 'Sign in on GitHub once and your account is linked and verified.' }),
    el('div', { className: 'actions' }, el('a', { className: 'button', href: '/api/auth/github/connect', textContent: 'Connect with GitHub' })),
  ] : [
    el('h3', { textContent: 'Prove it’s yours' }),
    el('p', { className: 'note', textContent: 'Put this code anywhere in your GitHub bio, save, then check. You can remove it straight after.' }),
    el('p', { className: 'proof', textContent: state.proof }),
    el('div', { className: 'actions' },
      button('Copy code', guard(async () => { await navigator.clipboard.writeText(state.proof); toast('Code copied.'); })),
      el('a', { className: 'button', href: 'https://github.com/settings/profile', target: '_blank', rel: 'noopener noreferrer', textContent: 'Open GitHub profile' }),
      button('Check my bio', save('/github/verify', 'Verified. That account is yours.'))),
  ];
  fill(el('p', { className: 'note', textContent: 'Each day someone commits, the pet gets a treat. It grows with the shortest streak on the team.' }),
    ...people, form, ...proof);
}

function team(ctx) {
  const { state, api, guard, toast } = ctx;
  if (!state.team) return fill(el('p', { textContent: 'You are not in a team yet.' }));
  const t = state.team;
  const nodes = [
    el('p', { className: 'note', textContent: `${t.name}. Send this code to teammates (${t.members.length} of 6 here).` }),
    el('div', { className: 'row' }, el('span', { className: 'code', textContent: t.invite }), button('Copy code', guard(async () => {
      await navigator.clipboard.writeText(t.invite);
      toast('Invite code copied.');
    }))),
    el('a', { className: 'telegram', href: inviteLink(t), target: '_blank', rel: 'noopener noreferrer', textContent: 'Invite on Telegram' }),
    el('h3', { textContent: 'Turn order' }),
    el('ul', {}, ...t.members.map((m) => el('li', { textContent: m.name }, el('small', {
      textContent: [m.id === t.turn.current && 'Next to care', m.id === t.turn.last && 'Went last', state.online.includes(m.id) ? 'Here now' : 'Away'].filter(Boolean).join(', '),
    })))),
    el('h3', { textContent: 'What happened' }),
    el('ul', {}, ...t.log.slice(0, 12).map((e) => el('li', { textContent: describe(e, ctx) }, el('small', { textContent: ago(ctx.now() - e.at) })))),
  ];
  if (t.memorial.length) {
    nodes.push(el('h3', { textContent: 'Remembered' }), el('ul', {}, ...t.memorial.map((p) => el('li', { textContent: p.name }, el('small', {
      textContent: `${SPECIES[p.species]}, level ${p.level}, lived ${span(p.diedAt - p.bornAt)}`,
    })))));
  }
  nodes.push(el('div', { className: 'actions' }, button('Leave team', guard(async () => {
    ctx.accept(await api('POST', '/team/leave'));
    ctx.connect();
  }))));
  fill(...nodes);
}

async function board(ctx) {
  const { rows, cache } = await ctx.api('GET', '/leaderboard');
  fill(
    el('div', { className: 'cache' },
      el('strong', { className: cache.status, textContent: `Redis ${cache.status.toLowerCase()}` }),
      el('span', { textContent: `Refreshes in ${cache.ttl} s` }),
      el('span', { textContent: `${cache.hits} hits, ${cache.misses} misses` })),
    button('Check again', ctx.guard(() => board(ctx))),
    el('ol', { className: 'league' }, ...rows.map((r, i) => el('li', { className: ctx.state.team?.name === r.team && ctx.state.team.pet?.name === r.pet ? 'mine' : '' }, el('b', { textContent: i + 1 }), el('strong', { textContent: r.pet }), el('span', { textContent: `${r.teamStreak} days` }), el('small', {
      textContent: `Level ${r.level} ${SPECIES[r.species]}, ${MOOD[r.mood]}. ${r.team}, ${r.members} ${r.members === 1 ? 'person' : 'people'}, ${span(r.age)}`,
    })))),
    ...(rows.length ? [] : [el('p', { className: 'note', textContent: 'No pets yet. Yours could be first.' })]),
  );
}

async function admin(ctx) {
  const { api, guard, state } = ctx;
  const { users, teams, cache, streaks } = await api('GET', '/admin/overview');
  const act = (method, path, data) => guard(async () => {
    await api(method, path, data);
    await admin(ctx);
  });
  fill(
    el('p', { className: 'note', textContent: 'Only admins can open this. The server checks the role on every request.' }),
    el('h3', { textContent: 'Teams' }),
    el('ul', {}, ...teams.map((t) => {
      const buttons = !t.pet ? [] : t.mood === 'gone'
        ? [button('Bring back', act('POST', `/admin/teams/${t.id}/revive`))]
        : Object.entries({ storm: 'Storm', mudrain: 'Mud rain', heatwave: 'Heatwave', craving: 'Growth spurt' })
          .map(([type, name]) => button(name, act('POST', `/admin/teams/${t.id}/event`, { type })));
      return el('li', { textContent: t.name }, el('small', {
        textContent: t.pet ? `${t.pet}, ${MOOD[t.mood]}, health ${t.health}` : 'No pet yet',
      }), el('div', { className: 'actions' }, ...buttons));
    })),
    el('h3', { textContent: 'People' }),
    el('ul', {}, ...users.map((u) => el('li', {}, el('div', { className: 'row' },
      el('span', { textContent: u.name }, el('small', { textContent: `${u.github ? `GitHub ${u.github}` : 'no GitHub'}, ${u.role}` })),
      u.id === state.me.id ? null : button(u.role === 'admin' ? 'Make user' : 'Make admin', act('PATCH', `/admin/users/${u.id}`, { role: u.role === 'admin' ? 'user' : 'admin' })))))),
    el('h3', { textContent: 'Redis cache' }),
    el('p', { className: 'note', textContent: `GitHub streaks: ${streaks.hits} hits, ${streaks.misses} misses` }),
    el('div', { className: 'row' }, el('span', { textContent: `Rankings: ${cache.hits} hits, ${cache.misses} misses` }), button('Clear cache', act('DELETE', '/admin/cache'))),
  );
}
