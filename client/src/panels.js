const $ = (sel) => document.querySelector(sel);

// Every string goes in as text, never as HTML, so a name can't carry markup.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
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
  $('#panel-title').textContent = { team: 'Team', board: 'Rankings', admin: 'Warden' }[name];
  await draw(ctx);
  $('#panel').hidden = false;
  $('#panel-close').focus();
}
export function refreshPanel(ctx) {
  if (!$('#panel').hidden && current === 'team') draw(ctx);
}

const fill = (...nodes) => $('#panel-body').replaceChildren(...nodes);
const draw = (ctx) => ({ team, board, admin })[current](ctx);

function describe(e, ctx) {
  const verb = ctx.ACTIONS[e.action]?.verb.toLowerCase();
  return {
    care: () => `${e.who}: ${verb}, ${Math.round(e.score * 100)}%`,
    joined: () => `${e.who} joined`,
    left: () => `${e.who} left`,
    claimed: () => `${e.who} claimed ${e.pet}`,
    abandoned: () => `${e.who} left a turn unfinished (${verb})`,
    died: () => `${e.pet} died`,
    grew: () => `${e.pet} changed size at a ${e.days}-day team streak`,
    revived: () => `${e.pet} was brought back by a warden`,
    event: () => `A warden sent a ${e.type}`,
  }[e.kind]?.() ?? '';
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
    el('ul', {}, ...rows.map((r, i) => el('li', { textContent: `${i + 1}. ${r.pet}` }, el('small', {
      textContent: `${r.teamStreak}-day team streak, level ${r.level} ${SPECIES[r.species]}, ${MOOD[r.mood]}. ${r.team}, ${r.members} ${r.members === 1 ? 'person' : 'people'}, ${span(r.age)}`,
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
