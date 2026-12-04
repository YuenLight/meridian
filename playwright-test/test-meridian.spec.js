/**
 * Meridian Freight - Playwright checks for the remaining BUGFIX-REPORT items.
 *
 * Covers: consignee given/middle/surname, contact phone validation, structured
 * destination, and backward compatibility with the old single destination.
 *
 * The server must already be running on http://127.0.0.1:3000.
 * Run with:
 *   npx playwright test playwright-test/test-meridian.spec.js --reporter=line
 * If @playwright/test is only installed globally, set NODE_PATH first:
 *   $env:NODE_PATH = "$env:APPDATA\npm\node_modules"
 */

const { test, expect } = require('playwright/test');

const BASE = process.env.MERIDIAN_URL || 'http://127.0.0.1:3000';
const ADMIN = { email: 'admin@meridian.example', password: 'admin2026' };
const WAREHOUSE = { email: 'ops.dock@meridian.example', password: 'dock4471' };

/* Every parcel this suite creates is recorded by its tracking ID, because the
   ID cannot change while a test runs. Matching on the consignee name did not
   survive the admin edit test, which renames its parcel before cleanup ran, and
   the earlier version of that test edited whichever row sorted first - a seeded
   demo record. */
const createdParcels = [];

let serial = 0;
function trackingId() {
  // MF + 9 digits, unique per call and per run.
  serial += 1;
  const id = 'MF' + String(Date.now()).slice(-6) + String(serial).padStart(3, '0');
  createdParcels.push(id);
  return id;
}

