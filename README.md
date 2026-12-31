<div align="center">

<img src="client/public/icon.svg" width="96" alt="">

# Streakling

**A 3D pet your team adopts together. It grows while everyone keeps their GitHub streak, and it only survives if you take turns caring for it.**

[![CI](https://github.com/Temkin236/pet-/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Temkin236/pet-/actions/workflows/ci.yml)
[![Play live](https://img.shields.io/badge/play-live-7f5bd0)](https://streakling-opal.vercel.app)
![three.js](https://img.shields.io/badge/three.js-3D-3b2a6b)
![Node 22+](https://img.shields.io/badge/node-22%2B-5fa04e)
![Redis](https://img.shields.io/badge/redis-cache-d9263a)

### [Play it live at streakling-opal.vercel.app](https://streakling-opal.vercel.app)

[![A fox in a flower crown sits in its nest. Behind it, purple blocks show the team's GitHub activity.](docs/screenshot-pet.jpg)](https://streakling-opal.vercel.app)

</div>

## A look around

<table>
  <tr>
    <td width="50%"><img src="docs/screenshot-welcome.jpg" alt="The welcome page, with a fox in its nest beside the sign-in buttons"><br><b>Welcome.</b> Sign in, start a team and hatch an egg.</td>
    <td width="50%"><img src="docs/screenshot-game.jpg" alt="The feeding game: a thorn falls towards the fox beside a missed berry"><br><b>Care games.</b> Feeding means catching berries and dodging thorns.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshot-github.jpg" alt="The GitHub panel, with each teammate's streak and contribution calendar"><br><b>GitHub.</b> Everyone's streak, best run and last 16 weeks.</td>
    <td width="50%"><img src="docs/screenshot-rankings.jpg" alt="The Rankings panel, showing a Redis cache hit above the list of teams"><br><b>Rankings.</b> Served from Redis, with hits and misses on show.</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshot-phone.jpg" width="280" alt="The same pet on a phone screen"><br>
  <b>On a phone.</b> The same garden, one thumb away.
</p>

<sub>The teams and streaks in these screenshots are sample data.</sub>

## How it plays

- **Teams** of up to six share one pet through an invite code, or a one-tap Telegram invite that fills the code in.
- **Turns:** the current caretaker has 45 seconds. After that a teammate can step in. Whoever went last can only cover after two minutes, at 60% effect.
- **Daily quests:** three small goals a day: commit, look after the pet three times, and score 90% in one turn.
- **Care:** Feed, Wash, Play, Rest and Heal are each a short 3D game. The server creates the game and scores the raw input, so the browser never reports its own score.
- **Neglect:** needs fall all the time and weather events speed that up. A watched pet that nobody cares for dies in under half an hour. When nobody has the page open it dozes, at 1/40 of the speed.
- **Streaks:** each player links a GitHub username. The team's streak is its shortest one: 3 days makes the pet bigger, 7 makes it fully grown, and a broken streak shrinks it. Each day a player commits, the pet gets a treat. The terraces behind the pet are the team's last 16 weeks on GitHub, and each flame is a teammate: gold once they have committed today.

## Run it

Needs Node 22+ and Redis on port 6379.

```sh
npm ci
npm run dev    # http://localhost:5173, admin password is printed in the terminal
npm test       # uses Redis database 9
```

## Where each requirement lives

| Requirement | Where |
| --- | --- |
| Build and test on every push | `.github/workflows/ci.yml` |
| OAuth2/OIDC sign-in (code flow, PKCE, state, nonce) | `server/auth.js`; built-in provider in `server/idp.js`, or set `OIDC_ISSUER` |
| Refresh-token rotation | `ROTATE` in `server/store.js`. Replaying an old token ends the session |
| Roles and protected routes | `user` and `admin`; `/api/admin/*` in `server/teams.js` |
| XSS | Strict Content Security Policy, validated names, text-only rendering in `client/src/panels.js` |
| CSRF | Token bound to the session, plus `SameSite=Strict` cookies: `server/security.js` |
| CORS | Allow-list; other origins get a 403 |
| Dependency and secret scans | `npm audit` and gitleaks in CI, plus Dependabot |
| Redis cache with TTL | `GET /api/leaderboard` (20 s). See the `X-Cache` headers or the Rankings panel. GitHub streaks are cached for 10 minutes |

## Hosting

`deploy/gateway` is a small Vercel project. It serves the page, and passes `/api` and `/oidc` to the server, which runs beside Redis in a persistent Vercel Sandbox. The sandbox stops after 45 minutes and wakes on the next request, so that request is slower. To release, put a commit id in `rev.json` and deploy that folder.

**Sign in with GitHub** appears once `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set. Register an OAuth app whose callback is `<APP_ORIGIN>/api/auth/github/callback`. It uses the code flow with PKCE, asks for no scopes, and does not keep GitHub's token. The built-in OpenID Connect login stays available.

Linking a GitHub username does not prove that the player owns it, but each username can be linked only once. A player who puts their code in that account's bio gets it marked as verified, and takes it back from anyone who linked it first.

## Author

Built by [Temkin236](https://github.com/Temkin236).
