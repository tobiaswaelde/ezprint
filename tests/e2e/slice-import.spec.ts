import { expect, test } from '@playwright/test';
import { createSliced3mf } from '../utils/sliced-3mf';

test('fills a multi-plate print from a sliced 3MF file', async ({ page }) => {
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
  async function createRecord(resource: string, data: object) {
    const response = await page.request.post(`/api/${resource}`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const manufacturer = await createRecord('manufacturers', { name: 'Import maker' });
  const printer = await createRecord('printers', {
    name: 'Import printer',
    manufacturerId: manufacturer.id,
    purchasePrice: '100',
    expectedLifetimeHours: '1000',
    averagePowerWatts: 100,
  });
  for (const [name, type] of [
    ['Import plate', 'BUILD_PLATE'],
    ['Import hotend', 'HOTEND'],
  ])
    await createRecord('components', {
      name,
      type,
      purchasePrice: '10',
      expectedLifetimeHours: '1000',
      alwaysUsed: true,
      printerIds: [printer.id],
    });
  // Distinct colors keep this test independent of filaments created by other specs.
  const colors = [
    ['PLA', '#0D0E0F', 'IMPORT-1'],
    ['PETG', '#D0B0A0', 'IMPORT-2'],
  ] as const;
  for (const [material, colorHex, code] of colors) {
    // The application adds one initial spool per filament, which the form then selects by itself.
    const filament = await createRecord('filaments', {
      manufacturerId: manufacturer.id,
      material,
      colorName: code,
      colorHex,
      purchasePrice: '20',
      netWeightGrams: '1000',
    });
    // A second spool makes the choice ambiguous, so the user has to decide.
    if (material === 'PETG')
      await createRecord('spools', {
        filamentId: filament.id,
        code: 'IMPORT-SECOND',
        purchasePrice: '20',
        initialNetWeightGrams: '500',
      });
  }
  const plate = (index: number, seconds: number, lines: string) =>
    `<plate><metadata key="index" value="${index}"/><metadata key="prediction" value="${seconds}"/>${lines}</plate>`;
  const pla = '<filament id="1" type="PLA" color="#0D0E0F" used_m="4.10" used_g="12.25"/>';
  const petg = '<filament id="2" type="PETG" color="#D0B0A0FF" used_m="3.50" used_g="10.50"/>';
  const missing = '<filament id="3" type="PLA" color="#A1B2C3" used_m="1.00" used_g="3.00"/>';
  const file = await createSliced3mf(
    `<config>${plate(1, 5400, pla + petg + missing)}${plate(2, 1800, pla + missing)}</config>`,
    {
      settings: {
        filament_type: ['PLA', 'PETG', 'PLA'],
        filament_vendor: ['Generic', 'Generic', 'Import maker'],
        filament_settings_id: ['Generic PLA', 'Generic PETG', 'Import PLA Matte @Printer'],
        filament_cost: ['20', '20', '24.99'],
      },
    },
  );

  await page.goto('/prints?create=true');
  const dialog = page.getByRole('dialog');
  // Choose the printer first: imported plates inherit it even when the inventory holds several printers.
  await dialog.getByLabel('Printers', { exact: true }).click();
  await page.getByRole('option', { name: 'Import printer', exact: true }).click();
  await expect(dialog.getByLabel('Build plate', { exact: true })).toContainText('Import plate');
  await dialog.getByLabel('Import sliced 3MF file').setInputFiles({
    name: 'Imported box.gcode.3mf',
    mimeType: 'model/3mf',
    buffer: file,
  });
  await expect(dialog.getByText('Imported 2 plate(s).', { exact: false })).toBeVisible();
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Imported box');
  await expect(dialog.getByText('Too small', { exact: false })).toBeHidden();
  await expect(dialog.getByRole('group', { name: 'Part 2', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(
    dialog.getByRole('group', { name: 'Part 1', exact: true }).getByLabel('Minutes', { exact: true }),
  ).toHaveValue('30');
  const ambiguous = page.waitForResponse(
    (response) => response.url().endsWith('/api/prints/calculate') && response.status() === 422,
  );
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(dialog.getByText('From slicer: PETG · #D0B0A0')).toBeVisible();
  // One new record has to serve both plates that use the missing filament.
  const create = dialog.getByRole('button', { name: 'Create missing filament', exact: true });
  await expect(create).toHaveCount(2);
  await create.first().click();
  const filamentForm = page.getByRole('dialog').filter({ hasText: 'Prefilled from the sliced file.' }).last();
  await expect(filamentForm.getByLabel('Manufacturer', { exact: true })).toContainText('Import maker');
  await expect(filamentForm.getByLabel('Material', { exact: false })).toHaveValue('PLA Matte');
  await expect(filamentForm.getByLabel('Purchase price', { exact: false })).toHaveValue('24.99');
  await filamentForm.getByLabel('Color name', { exact: false }).fill('Synthetic Fog');
  await filamentForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(create).toHaveCount(0);
  await expect(dialog.getByText('Import maker PLA Matte - Synthetic Fog')).toHaveCount(2);
  await expect(dialog.getByLabel('Spools', { exact: true })).toHaveText([
    /1000 g/,
    /^\s*$/,
    /1000 g/,
    /1000 g/,
    /1000 g/,
  ]);
  await ambiguous;
  // Long spool codes must not push the imported weight out of the dialog.
  const weight = dialog.getByLabel('Used weight (g)', { exact: true }).first();
  const [weightBox, dialogBox] = [await weight.boundingBox(), await dialog.boundingBox()];
  expect(weightBox!.x + weightBox!.width).toBeLessThan(dialogBox!.x + dialogBox!.width);
  // Match the status code as a whole word: generated spool codes can contain the same digits.
  await expect(dialog.getByText(/\b422\b/)).toBeHidden();
  await dialog.getByLabel('Spools', { exact: true }).nth(1).click();
  await page.getByRole('option', { name: /^IMPORT-SECOND/ }).click();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(dialog.getByText('Total cost', { exact: true })).toBeVisible();
  const saved = page.waitForResponse(
    (response) => response.url().endsWith('/api/prints') && response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Save draft', exact: true }).click();
  const draft = await (await saved).json();
  expect(draft.totalDurationSeconds).toBe(7200);
  expect(
    draft.parts.map((part: { filamentUsages: { usedGrams: string }[] }) =>
      part.filamentUsages.map((line) => line.usedGrams),
    ),
  ).toEqual([
    ['12.25', '10.5', '3'],
    ['12.25', '3'],
  ]);
});
