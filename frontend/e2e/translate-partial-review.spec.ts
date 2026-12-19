import { test, expect, type Page } from '@playwright/test';

/**
 * Partial-batch review on /translate.
 *
 * Review Translations becomes available with 1+ translated strings and always
 * lists every string of the batch: translated ones in their own field,
 * untranslated ones still visible as pending. Skipped strings stay pending for
 * later, never discards translations that are already saved, and a reviewed
 * batch can always move on with Next Batch.
 */

const PO_CONTENT = `msgid ""
msgstr ""
"Project-Id-Version: test\\n"
"Language: my\\n"

msgid "Power Off"
msgstr ""

msgid "Suspend"
msgstr ""

msgid "Restart..."
msgstr ""

msgid "Log Out..."
msgstr ""

msgid "Install Updates"
msgstr ""

msgid "Remove Package"
msgstr ""

msgid "Open Terminal"
msgstr ""

msgid "Close Window"
msgstr ""

msgid "Search Files"
msgstr ""

msgid "System Settings"
msgstr ""
`;

/** Mock Gemini so no GOOGLE_API_KEY is needed. Translates whatever is requested. */
async function mockTranslateApi(page: Page) {
  await page.route('**/api/translate', async route => {
    const body = route.request().postDataJSON();
    const entries: Array<{ index: number; msgid: string }> = body.entries;
    await route.fulfill({
      json: {
        translations: entries.map(e => ({
          index: e.index,
          msgid: e.msgid,
          translated: `D${e.index} ${e.msgid} မြန်မာ`,
          qa_passed: true,
          qa_checks: [],
        })),
        summary: { total: entries.length, passed: entries.length, failed: 0 },
      },
    });
  });
}

async function uploadPo(page: Page) {
  await page.goto('/translate');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'messages.po',
    mimeType: 'text/x-gettext-translation',
    buffer: Buffer.from(PO_CONTENT),
  });
  await page.getByRole('button', { name: 'Upload & Parse' }).click();
  // The only progress figure: how many strings still have no translation.
  await expect(page.getByText('10 strings remaining')).toBeVisible();
  await expect(page.getByText(/strings remaining/)).toHaveCount(1);
  await expect(page.getByText(/Batch \d+ of \d+/)).toHaveCount(0);
  await expect(page.getByText(/confirmed$/)).toHaveCount(0);
}

/** Click a translated string in the current view and reset it back to pending. */
async function resetString(page: Page, label: string) {
  await page.getByText(label).first().click();
  await page.getByRole('button', { name: 'Reset' }).first().click();
}

