// Closure patch: A-01 Users (Admin, FR-SC-03) and the Audit screen (Auditor, FR-AU-01) in the browser, on the live API.
// The Admin creates an account, sees its temporary password once, changes its roles and scope, deactivates it, and
// cannot edit their own row; the Auditor reads the change with before and after values. Run on a sandbox database.
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const tag = Date.now().toString(36);
const email = `ui-${tag}@wethaq.demo`;

async function signIn(page: Page, who: string) {
  await page.goto('/portal/ops/login');
  await page.getByLabel('Email').fill(who);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('operation-center')).toBeVisible();
}

test('Admin manages an account; Auditor reads the change', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, 'admin@wethaq.demo');
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('heading', { name: 'Users and roles' })).toBeVisible();
  // the Admin's own row has no Edit button
  const own = page.getByRole('row').filter({ hasText: 'admin@wethaq.demo' });
  await expect(own.getByText('Your account')).toBeVisible();
  await expect(own.getByRole('button')).toHaveCount(0);
  // only the combinations of the matrix are offered
  const options = await page.locator('#nu-roles option').allTextContents();
  expect(options).toContain('Requester + Receiver (Unit portal)');
  expect(options.filter(o => o.includes('+'))).toEqual(['Requester + Receiver (Unit portal)']);
  // create a Procurement account
  await page.getByLabel('Name').fill(`UI Test ${tag}`);
  await page.getByLabel('Email').fill(email);
  await page.locator('#nu-roles').selectOption({ label: 'Procurement (Operations portal)' });
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('temporary-password')).toHaveText(/^[A-Za-z0-9_-]{12}$/);
  await page.getByRole('button', { name: 'I have given it to the user' }).click();
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('Procurement');
  // change it to Requester + Receiver of a unit
  await row.getByRole('button', { name: /Edit/ }).click();
  const editor = page.getByLabel(`Edit UI Test ${tag}`);
  await editor.getByLabel('Roles').selectOption({ label: 'Requester + Receiver (Unit portal)' });
  await editor.getByLabel('Unit').selectOption('LOC-DS');
  await editor.getByRole('button', { name: 'Save roles and scope' }).click();
  await expect(editor.getByRole('status')).toContainText('Roles and scope saved');
  await expect(page.getByRole('row').filter({ hasText: email }).first()).toContainText('Receiver + Requester');
  // deactivate
  await editor.getByRole('button', { name: 'Deactivate account' }).click();
  await expect(editor.getByRole('status')).toContainText('Account deactivated');
  await expect(page.getByRole('row').filter({ hasText: email }).first()).toContainText('Deactivated');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, 'auditor1@wethaq.demo');
  await page.getByRole('link', { name: 'Audit' }).click();
  await expect(page.getByRole('heading', { name: 'Permission changes' })).toBeVisible();
  const changes = page.getByRole('row').filter({ hasText: `UI Test ${tag}` });
  await expect(changes.filter({ hasText: 'Account created' })).toHaveCount(1);
  await expect(changes.filter({ hasText: 'Access changed' })).toHaveCount(2);
  await expect(changes.filter({ hasText: 'Receiver + Requester' }).last()).toContainText('Procurement');   // newest first: the last is the role change
  await page.getByRole('button', { name: 'Operation records' }).click();
  await expect(page.getByRole('heading', { name: 'Operation records' })).toBeVisible();
  await page.getByRole('button', { name: 'Integrity findings' }).click();
  await expect(page.getByRole('heading', { name: 'Integrity findings' })).toBeVisible();
  await page.getByRole('radio', { name: 'All' }).check();
  await expect(page.getByRole('table').or(page.getByText('No findings.'))).toBeVisible();
  // the Auditor has no Users screen
  await page.goto('/portal/ops/admin/users');
  await expect(page.getByText('Not found or not available to you.')).toBeVisible();
});