async function signIn(page, account) {
  // The source sign-in page only navigates inside the single-file shell, so the
  // tests authenticate through the same API the form calls and open the console
  // page directly. The password path is still the real one.
  const response = await page.request.post(BASE + '/api/session', {
    data: { email: account.email, password: account.password },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto(BASE + '/console.html');
  await page.waitForSelector('#rail', { timeout: 10000 });
}

async function openModule(page, name) {
  await page.click('#rail button:has-text("' + name + '")');
  await page.waitForSelector('#work h1, #work .head__title', { timeout: 10000 });
}

/* The suite writes real parcels through the real API, so repeated runs used to
   leave a dock full of "Test User" rows and a customer with dozens of unread
   notices. Removing exactly the IDs this run created keeps the demo database
   readable without touching a seeded record or a parcel a person added. */
test.afterEach(async ({ page }) => {
  if (!createdParcels.length) return;

  const signIn = await page.request.post(BASE + '/api/session', { data: ADMIN });
  if (!signIn.ok()) return;

  while (createdParcels.length) {
    const id = createdParcels.pop();
    await page.request.delete(BASE + '/api/packages/' + encodeURIComponent(id));
  }
});

test.describe('Meridian Freight - remaining items', () => {
  test('admin parcel editor shows given, middle, surname, phone and destination parts', async ({ page }) => {
    await signIn(page, ADMIN);
    await openModule(page, 'Parcels');
    await page.waitForSelector('[data-edit]');
    await page.locator('[data-edit]').first().click();
    await page.waitForSelector('#parcel-form');

    for (const id of [
      'f-consignee-given', 'f-consignee-middle', 'f-consignee-surname',
      'f-destinationCountry', 'f-destinationRegion', 'f-destinationCity',
      'f-destinationStreet1', 'f-destinationStreet2', 'f-destinationZip',
      'f-phone',
    ]) {
      await expect(page.locator('#' + id)).toBeVisible();
    }

    // The existing record must prefill the fields rather than showing blanks.
    await expect(page.locator('#f-consignee-given')).not.toHaveValue('');
    await expect(page.locator('#f-email')).not.toHaveValue('');
  });

  test('warehouse registers a parcel with a middle name, phone and structured destination', async ({ page }) => {
    const id = trackingId();
    await signIn(page, WAREHOUSE);
    await openModule(page, 'Inbound');
    await page.waitForSelector('#inbound-form');

    await page.fill('#f-id', id);
    await page.fill('#f-consignee-given', 'Chun');
    await page.fill('#f-consignee-middle', 'Wai');
    await page.fill('#f-consignee-surname', 'Lam');
    await page.fill('#f-email', 'nadia@example.com');
    await page.fill('#f-phone', '+852 9876 5432');
    await page.fill('#f-destinationCountry', 'Hong Kong');
    await page.fill('#f-destinationRegion', 'New Territories');
    await page.fill('#f-destinationCity', 'Tsuen Wan');
    await page.fill('#f-destinationStreet1', '88 Sha Tsui Road');
    await page.fill('#f-destinationStreet2', 'Flat 12A');
    await page.fill('#f-destinationZip', '999077');
    await page.fill('#f-pieces', '2');
    await page.fill('#f-weight', '3.5');

    await page.click('#inbound-form button[type="submit"]');
    await expect(page.locator('#work .status[data-kind="ok"]')).toContainText('registered', { timeout: 10000 });
    await expect(page.locator('#inbound-rows')).toContainText(id);
    await expect(page.locator('#inbound-rows')).toContainText('Chun Wai Lam');
    await expect(page.locator('#inbound-rows')).toContainText('Hong Kong, New Territories, Tsuen Wan');
  });

  test('phone validation refuses letters and accepts digits with symbols', async ({ page }) => {
    const id = trackingId();
    await signIn(page, WAREHOUSE);
    await openModule(page, 'Inbound');
    await page.waitForSelector('#inbound-form');

    await page.fill('#f-id', id);
    await page.fill('#f-consignee-given', 'Test');
    await page.fill('#f-consignee-surname', 'User');
    await page.fill('#f-email', 'nadia@example.com');
    await page.fill('#f-phone', 'call me');
    await page.fill('#f-destinationCountry', 'Hong Kong');
    await page.fill('#f-pieces', '1');
    await page.fill('#f-weight', '1.0');

    await page.click('#inbound-form button[type="submit"]');
    await expect(page.locator('#err-phone')).toContainText('digits and symbols', { timeout: 5000 });

    // Correcting the phone lets the same form go through, proving the rule is
    // the only thing that was rejected.
    await page.fill('#f-phone', '+852 1234 5678');
    await page.click('#inbound-form button[type="submit"]');
    await expect(page.locator('#work .status[data-kind="ok"]')).toContainText('registered', { timeout: 10000 });
  });

  test('the old single-destination API payload is still accepted', async ({ page }) => {
    const id = trackingId();
    await signIn(page, WAREHOUSE);

    const response = await page.request.post(BASE + '/api/packages', {
      data: {
        id,
        consignee: 'Backward Compat',
        email: 'nadia@example.com',
        destination: 'Kowloon',
        pieces: 1,
        weight: 2.0,
        handling: 'Standard',
      },
    });
    expect(response.status()).toBe(201);

    const body = await response.json();
    const parcel = body.state.packages.find((p) => p.id === id);
    expect(parcel).toBeTruthy();
    expect(parcel.consignee).toBe('Backward Compat');
    expect(parcel.destination).toBe('Kowloon');
  });

  test('warehouse scans a barcode, the parcel is received, and the customer is notified', async ({ page }) => {
    const id = trackingId();

    await signIn(page, WAREHOUSE);

    // Register the parcel through the same API the inbound form calls, then
    // receive it the way the dock does: the barcode types the ID and Enter.
    const created = await page.request.post(BASE + '/api/packages', {
      data: {
        id,
        consignee: 'Scan Test',
        email: 'nadia@example.com',
        destinationCountry: 'Hong Kong',
        destinationCity: 'Kwai Chung',
        destinationStreet1: '1 Container Port Road',
        pieces: 1,
        weight: 2.4,
        handling: 'Standard',
      },
    });
    expect(created.status()).toBe(201);

    // The API call returns the new state to the caller, but this page still
    // holds the state it loaded at sign-in, so reload before scanning. A real
    // dock registers the parcel through the form and never sees this gap.
    await page.reload();
    await page.waitForSelector('#rail');
    await openModule(page, 'Inbound');
    await page.waitForSelector('#scan-form');

    // A scanner is a keyboard: on entering Inbound the scan field must already
    // have focus, otherwise the first label of the day goes into the manual
    // registration form instead.
    await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement.id))
      .toBe('f-scan');

    // The dock scans from the table, so the recent inbound row must carry a
    // compact label as well as the scan panel above it.
    const row = page.locator('#inbound-rows tr').filter({ hasText: id });
    await expect(row.locator('.barcode--sm svg')).toHaveCount(1);

    await page.fill('#f-scan', id);
    await page.press('#f-scan', 'Enter');
    await expect(page.locator('#work .status[data-kind="ok"]'))
      .toContainText('received at the dock', { timeout: 10000 });

    const state = await (await page.request.get(BASE + '/api/state')).json();
    const parcel = state.state.packages.find((p) => p.id === id);
    expect(parcel.status).toBe('received');
    const last = parcel.history[parcel.history.length - 1];
    expect(last.label).toBe('Package received at the dock');
    expect(last.place).toBe('Kwai Chung T4');

    // A second read of the same label must not add a second checkpoint.
    const steps = parcel.history.length;
    await page.fill('#f-scan', id);
    await page.press('#f-scan', 'Enter');
    await expect(page.locator('#work .status[data-kind="info"]'))
      .toContainText('already received', { timeout: 10000 });

    const again = await (await page.request.get(BASE + '/api/state')).json();
    expect(again.state.packages.find((p) => p.id === id).history.length).toBe(steps);

    // The notification is derived from that checkpoint, so the customer's own
    // session must show it without any extra write.
    const customerContext = await page.context().browser().newContext();
    const customerPage = await customerContext.newPage();
    await signIn(customerPage, { email: 'nadia@example.com', password: 'parcel2026' });
    await openModule(customerPage, 'Notifications');
    await expect(customerPage.locator('#work'))
      .toContainText(id + ' Package received at the dock', { timeout: 10000 });
    await customerContext.close();
  });

  test('warehouse opens the camera and receives a parcel from the Code 128 label', async ({ page }) => {
    const id = trackingId();

    await signIn(page, WAREHOUSE);
    const created = await page.request.post(BASE + '/api/packages', {
      data: {
        id,
        consignee: 'Camera Test',
        email: 'nadia@example.com',
        destination: 'Kwai Chung',
        pieces: 1,
        weight: 1.8,
        handling: 'Standard',
      },
    });
    expect(created.status()).toBe(201);

    /* The browser bundled here has no real dock camera and no BarcodeDetector.
       Feed the app a canvas stream: blank at first so the close button can be
       checked, then the label's own <rect> bars once the real read is wanted.
       Painting the bars directly avoids SVG rasterisation snapping a narrow
       space shut and turning two bars into one. */
    await page.addInitScript((parcelId) => {
      window.__testShowLabel = false;
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async function () {
          const canvas = document.createElement('canvas');
          canvas.width = 704;
          canvas.height = 160;
          const ctx = canvas.getContext('2d');
          const draw = () => {
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            if (!window.__testShowLabel) return;
            const label = document.querySelector('svg[aria-label="Code 128 barcode for tracking ID ' + parcelId + '"]');
            if (!label) return;
            const group = label.querySelector('g');
            const offset = /translate\(([-\d.]+)/.exec(group.getAttribute('transform') || '');
            const dx = offset ? Number(offset[1]) : 0;
            ctx.fillStyle = '#111';
            Array.prototype.forEach.call(label.querySelectorAll('rect'), (rect) => {
              ctx.fillRect(
                (dx + Number(rect.getAttribute('x'))) * 4,
                0,
                Number(rect.getAttribute('width')) * 4,
                canvas.height
              );
            });
          };
          draw();
          setInterval(draw, 100);
          return canvas.captureStream(15);
        },
      });
    }, id);

    await page.reload();
    await page.waitForSelector('#rail');
    await openModule(page, 'Inbound');
    await page.waitForSelector('#scan-form');

    await expect(page.locator('[data-camera-open]')).toBeVisible();
    await page.click('[data-camera-open]');
    await expect(page.locator('#camera-modal')).toBeVisible();
    await expect(page.locator('#camera-status')).not.toHaveText('Requesting camera access…', { timeout: 10000 });

    // Closing must release the viewfinder and put focus back on the manual field.
    await page.click('#camera-modal button[data-camera-close]');
    await expect(page.locator('#camera-modal')).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement.id))
      .toBe('f-scan');

    await page.evaluate(() => { window.__testShowLabel = true; });
    await page.click('[data-camera-open]');
    await expect(page.locator('#work .status[data-kind="ok"]'))
      .toContainText('received at the dock', { timeout: 15000 });
    await expect(page.locator('#camera-modal')).toBeHidden();

    const state = await (await page.request.get(BASE + '/api/state')).json();
    const parcel = state.state.packages.find((p) => p.id === id);
    expect(parcel.status).toBe('received');
    expect(parcel.history[parcel.history.length - 1].label).toBe('Package received at the dock');
  });

  test('admin edits the middle name and phone of an existing parcel', async ({ page }) => {
    const id = trackingId();

    await signIn(page, ADMIN);

    // Edit a parcel this test created. The first row in the table used to be
    // whatever happened to sort first, which on a fresh seed was a real demo
    // record - the test then renamed it and nobody noticed.
    const created = await page.request.post(BASE + '/api/packages', {
      data: {
        id,
        consignee: 'Edit Test',
        email: 'nadia@example.com',
        destination: 'Kowloon',
        pieces: 1,
        weight: 1.5,
        handling: 'Standard',
      },
    });
    expect(created.status()).toBe(201);

    await page.reload();
    await page.waitForSelector('#rail');
    await openModule(page, 'Parcels');
    await page.waitForSelector('[data-edit]');

    await page.locator('[data-edit="' + id + '"]').click();
    await page.waitForSelector('#parcel-form');

    await page.fill('#f-consignee-middle', 'M.');
    await page.fill('#f-phone', '+852 5555 6666');
    await page.click('#parcel-form button[type="submit"]');
    await expect(page.locator('#work .status[data-kind="ok"]')).toContainText('saved', { timeout: 10000 });

    // Reopen a fresh page and the same record to confirm the server returned
    // the values, not just the form that was already on screen.
    await page.reload();
    await page.waitForSelector('#rail');
    await openModule(page, 'Parcels');
    await page.locator('[data-edit="' + id + '"]').click();
    await page.waitForSelector('#parcel-form');
    await expect(page.locator('#f-consignee-middle')).toHaveValue('M.');
    await expect(page.locator('#f-phone')).toHaveValue('+852 5555 6666');
  });
});