test.describe('partial batch review', () => {
  test.beforeEach(async ({ page }) => {
    await mockTranslateApi(page);
  });

  test('Review Translations is unavailable while all 10 strings are empty', async ({ page }) => {
    await uploadPo(page);
    await expect(page.getByText('Power Off', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toHaveCount(0);
  });

  test('translating all 10 strings makes Review Translations available', async ({ page }) => {
    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toBeVisible();

    await page.getByRole('button', { name: 'Review Translations' }).click();
    await expect(page.getByText('D0 Power Off')).toBeVisible();
    await expect(page.getByText('D9 System Settings')).toBeVisible();
    // No status summary panel: the batch reads as "nothing left to translate".
    await expect(page.getByText('awaiting review')).toHaveCount(0);
    await expect(page.getByText('confirmed in batch')).toHaveCount(0);
    await expect(page.getByText('0 strings remaining')).toBeVisible();
    // Every string still waiting for a human check keeps the yellow indicator.
    await expect(page.locator('.badge-yellow', { hasText: 'Needs Review' })).toHaveCount(10);
  });

  test('a partially translated batch opens review with all 10 strings', async ({ page }) => {
    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();

    // Reset the long string at index 4 — it returns to pending and empties.
    await resetString(page, 'D4 Install Updates');

    // Every source string stays in review: the 9 translated ones keep their
    // text, the reset one stays visible as untranslated instead of vanishing.
    await expect(page.getByText('D3 Log Out...')).toBeVisible();
    await expect(page.getByText('D5 Remove Package')).toBeVisible();
    // .first(): the card is expanded by the reset, so the source text also
    // sits in the read-only editor.
    await expect(page.getByText('Install Updates', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Not translated yet')).toHaveCount(1);
    await expect(page.locator('.badge-yellow', { hasText: 'Needs Review' })).toHaveCount(9);
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(1);
    // The skipped string is not hidden: it comes back as the remaining count,
    // which is the only summary the page keeps.
    await expect(page.getByText('1 string remaining')).toBeVisible();
    await expect(page.getByText('Confirm Valid (0)')).toHaveCount(0);
  });

  test('confirming a partial batch keeps saved translations and leaves the skipped string pending', async ({ page }) => {
    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();

    await resetString(page, 'D4 Install Updates');

    // Confirm the 9 valid entries. Batch is not fully confirmed, so no auto-advance.
    await page.getByRole('button', { name: /Confirm Valid \(9\)/ }).click();
    await expect(page.locator('.badge-green', { hasText: 'Confirmed' })).toHaveCount(9);

    // Back in translate phase: saved translations survive, only 1 string left.
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeEnabled();

    // Re-translate the skipped string and review the whole batch again.
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toBeVisible();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await expect(page.getByText('D4 Install Updates').first()).toBeVisible();
    await expect(page.getByText('D0 Power Off').first()).toBeVisible();
  });

  test('review stays closed when the only "translation" was reset back to empty', async ({ page }) => {
    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();

    for (const label of ['D0 Power Off', 'D1 Suspend']) {
      await resetString(page, label);
    }
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toBeVisible();

    // Reset the rest from review until nothing is left translated.
    await page.getByRole('button', { name: 'Review Translations' }).click();
    for (let i = 2; i < 10; i++) {
      await resetString(page, `D${i} `);
    }
    // Nothing is translated any more, but no string is dropped from the list:
    // all 10 are still on screen, flagged as untranslated, with nothing to
    // confirm.
    await expect(page.getByText('Not translated yet')).toHaveCount(10);
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(10);
    await expect(page.getByRole('button', { name: /Confirm Valid/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Confirm All/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toHaveCount(0);
  });
});

/** A PO file whose first 7 strings are already translated by a human. */
const PO_MIXED = `msgid ""
msgstr ""
"Project-Id-Version: test\\n"
"Language: my\\n"

msgid "Power Off"
msgstr "ပါဝါပိတ်ရန်"

msgid "Suspend"
msgstr "ဆွဲခေါက်ရန်"

msgid "Restart..."
msgstr "ပြန်လည်စတင်ရန်"

msgid "Log Out..."
msgstr "ထွက်ရန်"

msgid "Install Updates"
msgstr "အသစ်များတင်ရန်"

msgid "Remove Package"
msgstr "ဖယ်ရှားရန်"

msgid "Open Terminal"
msgstr "တာမင်နယ်ဖွင့်ရန်"

msgid "Close Window"
msgstr ""

msgid "Search Files"
msgstr ""

msgid "System Settings"
msgstr ""
`;

test.describe('translation progress and review actions', () => {
  test.beforeEach(async ({ page }) => {
    await mockTranslateApi(page);
  });

  test('Review Translations stays disabled while a translation is running', async ({ page }) => {
    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();

    // One string of the batch goes back to pending.
    await resetString(page, 'D4 Install Updates');
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(page.getByText('1 string remaining')).toBeVisible();

    // Hold the next response open so the in-flight state is observable.
    await page.route('**/api/translate', async route => {
      const body = route.request().postDataJSON();
      const entries: Array<{ index: number; msgid: string }> = body.entries;
      await new Promise(resolve => setTimeout(resolve, 700));
      await route.fulfill({
        json: {
          translations: entries.map(e => ({
            index: e.index,
            msgid: e.msgid,
            translated: `D${e.index} ${e.msgid} မြန်မာ`,
            qa_passed: true,
            qa_checks: [],
          })),
          summary: { total: entries.length, passed: entries.length, failed: 0 },
        },
      });
    });

    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    // In flight: the busy label is showing and Review cannot be entered yet.
    await expect(page.getByText('Translating...')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review Translations' })).toBeDisabled();

    // Once the results are in the fields, Review opens again.
    await expect(page.getByRole('button', { name: 'Review Translations' })).toBeEnabled();
    // Nothing is left to translate, so Translate idles until a string resets.
    await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeDisabled();
    await expect(page.getByText('0 strings remaining')).toBeVisible();
  });

  test('a batch with nothing to confirm offers no confirm action at all', async ({ page }) => {
    await page.goto('/translate');
    await page.locator('input[type="file"]').setInputFiles({
      name: 'messages.po',
      mimeType: 'text/x-gettext-translation',
      buffer: Buffer.from(PO_MIXED),
    });
    await page.getByRole('button', { name: 'Upload & Parse' }).click();
    await expect(page.getByText('3 strings remaining')).toBeVisible();

    // The already-translated strings can be reviewed straight away.
    await page.getByRole('button', { name: 'Review Translations' }).click();

    await expect(page.getByText('Power Off')).toBeVisible();
    await expect(page.getByText('awaiting review')).toHaveCount(0);
    await expect(page.getByText('confirmed in batch')).toHaveCount(0);
    // Nothing is awaiting confirmation, so no zero-count action is rendered.
    await expect(page.getByRole('button', { name: /Confirm Valid/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Confirm All/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(page.getByRole('button', { name: 'Translate', exact: true })).toBeEnabled();
  });

  test('a partial API response fills every field it did return', async ({ page }) => {
    await page.route('**/api/translate', async route => {
      const body = route.request().postDataJSON();
      const entries: Array<{ index: number; msgid: string }> = body.entries;
      // The model answers for 8 of the 10 strings.
      const answered = entries.filter(e => e.index !== 8 && e.index !== 9);
      await route.fulfill({
        json: {
          translations: answered.map(e => ({
            index: e.index,
            msgid: e.msgid,
            translated: `D${e.index} ${e.msgid} မြန်မာ`,
            qa_passed: true,
            qa_checks: [],
          })),
          summary: { total: answered.length, passed: answered.length, failed: 0 },
        },
      });
    });

    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();

    // All ten fields are immediately editable in source order. The eight
    // answers land in their own field and the two skipped ones stay empty.
    const fields = page.locator('textarea:not([readonly])');
    await expect(fields).toHaveCount(10);
    await expect(fields.nth(0)).toHaveValue('D0 Power Off မြန်မာ');
    await expect(fields.nth(7)).toHaveValue('D7 Close Window မြန်မာ');
    await expect(fields.nth(8)).toHaveValue('');
    await expect(fields.nth(9)).toHaveValue('');
    await expect(fields.nth(8)).toHaveAttribute('placeholder', 'Click Translate to generate');
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(2);
    await expect(page.getByText('2 of 10 strings were not translated')).toBeVisible();
    await expect(page.getByText('2 strings remaining')).toBeVisible();

    // Nothing is marked translated that did not arrive.
    await expect(fields.nth(8)).not.toHaveValue(/D8/);
    await expect(fields.nth(9)).not.toHaveValue(/D9/);
  });

  test('failed strings are immediately editable as Pending and preserve manual entries', async ({ page }) => {
    await page.route('**/api/translate', async route => {
      const body = route.request().postDataJSON();
      const entries: Array<{ index: number; msgid: string }> = body.entries;
      const failed = entries.filter(e => e.index >= 7);
      const answered = entries.filter(e => e.index < 7);
      await route.fulfill({
        json: {
          translations: answered.map(e => ({
            index: e.index,
            msgid: e.msgid,
            translated: `D${e.index} ${e.msgid} မြန်မာ`,
            qa_passed: true,
            qa_checks: [],
          })),
          summary: { total: answered.length, passed: answered.length, failed: 0 },
          failed_indexes: failed.map(e => e.index),
          failures: failed.map(e => ({
            index: e.index,
            reason: 'the model mixed Burmese script into a S\'gaw Karen translation',
            kind: 'language',
          })),
        },
      });
    });

    await uploadPo(page);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();

    await expect(page.getByText('3 of 10 strings were not translated')).toBeVisible();
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(3);
    const fields = page.locator('textarea:not([readonly])');
    await expect(fields).toHaveCount(10);
    await expect(fields.nth(0)).toHaveValue('D0 Power Off မြန်မာ');
    await expect(fields.nth(7)).toHaveValue('');
    await expect(fields.nth(8)).toHaveValue('');
    await expect(fields.nth(9)).toHaveValue('');
    // Failed fields never contain fallback Burmese/mixed-script output.
    await expect(fields.nth(7)).not.toHaveValue(/[\u1000-\u109F]/);

    // Manual entry works immediately, without opening Review Translations.
    await fields.nth(7).fill('Manual translation 7 မြန်မာ');
    await fields.nth(8).fill('Manual translation 8 မြန်မာ');
    await expect(fields.nth(7)).toHaveValue('Manual translation 7 မြန်မာ');
    await expect(fields.nth(8)).toHaveValue('Manual translation 8 မြန်မာ');
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(1);
    await expect(page.locator('.badge-yellow', { hasText: 'Needs Review' })).toHaveCount(9);

    // Opening review keeps both the AI drafts and the manual entries.
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await expect(page.getByText('Manual translation 7')).toBeVisible();
    await expect(page.getByText('Manual translation 8')).toBeVisible();
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(fields.nth(7)).toHaveValue('Manual translation 7 မြန်မာ');
    await expect(fields.nth(8)).toHaveValue('Manual translation 8 မြန်မာ');
  });

  test('manual entries survive batch switches', async ({ page }) => {
    let call = 0;
    await page.route('**/api/translate', async route => {
      const body = route.request().postDataJSON();
      const entries: Array<{ index: number; msgid: string }> = body.entries;
      call += 1;
      const answered = call === 1 ? entries.filter(e => e.index < 7) : entries;
      await route.fulfill({
        json: {
          translations: answered.map(e => ({
            index: e.index,
            msgid: e.msgid,
            translated: `D${e.index} ${e.msgid} မြန်မာ`,
            qa_passed: true,
            qa_checks: [],
          })),
          summary: { total: answered.length, passed: answered.length, failed: 0 },
          failed_indexes: call === 1 ? entries.filter(e => e.index >= 7).map(e => e.index) : [],
        },
      });
    });

    await uploadPoOf(page, 12);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();

    const fields = page.locator('textarea:not([readonly])');
    await expect(fields).toHaveCount(10);
    await fields.nth(7).fill('Manual field 7 မြန်မာ');
    await fields.nth(8).fill('Manual field 8 မြန်မာ');

    await page.getByRole('button', { name: 'Review Translations' }).click();
    await expect(page.getByText('Manual field 7')).toBeVisible();
    await expect(page.getByText('Manual field 8')).toBeVisible();
    await page.getByRole('button', { name: /Confirm Valid \(9\)/ }).click();
    await page.getByRole('button', { name: 'Next Batch' }).click();

    await expect(page.getByText('String 10', { exact: true })).toBeVisible();
    await expect(page.getByText('String 19', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm All & Next Batch \(2\)/ }).click();

    await expect(page.getByText('Translation Complete!')).toBeVisible();
    // 7 AI drafts + 2 manual entries from batch 1, plus 2 from batch 2.
    await expect(page.getByText('11 strings confirmed and ready to export')).toBeVisible();
  });
});

/** A PO file whose strings are all untranslated: n strings, n/10 batches. */
const poOf = (n: number) =>
  ['msgid ""', 'msgstr ""', '"Project-Id-Version: test\\n"', '"Language: my\\n"', '']
    .concat(Array.from({ length: n }, (_, i) => `msgid "String ${i}"\nmsgstr ""\n`))
    .join('\n');

test.describe('batch-to-batch progress', () => {
  test.beforeEach(async ({ page }) => {
    await mockTranslateApi(page);
  });

  test('the remaining count carries across batches until the file is done', async ({ page }) => {
    await page.goto('/translate');
    await page.locator('input[type="file"]').setInputFiles({
      name: 'messages.po',
      mimeType: 'text/x-gettext-translation',
      buffer: Buffer.from(poOf(12)),
    });
    await page.getByRole('button', { name: 'Upload & Parse' }).click();
    await expect(page.getByText('12 strings remaining')).toBeVisible();

    // First batch: 10 of the 12 strings.
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByText('2 strings remaining')).toBeVisible();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm All & Next Batch \(10\)/ }).click();

    // The page moves on to the leftover strings instead of reporting totals.
    await expect(page.getByRole('button', { name: 'Review Translations' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByText('0 strings remaining')).toBeVisible();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm All & Next Batch \(2\)/ }).click();

    await expect(page.getByText('Translation Complete!')).toBeVisible();
    await expect(page.getByText('12 strings confirmed and ready to export')).toBeVisible();
  });
});

/** Upload a PO file with `n` untranslated strings. */
async function uploadPoOf(page: Page, n: number) {
  await page.goto('/translate');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'messages.po',
    mimeType: 'text/x-gettext-translation',
    buffer: Buffer.from(poOf(n)),
  });
  await page.getByRole('button', { name: 'Upload & Parse' }).click();
}

/** Answer every requested string except the indexes in `skipped`. */
async function mockPartialTranslate(page: Page, skipped: number[]) {
  await page.route('**/api/translate', async route => {
    const body = route.request().postDataJSON();
    const entries: Array<{ index: number; msgid: string }> = body.entries;
    const answered = entries.filter(e => !skipped.includes(e.index));
    await route.fulfill({
      json: {
        translations: answered.map(e => ({
          index: e.index,
          msgid: e.msgid,
          translated: `D${e.index} ${e.msgid} မြန်မာ`,
          qa_passed: true,
          qa_checks: [],
        })),
        summary: { total: answered.length, passed: answered.length, failed: 0 },
        failed_indexes: entries.filter(e => skipped.includes(e.index)).map(e => e.index),
      },
    });
  });
}

test.describe('a batch the AI only partly answers', () => {
  test('keeps all 10 strings, reviews them, and still reaches the next batch', async ({ page }) => {
    await mockPartialTranslate(page, [7, 8, 9]);
    await uploadPoOf(page, 20);
    await expect(page.getByText('20 strings remaining')).toBeVisible();

    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByText('3 of 10 strings were not translated')).toBeVisible();

    // Review accounts for all 10 source strings: 7 translated, 3 pending.
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await expect(page.getByText('String 0', { exact: true })).toBeVisible();
    await expect(page.getByText('String 9', { exact: true })).toBeVisible();
    await expect(page.locator('.badge-yellow', { hasText: 'Needs Review' })).toHaveCount(7);
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(3);
    await expect(page.getByText('Not translated yet')).toHaveCount(3);
    // Nothing has been reviewed yet, so there is nothing to move on from.
    await expect(page.getByRole('button', { name: 'Next Batch' })).toHaveCount(0);

    await page.getByRole('button', { name: /Confirm Valid \(7\)/ }).click();
    await expect(page.locator('.badge-green', { hasText: 'Confirmed' })).toHaveCount(7);

    // Reviewed and resolved — Next Batch appears even though 3 strings never
    // got an AI translation.
    await expect(page.getByRole('button', { name: 'Next Batch' })).toBeVisible();
    await page.getByRole('button', { name: 'Next Batch' }).click();

    // The next batch holds the next 10 strings, with no confirmed or
    // already-translated string carried over.
    await expect(page.getByRole('button', { name: 'Review Translations' })).toHaveCount(0);
    await expect(page.getByText('String 10', { exact: true })).toBeVisible();
    await expect(page.getByText('String 19', { exact: true })).toBeVisible();
    await expect(page.getByText('String 7', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/^D\d+ /)).toHaveCount(0);
    // The 3 skipped strings are still outstanding in the session.
    await expect(page.getByText('13 strings remaining')).toBeVisible();
  });

  test('retrying the skipped strings fills their own fields', async ({ page }) => {
    let call = 0;
    await page.route('**/api/translate', async route => {
      const body = route.request().postDataJSON();
      const entries: Array<{ index: number; msgid: string }> = body.entries;
      call += 1;
      const answered = call === 1
        ? entries.filter(e => e.index !== 7 && e.index !== 8 && e.index !== 9)
        : entries;
      await route.fulfill({
        json: {
          translations: answered.map(e => ({
            index: e.index,
            msgid: e.msgid,
            translated: `D${e.index} ${e.msgid} မြန်မာ`,
            qa_passed: true,
            qa_checks: [],
          })),
          summary: { total: answered.length, passed: answered.length, failed: 0 },
        },
      });
    });

    await uploadPoOf(page, 10);
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByText('3 of 10 strings were not translated')).toBeVisible();
    const fields = page.locator('textarea:not([readonly])');
    await expect(fields).toHaveCount(10);
    await expect(fields.nth(7)).toHaveValue('');
    await expect(fields.nth(8)).toHaveValue('');
    await expect(fields.nth(9)).toHaveValue('');
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(3);

    // Retry: only the 3 missing strings are sent, and each lands in its own
    // field — no result shifts onto a different source string.
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await expect(page.getByText('0 strings remaining')).toBeVisible();
    await expect(fields.nth(7)).toHaveValue('D7 String 7 မြန်မာ');
    await expect(fields.nth(8)).toHaveValue('D8 String 8 မြန်မာ');
    await expect(fields.nth(9)).toHaveValue('D9 String 9 မြန်မာ');
    await expect(page.locator('.badge-orange', { hasText: 'Pending' })).toHaveCount(0);
  });

  test('does not block the final, smaller batch from completing', async ({ page }) => {
    await mockPartialTranslate(page, [7, 8, 9]);
    await uploadPoOf(page, 12);
    await expect(page.getByText('12 strings remaining')).toBeVisible();

    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm Valid \(7\)/ }).click();
    await page.getByRole('button', { name: 'Next Batch' }).click();

    // The final batch holds the last 2 strings — fewer than the batch size.
    await expect(page.getByText('String 10', { exact: true })).toBeVisible();
    await expect(page.getByText('String 11', { exact: true })).toBeVisible();
    await expect(page.getByText('String 9', { exact: true })).toHaveCount(0);
    await expect(page.getByText('5 strings remaining')).toBeVisible();

    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm All & Next Batch \(2\)/ }).click();

    await expect(page.getByText('Translation Complete!')).toBeVisible();
    await expect(page.getByText('9 strings confirmed and ready to export')).toBeVisible();
  });
});

