import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { encode } from 'next-auth/jwt';
import { test, expect } from './fixtures';
import { openDatabase } from '../../src/server/db';
import { readBetaRegistry } from '../../src/server/beta-registry';

test('mobile sign-in needs browser consent, beta membership and the initiating phone', async ({ context, page, request, baseURL }) => {
  const dbPath = process.env.E2E_DATABASE_PATH!;
  const betaPath = join(dirname(dbPath), 'betas.json');
  if (!readBetaRegistry(betaPath).betas.some(beta => beta.key === 'mobile-app')) {
    execFileSync('npm', ['run', 'beta', '--', 'create', 'mobile-app', '--name', 'Mobile test'], {
      env: { ...process.env, DATABASE_PATH: dbPath, BETAS_PATH: betaPath },
    });
  }
  const userId = randomUUID();
  const email = userId + '@example.org';
  const db = openDatabase(dbPath);
  try {
    db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run(userId, userId, email, new Date().toISOString());
    const verifier = randomBytes(32).toString('hex');
    const challenge = createHash('sha256').update(verifier).digest('hex');
    const query = new URLSearchParams({ provider: 'google', challenge, state: randomUUID() });
    const path = '/mobile/connect?' + query;
    const returned = path + '&done=1';
    await page.goto(returned);
    await expect(page.getByText(/Your session expired/)).toBeVisible();
    const token = await encode({ secret: process.env.E2E_AUTH_SECRET!, token: { userId, authAt: Date.now() }, maxAge: 3600 });
    await context.addCookies([{ name: 'next-auth.session-token', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' }]);
    await page.reload();
    await expect(page.getByText(/Join the mobile beta/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue to the app' })).toHaveCount(0);
    db.prepare("INSERT INTO beta_members VALUES('mobile-app',?,?)").run(userId, new Date().toISOString());

    // Stop at the provider boundary. The test session above stands in for the
    // one Google returns. All subsequent requests hit the real Quasar routes.
    await page.route(url => url.pathname === '/api/auth/signin/google', route => {
      const form = new URLSearchParams(route.request().postData()!);
      expect(form.get('callbackUrl')).toBe(returned);
      expect(form.get('csrfToken')).toBeTruthy();
      return route.fulfill({ json: { url: new URL(returned, baseURL).href } });
    });
    await page.goto(path);
    await expect(page.getByText(email)).toBeVisible();
    expect(db.prepare('SELECT 1 FROM mobile_codes WHERE user_id=?').get(userId)).toBeUndefined();
    const issued = page.waitForResponse(res => res.url().endsWith('/api/mobile'));
    await page.getByRole('button', { name: 'Continue to the app' }).click();
    const { code } = await (await issued).json();
    expect(code).toMatch(/^[\w-]{32}$/);
    const post = (data: object, bearer = '') => request.post('/api/mobile', {
      headers: { Origin: baseURL!, ...(bearer && { Authorization: 'Bearer ' + bearer }) }, data,
    });
    expect((await post({ action: 'redeem', code })).status()).toBe(401);
    const redeem = () => post({ action: 'redeem', code, verifier });
    const session = await (await redeem()).json();
    expect(session.token).toMatch(/^quasar_/);
    expect((await redeem()).status()).toBe(401);
    expect((await (await post({ action: 'workspace' }, session.token)).json()).user.id).toBe(userId);
    expect((await post({ action: 'logout' }, session.token)).ok()).toBe(true);
    expect((await post({ action: 'workspace' }, session.token)).status()).toBe(401);
  } finally {
    db.close();
  }
});
