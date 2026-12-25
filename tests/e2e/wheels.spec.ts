import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

// the first visit installs the offline copy and may reload the page in the middle of the test
test.use({ serviceWorkers: 'block' });
// blocking it shows a "could not load the update" notice, which can cover a button: close it when it does
test.beforeEach(async ({ page }) => {
  const notice = page.locator('.error-notice');
  await page.addLocatorHandler(notice, () => notice.locator('button').last().click());
});

test('several wheels: add to both, random champion, spin one and go to the next', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1180, height: 820 });
  await openApp(page);
  await page.locator('.nav-custom').click();
  const tabs = page.locator('.cw-tab'),
    items = page.locator('.cw-item'),
    spin = page.locator('.cw-spin');
  await expect(tabs).toHaveCount(1);
  await expect(page.locator('.cw-targets')).toHaveCount(0);
  await expect(items).toHaveCount(6);

  // a new wheel opens empty; a random champion lands on both wheels
  await page.locator('.cw-tab-add').click();
  await expect(items).toHaveCount(0);
  await page.locator('.cw-random').first().click();
  await page.locator('.cw-random').first().click();
  await expect(items).toHaveCount(2);
  const names = await page.locator('.cw-text > span').allTextContents();
  expect(new Set(names).size).toBe(2);
  await expect(page.locator('.cw-item.is-mcoc')).toHaveCount(2);
  await page.locator('.champ-field-input').fill('hela');
  await page.keyboard.press('Enter');
  await expect(items).toHaveCount(3);
  await tabs.nth(0).locator('.cw-tab-main').click();
  await expect(items).toHaveCount(9);

  // switched off: only the wheel on screen gets the entry
  await page.locator('.cw-targets > button').nth(1).click();
  await page.locator('.cw-random').first().click();
  await expect(items).toHaveCount(10);
  await expect(tabs.nth(1)).toContainText('3');
  // on an iPad the spin button is on screen without scrolling
  await page.evaluate(() => scrollTo(0, 0));
  await expect(spin).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('editor.png') });

  // spin the first with "remove the winner", go on to the second and spin it
  await page.locator('.cw-toggle').click();
  await spin.click();
  await expect(tabs.nth(1).locator('.cw-tab-main')).toBeDisabled();
  await expect(page.locator('.cw-result')).toBeVisible();
  const first = (await page.locator('.cw-result-text').textContent())!;
  await page.waitForTimeout(700);
  await page.screenshot({ path: info.outputPath('result.png') });
  await page.locator('.cw-next').click();
  await expect(page.locator('.cw-result')).toHaveCount(0);
  await expect(items).toHaveCount(3);
  await expect(tabs.nth(0)).toContainText(first);
  await spin.click();
  await expect(page.locator('.cw-result')).toBeVisible();
  await page.locator('.cw-next').click();

  // back on the first: it stands where it stopped, and its winner leaves on the next spin
  await expect(page.locator('.wheel-won')).toHaveCount(1);
  await expect(items).toHaveCount(10);
  await spin.click();
  await expect(page.locator('.cw-result')).toBeVisible();
  await expect(items).toHaveCount(9);
  await page.locator('.cw-result-actions .cw-ghost').last().click();

  // delete the second wheel, undo it, and everything survives a reload
  await tabs.nth(1).locator('.cw-tab-x').click();
  await expect(tabs).toHaveCount(1);
  await page.locator('.cw-toast > button').first().click();
  await expect(tabs).toHaveCount(2);
  await expect(items).toHaveCount(3);
  await page.reload();
  if (!(await tabs.count())) await page.locator('.nav-custom').click();
  await expect(tabs).toHaveCount(2);
  await expect(items).toHaveCount(3);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('phone.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('results survive leaving the screen, a reload and leaving in the middle of a spin', async ({ page }, info) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await openApp(page);
  await page.locator('.nav-custom').click();
  const tabs = page.locator('.cw-tab'),
    lit = page.locator('.wheel-won'),
    back = page.locator('.custom-screen .back-control');
  const reopen = async () => {
    if (!(await page.locator('.custom-screen').count())) await page.locator('.nav-custom').click();
    await expect(page.locator('.cw-item').first()).toBeVisible();
  };
  await page.locator('.cw-spin').click();
  await expect(page.locator('.cw-result')).toBeVisible();
  const winner = (await page.locator('.cw-result-text').textContent())!;
  await page.locator('.cw-result-actions .cw-ghost').last().click();
  await expect(page.locator('.cw-result')).toHaveCount(0);
  await back.click();
  await expect(page.locator('.custom-screen')).toHaveCount(0);
  await reopen();
  await expect(tabs.nth(0)).toContainText(winner);
  await expect(lit).toHaveCount(1);
  await page.reload();
  await reopen();
  await expect(tabs.nth(0)).toContainText(winner);
  await expect(lit).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('restored.png') });

  // a second wheel, left while it is still spinning
  await page.locator('.cw-tab-add').click();
  await page.locator('.cw-random').first().click();
  await page.locator('.cw-random').first().click();
  await page.locator('.cw-spin').click();
  await expect(page.locator('.is-spinning')).toHaveCount(1);
  await page.reload();
  await reopen();
  await expect(tabs.nth(1)).toContainText('★');
  await expect(tabs.nth(0)).toContainText(winner);
  await expect(lit).toHaveCount(1);
});

