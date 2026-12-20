import { expect, test } from '@playwright/test';

// Seeded accounts (database/seeds/seed.js).
const PASSWORD = 'EventFlow!2026';
const ORGANIZER = 'organizer@northbridge.test';
const PARTICIPANT = 'participant@northbridge.test';
const STAFF = 'staff@northbridge.test';

const local = (offsetMs) => new Date(Date.now() + offsetMs).toISOString().slice(0, 16); // UTC wall time
const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function signIn(page, email) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe.configure({ mode: 'serial' });

test('organizer publishes, participant registers, staff checks in, organizer sees analytics', async ({ browser }) => {
  const title = `E2E Robotics Workshop ${Date.now()}`;

  // --- Organizer: create a draft through the 4-step editor, assign staff, publish ---
  const organizer = await (await browser.newContext()).newPage();
  await signIn(organizer, ORGANIZER);
  await organizer.goto('/organizer/events/new');
  await organizer.getByLabel('Title').fill(title);
  await organizer.getByLabel('Category').selectOption('WORKSHOP');
  await organizer.getByLabel('Location').fill('Lab 3');
  await organizer.getByLabel('Description').fill('<script>alert(1)</script> Build a line-following robot.');
  await organizer.getByRole('button', { name: 'Next' }).click();
  await organizer.getByLabel('Event time zone').selectOption('UTC');
  await organizer.getByLabel('Starts').fill(local(10 * DAY));
  await organizer.getByLabel('Ends').fill(local(10 * DAY + 3 * HOUR));
  await organizer.getByLabel('Registration opens').fill(local(-HOUR));
  await organizer.getByLabel('Registration closes').fill(local(9 * DAY));
  await organizer.getByRole('button', { name: 'Next' }).click();
  await organizer.getByLabel('Capacity').fill('2');
  await organizer.getByRole('button', { name: 'Next' }).click();
  await organizer.getByRole('button', { name: 'Create draft' }).click();
  await expect(organizer).toHaveURL(/\/organizer\/events\/evt_\d+\/edit/);
  const eventId = organizer.url().match(/evt_\d+/)[0];
  await expect(organizer.getByText('DRAFT').first()).toBeVisible();

  await organizer.getByLabel('Staff email').fill(STAFF);
  await organizer.getByRole('button', { name: 'Assign' }).click();
  await expect(organizer.getByText(STAFF)).toBeVisible();

  await organizer.getByRole('region', { name: 'Lifecycle' }).getByRole('button', { name: 'Publish' }).click();
  await organizer.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(organizer.getByText('PUBLISHED').first()).toBeVisible();

  // --- Participant: find it in the public catalog and register (idempotent request key) ---
  const participant = await (await browser.newContext()).newPage();
  await signIn(participant, PARTICIPANT);
  await participant.goto('/');
  await participant.getByRole('link', { name: title }).click();
  await expect(participant.getByText('2 of 2 seats available')).toBeVisible();
  // Description HTML is rendered as text, never executed.
  await expect(participant.getByText('<script>alert(1)</script> Build a line-following robot.')).toBeVisible();
  await participant.getByLabel('I accept the event terms and the cancellation policy.').check();
  await participant.getByRole('button', { name: 'Register' }).click();
  await expect(participant.getByRole('link', { name: 'Go to My tickets' })).toBeVisible();

  await participant.goto('/me');
  const card = participant.locator('li, article').filter({ hasText: title }).first();
  await card.getByRole('button', { name: 'Show QR ticket' }).click();
  const code = (await participant.getByTestId('ticket-code').textContent()).trim();
  expect(code.length).toBeGreaterThan(20);

  // --- Staff: check in with the manual code, then detect the duplicate and a forged code ---
  const staff = await (await browser.newContext()).newPage();
  await signIn(staff, STAFF);
  await staff.goto('/staff');
  await staff.locator('li').filter({ hasText: title }).getByRole('link', { name: 'Open check-in console' }).click();
  await expect(staff).toHaveURL(new RegExp(`/staff/events/${eventId}`));
  const codeInput = staff.getByRole('textbox', { name: 'Ticket code' });
  await codeInput.fill(code);
  await staff.getByRole('button', { name: 'Check in' }).click();
  await expect(staff.getByText('Admitted')).toBeVisible();
  await codeInput.fill(code);
  await staff.getByRole('button', { name: 'Check in' }).click();
  await expect(staff.getByText('Already checked in')).toBeVisible();
  await codeInput.fill(`${code.slice(0, -4)}AAAA`);
  await staff.getByRole('button', { name: 'Check in' }).click();
  await expect(staff.getByText('Invalid ticket')).toBeVisible();

  // --- Participant sees the check-in; organizer sees it in analytics ---
  await participant.reload();
  await expect(participant.getByText(/Checked in/).first()).toBeVisible();

  await organizer.goto(`/organizer/events/${eventId}/analytics`);
  const stat = (label) => organizer.getByText(label, { exact: true }).locator('xpath=following-sibling::p[1]');
  await expect(stat('Checked in')).toHaveText('1');
  await expect(stat('Registrations')).toHaveText('1');
  await expect(stat('Attendance rate')).toHaveText('100.0%');
});

test('a participant outside the allowed email domain is told they are not eligible', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('guest@example.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/');
  await page.getByRole('link', { name: 'Morning 5K Fun Run' }).click();
  await expect(page.getByText('Only @northbridge.test accounts can register')).toBeVisible();
});

test('protected pages redirect anonymous users to sign in', async ({ page }) => {
  await page.goto('/organizer');
  await expect(page).toHaveURL(/\/login/);
});
