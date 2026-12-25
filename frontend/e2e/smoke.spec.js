import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const fan = (project) => ({ name: `Fan ${project}`, email: `${project}-${Date.now()}@example.com`, password: 'cricket123' });
const seqOf = (page) => page.evaluate(() => Number(localStorage.getItem('kb:lastSeq:demo')));
const tab = async (page, name) => {
  const button = page.getByRole('tab', { name, exact: true });
  if (await button.count()) await button.click(); // tabs exist only on a phone
};
const checkA11y = async (page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
};

test('a fan signs up, follows the match, predicts, chats and asks', async ({ page }, { project }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('link', { name: /Coastal Comets vs Highland Hawks/ }).click();
  await expect(page.getByTestId('score')).toHaveText(/^\d+\/\d+$/);
  await expect(page.getByText('Live', { exact: true }).first()).toBeVisible();
  const before = await seqOf(page);
  await expect.poll(() => seqOf(page)).toBeGreaterThan(before + 1);
  await checkA11y(page);

  const { name, email, password } = fan(project.name);
  await page.getByRole('link', { name: 'Sign up' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await checkA11y(page);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/match\/demo$/);

  await tab(page, 'Predict');
  await expect(async () => {
    await page.getByRole('button', { name: /6 to 10/ }).click({ timeout: 2000 }); // the over may lock while we click
    await expect(page.getByText('Prediction saved.')).toBeVisible({ timeout: 2000 });
  }).toPass();
  await expect(page.locator('.leaderboard .me')).toContainText(name, { timeout: 30_000 });
  await checkA11y(page);

  await tab(page, 'Chat');
  await page.getByRole('textbox', { name: 'Message' }).fill('What a match!');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.chat-list .mine')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Message' }).fill('mail me at fan@example.com');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(/^Not sent\./)).toBeVisible();

  await tab(page, 'Ask');
  await page.getByRole('button', { name: 'Who is the top scorer?' }).click();
  await expect(page.locator('.answers li')).toContainText(/\d+/);
  await checkA11y(page);

  await tab(page, 'Scorecard');
  await expect(page.getByRole('table', { name: /batting$/ }).first()).toBeVisible();
  await checkA11y(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('the last scorecard opens offline, and missed balls arrive afterwards', async ({ page, context }) => {
  await page.goto('/match/demo');
  await expect(page.getByTestId('score')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => caches.keys().then((k) => k.length))).toBe(1);
  await page.waitForTimeout(3000); // the scorecard is saved every 2 s

  await context.setOffline(true);
  await expect(page.getByText(/^Offline, last updated \d/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('score')).toHaveText(/^\d+\/\d+$/);
  await expect(page.getByText(/^Offline, last updated \d/)).toBeVisible();
  const saved = await seqOf(page);
  await tab(page, 'Scorecard');
  await expect(page.getByRole('table', { name: /batting$/ }).first()).toBeVisible();
  await page.waitForTimeout(3000);

  const replayed = [];
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    const m = JSON.parse(payload);
    if (m.type === 'ball') replayed.push(m.seq);
  }));
  await context.setOffline(false);
  await expect.poll(() => replayed.length).toBeGreaterThan(4);
  expect(replayed).toEqual(replayed.map((_, i) => replayed[0] + i));
  expect(replayed[0]).toBeLessThanOrEqual(saved + 1);
  await expect(page.getByText(/^Offline/)).toHaveCount(0);
});

test('an admin can pause and restart play, by keyboard', async ({ page }, { project }) => {
  test.skip(Boolean(process.env.BASE_URL) || project.name === 'phone', 'needs the throwaway site; once is enough');
  await page.goto('/login?next=/match/demo');
  await page.getByLabel('Email').fill('admin@example.com');
  await page.getByLabel('Password').fill('admin-pass-123');
  await page.keyboard.press('Enter');
  const pause = page.getByRole('button', { name: 'Pause' });
  await pause.focus();
  await page.keyboard.press('Enter');
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await expect(start).toBeVisible();
  await start.press('Enter');
  await expect(pause).toBeVisible();
});