test('copy a wheel and paste it into another one', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1180, height: 820 });
  await openApp(page);
  await page.locator('.nav-custom').click();
  const items = page.locator('.cw-item'),
    names = page.locator('.cw-text > span'),
    paste = page.locator('.cw-paste');
  await expect(paste).toBeDisabled();
  await page.locator('.cw-random').first().click();
  await expect(items).toHaveCount(7);
  const first = await names.allTextContents();
  await page.locator('.cw-copy').click();
  // a copy changes nothing, so there is nothing to undo
  await expect(page.locator('.cw-toast')).toHaveCount(1);
  await expect(page.locator('.cw-toast > button')).toHaveCount(1);

  await page.locator('.cw-tab-add').click();
  await expect(items).toHaveCount(0);
  await paste.click();
  await expect(names).toHaveText(first);
  await expect(page.locator('.cw-item.is-mcoc')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('pasted.png') });

  // five different champions at once, only on this wheel; undo takes them all off
  await page.locator('.cw-targets > button').first().click();
  await page.locator('.cw-random').last().click();
  await expect(items).toHaveCount(12);
  expect(new Set(await names.allTextContents()).size).toBe(12);
  await page.locator('.cw-toast > button').first().click();
  await expect(items).toHaveCount(7);

  // the two are independent: a change here does not touch the first; keys 1 and 2 switch
  await page.locator('.cw-del').first().click();
  await expect(items).toHaveCount(6);
  await page.keyboard.press('1');
  await expect(names).toHaveText(first);
  await page.keyboard.press('2');
  await expect(items).toHaveCount(6);
  // typing a digit in a field does not switch
  await page.locator('.champ-field-input').fill('');
  await page.locator('.champ-field-input').press('1');
  await expect(items).toHaveCount(6);
  await page.locator('.champ-field-input').fill('');

  // the copy outlives a reload and both wheels still spin
  await page.reload();
  if (!(await items.count())) await page.locator('.nav-custom').click();
  await expect(items).toHaveCount(6);
  await paste.click();
  await expect(items).toHaveCount(13);
  await page.locator('.cw-spin').click();
  await expect(page.locator('.cw-result')).toBeVisible();
  await page.locator('.cw-next').click();
  await expect(items).toHaveCount(7);
  await page.locator('.cw-spin').click();
  await expect(page.locator('.cw-result')).toBeVisible();
  expect(errors).toEqual([]);
});
