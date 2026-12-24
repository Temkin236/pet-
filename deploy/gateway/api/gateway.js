// Vercel serves the static page. This function passes /api and /oidc on to the app, which
// runs next to its Redis in a persistent Vercel Sandbox, and wakes the sandbox when it sleeps.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Sandbox } from '@vercel/sandbox';

const { rev } = JSON.parse(readFileSync(new URL('../rev.json', import.meta.url)));
const NAME = 'streakling';
const PORT = 3000;
const origin = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
const key = process.env.PROXY_KEY;
const settings = Object.fromEntries(['ADMIN_PASSWORD', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'].map((name) => [name, process.env[name]?.trim() ?? '']));
// The app restarts when either its code or its settings change.
const build = `${rev} ${createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 12)}`;

// Safe to run at any time: it installs, updates and starts only what is missing.
const BOOT = `
set -e
mkdir -p "$HOME/streakling/data" && cd "$HOME/streakling"
exec 9>boot.lock; flock 9
REDIS=$(command -v redis-server || command -v redis6-server || command -v valkey-server || true)
if [ -z "$REDIS" ]; then
  if command -v dnf >/dev/null; then sudo dnf install -y -q redis6 >&2; else sudo apt-get update -qq >&2 && sudo apt-get install -y -qq redis-server >&2; fi
  REDIS=$(command -v redis-server || command -v redis6-server)
fi
if ! (exec 3<>/dev/tcp/127.0.0.1/6379) 2>/dev/null; then
  setsid "$REDIS" --bind 127.0.0.1 --port 6379 --dir "$PWD/data" --appendonly yes >redis.log 2>&1 9>&- </dev/null &
  sleep 1
fi
if [ ! -f secrets.env ]; then
  (umask 077; printf 'ACCESS_SECRET=%s\\nCSRF_SECRET=%s\\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >secrets.env)
fi
if [ "$(cat running 2>/dev/null)" != "$BUILD" ] || ! curl -sf -m 5 -H "x-proxy-key: $PROXY_KEY" http://127.0.0.1:$PORT/healthz >/dev/null; then
  if [ "$(cat installed 2>/dev/null)" != "$REV" ]; then
    rm -rf app && git clone -q https://github.com/Temkin236/pet- app >&2
    (cd app && git checkout -q "$REV" && npm ci --omit=dev --no-audit --no-fund >&2)
    echo "$REV" >installed
  fi
  OLD=$(cat app.pid 2>/dev/null || echo none)
  # After a restart the old number may belong to another program, so check before stopping it.
  if grep -qa server/index.js "/proc/$OLD/cmdline" 2>/dev/null; then kill "$OLD"; sleep 1; fi
  cd app
  setsid node --env-file=../secrets.env server/index.js >../app.log 2>&1 9>&- </dev/null &
  echo $! >../app.pid
  cd ..
  for i in $(seq 40); do
    curl -sf -m 2 -H "x-proxy-key: $PROXY_KEY" http://127.0.0.1:$PORT/healthz >/dev/null && { echo "$BUILD" >running; exit 0; }
    sleep 0.5
  done
  tail -30 app.log >&2; exit 1
fi
`;

let base;
let waking;
function wake() {
  waking ??= (async () => {
    const box = await Sandbox.getOrCreate({
      name: NAME, resume: true, persistent: true, ports: [PORT], timeout: 45 * 60_000, resources: { vcpus: 1 },
      keepLastSnapshots: { count: 2, expiration: 0 },
    });
    const run = await box.runCommand({
      cmd: 'bash', args: ['-c', BOOT],
      env: {
        REV: rev, BUILD: build, PORT: String(PORT), PROXY_KEY: key, NODE_ENV: 'production', APP_ORIGIN: origin,
        REDIS_URL: 'redis://127.0.0.1:6379', ...settings,
      },
    });
    if (run.exitCode !== 0) throw new Error(`boot failed: ${(await run.stderr()).slice(-3000)}`);
    base = box.domain(PORT);
  })().finally(() => { waking = undefined; });
  return waking;
}

async function handle(request) {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (/^(x-vercel|x-forwarded|forwarded|host$|connection$|x-proxy-key)/.test(name)) headers.delete(name);
  headers.set('x-proxy-key', key);
  headers.set('x-client-ip', request.headers.get('x-real-ip') ?? 'unknown');
  headers.set('accept-encoding', 'identity');
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
  const send = async () => {
    const res = await fetch(base + url.pathname + url.search, { method: request.method, headers, body, redirect: 'manual', signal: request.signal });
    // Anything without this mark came from the platform, not the app: the sandbox is asleep or outdated.
    return res.headers.get('x-streakling') === rev ? res : null;
  };
  let res = base && (await send().catch(() => null));
  if (!res) {
    await wake();
    res = await send();
  }
  if (!res) return Response.json({ error: 'waking-up' }, { status: 503 });
  const out = new Headers(res.headers);
  for (const name of ['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'x-streakling']) out.delete(name);
  return new Response(res.body, { status: res.status, headers: out });
}

export default {
  async fetch(request) {
    try {
      return await handle(request);
    } catch (e) {
      console.error(e);
      return Response.json({ error: 'waking-up' }, { status: 503 });
    }
  },
};
