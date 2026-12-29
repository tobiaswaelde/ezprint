import { expect, test } from '@playwright/test';
import { barcodePhoto } from '../utils/barcode-photo';
import { fakeCamera } from '../utils/fake-camera';

const batch = { text: 'AB12345678', format: 'Code128' } as const;

type ParametersAfterBrowser = Parameters<typeof barcodePhoto> extends [unknown, ...infer Rest] ? Rest : never;

test('creates and recognizes filaments from barcode photos', async ({ page, browser }) => {
  await page.goto('/');
  const setupHeading = page.getByRole('heading', { name: 'Ersteinrichtung' });
  const loginHeading = page.getByRole('heading', { name: 'Anmelden' });
  await expect(setupHeading.or(loginHeading)).toBeVisible();
  if (await setupHeading.isVisible()) {
    await page.getByLabel('Anzeigename').fill('Browser Test');
    await page.getByLabel('E-Mail').fill('browser@example.test');
    await page.getByLabel('Passwort').fill('browser-test-password-123');
    await page.getByLabel('Strompreis pro kWh').fill('0.32');
    await page.getByRole('button', { name: 'Ersteinrichtung' }).click();
  } else {
    await page.getByLabel('E-Mail').fill('browser@example.test');
    await page.getByLabel('Passwort').fill('browser-test-password-123');
    await page.getByRole('button', { name: 'Anmelden' }).click();
  }
  await expect(
    page.getByRole('button', { name: /^(Globale Suche öffnen|Open global search)/ }),
  ).toBeVisible();
  const origin = new URL(page.url()).origin;
  const preferences = await page.request.patch('/api/auth/preferences', {
    headers: { origin },
    data: { locale: 'en-US' },
  });
  expect(preferences.ok()).toBe(true);

  await page.goto('/filaments');
  await page.getByRole('button', { name: 'Scan barcode', exact: true }).click();
  const dialog = page.getByRole('dialog').first();
  await expect(dialog.getByRole('button', { name: 'Open camera' })).toBeHidden();
  const photo = dialog.getByLabel('Take or choose a photo');
  const upload = async (...[codes, options]: ParametersAfterBrowser) =>
    photo.setInputFiles({
      name: 'box.jpg',
      mimeType: 'image/jpeg',
      buffer: await barcodePhoto(browser, codes, options),
    });

  await upload([batch]);
  await expect(
    dialog.getByText('Only a batch or shipping code was recognized', { exact: false }),
  ).toBeVisible();

  // The batch code next to the product number must not get in the way.
  await upload([{ text: '6975337032106', format: 'EAN13' }, batch]);
  await expect(dialog.getByText('Bambu Lab PLA Metal')).toBeVisible();
  await dialog.getByRole('button', { name: 'Create Bambu Lab PLA Metal Copper Brown' }).click();
  const form = page.getByRole('dialog').filter({ hasText: 'Net weight (g)' }).last();
  await expect(form.getByLabel('Material', { exact: false })).toHaveValue('PLA Metal');
  await expect(form.getByLabel('Color name', { exact: false })).toHaveValue('Copper Brown');
  await form.getByRole('button', { name: 'Create Manufacturer', exact: true }).click();
  const manufacturer = page.getByRole('dialog').last();
  await expect(manufacturer.getByLabel('Name', { exact: false })).toHaveValue('Bambu Lab');
  await manufacturer.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(form.getByLabel('Manufacturer', { exact: true })).toContainText('Bambu Lab');
  await form.getByLabel('Purchase price', { exact: false }).fill('29.99');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('You can scan the next box.', { exact: false })).toBeVisible();

  // Bambu Lab prints the number as a low Code 128, which a slight tilt makes hard to read.
  await upload([{ text: '6975337032106', format: 'Code128' }], { cut: 65, transform: 'rotate(-13deg)' });
  await expect(
    dialog.getByText('Already in your inventory: Bambu Lab PLA Metal - Copper Brown'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Add a spool', exact: true }).click();
  const spool = page.getByRole('dialog').last();
  await expect(spool.getByLabel('Purchase price', { exact: false })).toHaveValue('29.99');
  await spool.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('You can scan the next box.', { exact: false })).toBeVisible();
  const spools = await (await page.request.get('/api/spools?search=PLA%20Metal%20-%20Copper')).json();
  expect(spools.total).toBe(2);

  // A code missing from the catalog is learned; its 13-digit spelling then finds the same filament.
  const number = dialog.getByLabel('Barcode number', { exact: true });
  const lookUp = dialog.getByRole('button', { name: 'Look up', exact: true });
  await number.fill('036000291453');
  await lookUp.click();
  await expect(dialog.getByText('This is not a valid barcode number', { exact: false })).toBeVisible();
  await number.fill('036000291452');
  await lookUp.click();
  await expect(dialog.getByText('This barcode is not known yet', { exact: false })).toBeVisible();
  await dialog.getByLabel('Or assign the code to an existing filament').click();
  await page.getByRole('option', { name: 'Bambu Lab PLA Metal - Copper Brown' }).click();
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
  await upload([{ text: '0036000291452', format: 'EAN13' }]);
  await expect(
    dialog.getByText('Already in your inventory: Bambu Lab PLA Metal - Copper Brown'),
  ).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-Mail').fill('browser@example.test');
    await page.getByLabel('Passwort').fill('browser-test-password-123');
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.waitForURL((url) => url.pathname !== '/login');
  });

  test('scans with the live camera without taking a photo', async ({ page, browser }) => {
    await fakeCamera(page, [
      await barcodePhoto(browser, [batch], { barWidth: 400 }),
      await barcodePhoto(browser, [{ text: '6937285513588', format: 'EAN13' }], { barWidth: 400 }),
    ]);
    const tracks = () =>
      page.evaluate(() =>
        (window as unknown as { fakeCameraTracks: MediaStreamTrack[] }).fakeCameraTracks.map(
          (track) => track.readyState,
        ),
      );
    await page.goto('/filaments');
    await page.getByRole('button', { name: 'Scan barcode', exact: true }).tap();
    await expect(page.getByText('This is a batch or shipping code.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Close camera', exact: true }).tap();
    await expect.poll(tracks).toEqual(['ended']);

    await page.getByRole('button', { name: 'Scan with camera', exact: true }).tap();
    await expect(page.getByText('Bambu Lab PETG Matte')).toBeVisible();
    await expect(page.getByLabel('Camera picture')).toBeHidden();
    await expect.poll(tracks).toEqual(['ended', 'ended']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // Closing the dialog must release a running camera as well.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Scan barcode', exact: true }).tap();
    await expect(page.getByLabel('Camera picture')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await tracks()).every((state) => state === 'ended')).toBe(true);
  });

  test('falls back to a photo when the camera is not allowed', async ({ page, browser }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await page.goto('/filaments');
    await page.getByRole('button', { name: 'Scan barcode', exact: true }).tap();
    await expect(page.getByText('Camera access is not allowed.', { exact: false })).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open camera', exact: true }).tap();
    const camera = await chooser;
    expect(await camera.element().getAttribute('capture')).toBe('environment');
    await camera.setFiles({
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      buffer: await barcodePhoto(browser, [{ text: '6937285513588', format: 'EAN13' }]),
    });
    await expect(page.getByText('Bambu Lab PETG Matte')).toBeVisible();
  });
});