test.describe('current template filename in translation progress', () => {
  const ONE_PO = `msgid ""
msgstr ""
"Project-Id-Version: test\\n"
"Language: my\\n"

msgid "Power Off"
msgstr ""
`;

  test('shows No file selected for a demo session without an uploaded file', async ({ page }) => {
    await page.goto('/translate');
    await page.getByRole('button', { name: 'Try Demo' }).click();
    await expect(page.getByText('No file selected', { exact: true })).toBeVisible();
  });

  test('shows the uploaded .po filename immediately and never keeps a stale one', async ({ page }) => {
    await mockTranslateApi(page);
    await page.goto('/translate');
    await page.locator('input[type="file"]').setInputFiles({
      name: 'ubuntu-desktop-2026.po',
      mimeType: 'text/x-gettext-translation',
      buffer: Buffer.from(ONE_PO),
    });
    await page.getByRole('button', { name: 'Upload & Parse' }).click();

    const firstName = page.getByTitle('ubuntu-desktop-2026.po');
    await expect(firstName).toBeVisible();
    await expect(firstName).toContainText('ubuntu-desktop-2026.po');
    await expect(firstName.locator('svg')).toHaveCount(1);

    // Finish the session, start a new one and upload a different template.
    await page.getByRole('button', { name: 'Translate', exact: true }).click();
    await page.getByRole('button', { name: 'Review Translations' }).click();
    await page.getByRole('button', { name: /Confirm All & Next Batch \(1\)/ }).click();
    await expect(page.getByText('Translation Complete!')).toBeVisible();
    await page.getByRole('button', { name: 'Start New' }).click();

    await page.locator('input[type="file"]').setInputFiles({
      name: 'kde-settings-2026.po',
      mimeType: 'text/x-gettext-translation',
      buffer: Buffer.from(ONE_PO),
    });
    await page.getByRole('button', { name: 'Upload & Parse' }).click();

    await expect(page.getByTitle('kde-settings-2026.po')).toBeVisible();
    await expect(page.getByText('ubuntu-desktop-2026.po', { exact: true })).toHaveCount(0);
  });

  test('keeps a long filename full in the title/accessibility while truncating visually', async ({ page }) => {
    const longName = 'ubuntu-very-long-desktop-installer-template-name-for-testing-2026.po';
    await page.goto('/translate');
    await page.locator('input[type="file"]').setInputFiles({
      name: longName,
      mimeType: 'text/x-gettext-translation',
      buffer: Buffer.from(ONE_PO),
    });
    await page.getByRole('button', { name: 'Upload & Parse' }).click();

    const label = page.getByTitle(longName);
    await expect(label).toBeVisible();
    await expect(label).toContainText(longName);
    await expect(label.locator('.truncate')).toHaveClass(/truncate/);
  });
});
