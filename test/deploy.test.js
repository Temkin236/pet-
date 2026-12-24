import { readFileSync } from 'node:fs';
import express from 'express';
import { expect, it } from 'vitest';
import { headers } from '../server/security.js';

const directives = (csp) => new Set(csp.split(';').map((d) => d.trim()).filter((d) => d && !d.startsWith('script-src-attr')));

it('serves the static page under the same content policy as the server', async () => {
  const config = JSON.parse(readFileSync(new URL('../deploy/gateway/vercel.json', import.meta.url)));
  const hosted = config.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  const app = express().use(headers({ production: true })).get('/', (_req, res) => res.end());
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const res = await fetch(`http://localhost:${server.address().port}`);
  server.close();
  expect(directives(hosted)).toEqual(directives(res.headers.get('content-security-policy')));
});
