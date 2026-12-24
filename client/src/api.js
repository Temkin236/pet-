const csrf = () => document.cookie.match(/(?:^|; )(?:__Host-csrf|streakling_csrf)=([^;]+)/)?.[1] ?? '';

export class ApiError extends Error {
  constructor(status, body) {
    super(body.error ?? 'server');
    Object.assign(this, { status, ...body });
  }
}

async function send(method, path, data) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(method !== 'GET' && { 'x-csrf-token': csrf() }), ...(data && { 'content-type': 'application/json' }) },
    body: data && JSON.stringify(data),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

// Refresh tokens work once, so tabs take turns: the lock is shared by every tab.
let refreshing;
function refresh() {
  const asked = Date.now();
  refreshing ??= navigator.locks
    .request('burrow-refresh', async () => {
      if (Number(localStorage.getItem('refreshed')) >= asked) return; // another tab just did it
      await send('POST', '/auth/refresh');
      localStorage.setItem('refreshed', Date.now());
    })
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

export const hasSession = () => Boolean(csrf());

export async function api(method, path, data) {
  try {
    return await send(method, path, data);
  } catch (e) {
    if (e.status !== 401 || !hasSession()) throw e;
    await refresh();
    return send(method, path, data);
  }
}
