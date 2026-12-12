import { ptPT } from '../src/i18n/pt-PT.ts';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_A, USER_B } from './users.ts';

// Eu → Rotina da casa (spec 029c). Every write is an idempotent set, so reruns are safe; the
// journey runs on `mobile-360` only (the second browser context and the shared household doc).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.routine;
const MARKER = `e2e-sick-${Math.random().toString(36).slice(2, 10)}`;

const groupName = (day: string, who: string) =>
  r.pattern.group.replace('{refeicao}', r.meal.lunch).replace('{dia}', day).replace('{nome}', who);

/** Waits for the household write `act` triggers to succeed and the section to say so. */
async function savedIn(page: Page, section: string, act: () => Promise<void>) {
  const done = page.waitForResponse(
    (res) =>
      res.url().endsWith('/api/household/context/ops') &&
      res.request().method() === 'POST' &&
      res.ok(),
  );
  await act();
  await done;
  await expect(
    page.getByRole('region', { name: section }).getByText(r.status.saved, { exact: true }),
  ).toBeVisible();
}

/** Page text and title outside the viewer's own "Só para ti" (whose heading is "Doente"). */
async function textOutsideOwn(page: Page): Promise<string> {
  const own = page.getByRole('region', { name: r.sick.title });
  await expect(own).toBeVisible();
  const ownText = await own.innerText();
  const all = await page.locator('body').innerText();
  expect(all).toContain(ownText);
  return all.replace(ownText, '') + (await page.title());
}

test.describe('Rotina da casa', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A sets equipment; B sets own lunch; the partner sees it', async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/eu');
      await a.getByRole('main').getByRole('link', { name: r.row, exact: true }).click();
      await expect(a).toHaveURL(/\/eu\/rotina$/);
      await expect(a.locator('h1')).toHaveText(r.title);
      await expect(a.locator('h1')).toBeFocused();
      await expect(
        a.getByRole('navigation').getByRole('link', { name: ptPT.nav.me, exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      // The household doc is shared across projects and reruns: toggle from whatever it is now.
      const oven = () => a.getByRole('checkbox', { name: ptPT.equipment.oven });
      const had = await oven().isChecked();
      await savedIn(a, r.equipment.title, () => oven().setChecked(!had, { force: true }));
      await a.reload();
      await expect(oven()).toBeChecked({ checked: !had });
      await savedIn(a, r.equipment.title, () => oven().setChecked(had, { force: true }));

      const b = await ctxB.newPage();
      await b.goto('/eu/rotina');
      const bGroup = b.getByRole('group', { name: groupName('segunda', USER_B.name) });
      const lunchbox = bGroup.getByRole('radio', { name: r.attendance.lunchbox });
      // A failed earlier run may have left it set: start from home.
      if (await lunchbox.isChecked()) {
        await savedIn(b, r.pattern.title, () =>
          bGroup.getByRole('radio', { name: r.attendance.home }).check({ force: true }),
        );
      }
      await savedIn(b, r.pattern.title, () => lunchbox.check({ force: true }));
      await a.reload();
      await expect(
        a
          .getByRole('group', { name: groupName('segunda', USER_B.name) })
          .getByRole('radio', { name: r.attendance.lunchbox }),
      ).toBeChecked();
      // Leave the household as we found it for reruns.
      await savedIn(b, r.pattern.title, () =>
        bGroup.getByRole('radio', { name: r.attendance.home }).check({ force: true }),
      );

      await a.reload();
      await expect(
        a
          .getByRole('group', { name: groupName('segunda', USER_B.name) })
          .getByRole('radio', { name: r.attendance.home }),
      ).toBeChecked();
      expect(baseURL).toBeTruthy();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A sets the rhythm; B sees the cooking minutes A sets', async ({ browser }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/eu/rotina');
      const kind = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
      const kinds = Object.values(r.rhythm.kind);
      const batch = r.rhythm.kind.batch;
      await expect(kind(a, batch)).toBeVisible();
      let original: string = batch;
      for (const name of kinds) if (await kind(a, name).isChecked()) original = name;
      // Already on batch: leave it first so choosing it below is a real write.
      if (original === batch) {
        await savedIn(a, r.rhythm.title, () =>
          kind(a, r.rhythm.kind.everyMeal).check({ force: true }),
        );
      }
      await savedIn(a, r.rhythm.title, () => kind(a, batch).check({ force: true }));
      const day = (name: string) => a.getByRole('checkbox', { name, exact: true });
      // Domingo first, so the usual toggle is the same one as before.
      const names = [ptPT.weekdays.long.sun, ...Object.values(ptPT.weekdays.long).slice(0, 6)];
      const states = await Promise.all(names.map((name) => day(name).isChecked()));
      const count = states.filter(Boolean).length;
      // Batch needs 1-3 days: with fewer than 3 check an unchecked day, with 3 uncheck one.
      const index = count < 3 ? states.indexOf(false) : states.indexOf(true);
      const toggled = day(names[index] ?? '');
      const was = states[index] ?? false;
      await savedIn(a, r.rhythm.title, () => toggled.setChecked(!was, { force: true }));
      await a.reload();
      await expect(kind(a, batch)).toBeChecked();
      await expect(toggled).toBeChecked({ checked: !was });
      await savedIn(a, r.rhythm.title, () => toggled.setChecked(was, { force: true }));
      // Restore the exact starting kind. Batch days stay as the app prefilled them (Sunday) when
      // the household had none: the UI cannot clear them outside batch, and they are ignored.
      await savedIn(a, r.rhythm.title, () => kind(a, original).check({ force: true }));
      await a.reload();
      await expect(kind(a, original)).toBeChecked();

      const dinner = (page: Page) =>
        page.getByRole('group', {
          name: r.cooking.group.replace('{refeicao}', r.meal.dinner).replace('{dia}', 'segunda'),
          exact: true,
        });
      const minutes = (page: Page) =>
        dinner(page).getByRole('combobox', { name: r.cooking.minutes });
      const before = await minutes(a).inputValue();
      const target = before === '90' ? '60' : '90';
      await minutes(a).focus();
      await savedIn(a, r.cooking.title, async () => {
        await minutes(a).selectOption(target);
      });
      const b = await ctxB.newPage();
      await b.goto('/eu/rotina');
      await expect(minutes(b)).toHaveValue(target);
      await savedIn(a, r.cooking.title, async () => {
        await minutes(a).selectOption(before);
      });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test("A's one-off dinner and Pouco tempo next week; B sees them; Repor restores", async ({
    browser,
  }, testInfo) => {
    // Projects run in parallel against one shared household document: this journey toggles
    // the same cells, so only one engine may run it (the first one stays authoritative).
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      // Next Wednesday: the server's week start (a Monday) + 9 days.
      const res = await ctxA.request.get('/api/household/context');
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { week: { days: { date: string }[] } };
      const monday = body.week.days[0]?.date ?? '';
      expect(monday).not.toBe('');
      const wed = new Date(Date.parse(`${monday}T00:00:00Z`) + 9 * 86_400_000);
      const when = new Intl.DateTimeFormat('pt-PT', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'long',
      }).format(wed);
      const groupLabel = r.week.group
        .replace('{refeicao}', r.meal.dinner)
        .replace('{dia}', 'quarta')
        .replace('{data}', when)
        .replace('{nome}', USER_A.name);
      const busyLabel = `${r.week.busy}${r.week.busyName
        .replace('{dia}', 'quarta')
        .replace('{data}', when)
        .replace('{nome}', USER_A.name)}`;
      const open = async (page: Page) => {
        await page.goto('/eu/rotina');
        const region = page.getByRole('region', { name: r.week.title });
        await region.getByRole('button', { name: r.week.next, exact: true }).click();
        return region;
      };
      const regionA = await open(a);
      const group = regionA.getByRole('group', { name: groupLabel, exact: true });
      // Target size (>= 44px) and gaps (>= 8px) of the new section's controls.
      const box = async (loc: ReturnType<Page['locator']>) => {
        await loc.scrollIntoViewIfNeeded();
        const b = await loc.boundingBox();
        if (!b) throw new Error('no box');
        return b;
      };
      const thisBox = await box(regionA.getByRole('button', { name: r.week.this, exact: true }));
      const nextBox = await box(regionA.getByRole('button', { name: r.week.next, exact: true }));
      expect(nextBox.height).toBeGreaterThanOrEqual(44);
      expect(thisBox.height).toBeGreaterThanOrEqual(44);
      expect(nextBox.x - (thisBox.x + thisBox.width)).toBeGreaterThanOrEqual(8);
      expect(
        (await box(group.getByRole('radio').first().locator('xpath=ancestor::label[1]'))).height,
      ).toBeGreaterThanOrEqual(44);
      expect(
        (
          await box(
            regionA
              .getByRole('switch', { name: busyLabel, exact: true })
              .locator('xpath=ancestor::label[1]'),
          )
        ).height,
      ).toBeGreaterThanOrEqual(44);
      const reset = regionA.getByRole('button', {
        name: r.week.resetName.replace('{grupo}', groupLabel),
        exact: true,
      });
      if (await reset.isVisible()) await savedIn(a, r.week.title, () => reset.click());
      const radio = (g: typeof group, name: string) => g.getByRole('radio', { name, exact: true });
      const originalHome = await radio(group, r.attendance.home).isChecked();
      const [from, to] = originalHome
        ? [r.attendance.home, r.attendance.out]
        : [r.attendance.out, r.attendance.home];
      await savedIn(a, r.week.title, () => radio(group, to).check({ force: true }));
      await expect(group).toHaveAccessibleDescription(r.week.source.override);
      expect(
        (
          await box(
            regionA.getByRole('button', {
              name: r.week.resetName.replace('{grupo}', groupLabel),
              exact: true,
            }),
          )
        ).height,
      ).toBeGreaterThanOrEqual(44);

      await a.reload();
      const regionA2 = await open(a);
      const groupA2 = regionA2.getByRole('group', { name: groupLabel, exact: true });
      await expect(radio(groupA2, to)).toBeChecked();
      await expect(
        regionA2.getByRole('button', {
          name: r.week.resetName.replace('{grupo}', groupLabel),
          exact: true,
        }),
      ).toBeVisible();

      const b = await ctxB.newPage();
      const regionB = await open(b);
      await expect(
        radio(regionB.getByRole('group', { name: groupLabel, exact: true }), to),
      ).toBeChecked();

      const busyA = regionA2.getByRole('switch', { name: busyLabel, exact: true });
      // A failed earlier run may have left the switch on; start from off so the click writes.
      if (await busyA.isChecked()) {
        await savedIn(a, r.week.title, () => busyA.setChecked(false, { force: true }));
      }
      await savedIn(a, r.week.title, () => busyA.setChecked(true, { force: true }));
      await b.reload();
      const regionB2 = await open(b);
      await expect(regionB2.getByRole('switch', { name: busyLabel, exact: true })).toBeChecked();

      await savedIn(a, r.week.title, () =>
        regionA2
          .getByRole('button', {
            name: r.week.resetName.replace('{grupo}', groupLabel),
            exact: true,
          })
          .click(),
      );
      await savedIn(a, r.week.title, () => busyA.setChecked(false, { force: true }));
      await a.reload();
      const regionA3 = await open(a);
      const groupA3 = regionA3.getByRole('group', { name: groupLabel, exact: true });
      await expect(radio(groupA3, from)).toBeChecked();
      await expect(
        regionA3.getByRole('button', {
          name: r.week.resetName.replace('{grupo}', groupLabel),
          exact: true,
        }),
      ).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('rhythm and cooking targets are at least 44px', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: STATE.a });
    try {
      const page = await ctx.newPage();
      await page.goto('/eu/rotina');
      const big = async (loc: ReturnType<Page['locator']>, what: string) => {
        await loc.scrollIntoViewIfNeeded();
        const box = await loc.boundingBox();
        expect(box?.height ?? 0, what).toBeGreaterThanOrEqual(44);
      };
      await big(
        page
          .getByRole('radio', { name: r.rhythm.kind.everyMeal, exact: true })
          .locator('xpath=ancestor::label[1]'),
        'kind row',
      );
      await big(page.getByRole('combobox', { name: r.cooking.minutes }).first(), 'select');
      const sw = page.getByRole('region', { name: r.rhythm.title }).getByRole('switch');
      if (await sw.count()) await big(sw.locator('xpath=ancestor::label[1]'), 'switch');
    } finally {
      await ctx.close();
    }
  });

  test("A's private sick mode never reaches B", async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const headers = { origin: baseURL ?? '' };
    interface HouseholdBody {
      week: { days: { date: string }[]; own: { viewerId: string; sick: string[] } | null };
    }
    const householdOf = async (ctx: typeof ctxA) => {
      const res = await ctx.request.get('/api/household/context');
      expect(res.status()).toBe(200);
      const text = await res.text();
      return { text, body: JSON.parse(text) as HouseholdBody };
    };
    try {
      // Two dates inside the current week (the last two days, so never in the past).
      const before = await householdOf(ctxB);
      const days = before.body.week.days.map((d) => d.date);
      const [from, to] = [days[5] ?? '', days[6] ?? ''];
      expect(from).not.toBe('');
      // B's "Fora do habitual" text before A writes anything private.
      const b = await ctxB.newPage();
      const reads: Promise<string>[] = [];
      b.on('response', (res) => {
        if (res.url().includes('/api/')) reads.push(res.text().catch(() => ''));
      });
      await b.goto('/eu/rotina');
      const weekRegion = b.getByRole('region', { name: r.week.title });
      await expect(weekRegion).toBeVisible();
      const regionBefore = await weekRegion.innerText();
      const put = await ctxA.request.post('/api/me/context/ops', {
        headers,
        data: { ops: [{ op: 'putPrivateMode', mode: { id: MARKER, kind: 'sick', from, to } }] },
      });
      expect(put.status()).toBe(200);

      // Control: on the very path checked for B, A's own view carries the mode.
      const a = await householdOf(ctxA);
      const aOwn = a.body.week.own;
      expect(aOwn).not.toBeNull();
      expect(aOwn?.sick).toEqual(expect.arrayContaining([from, to]));
      const aId = aOwn?.viewerId ?? '';
      expect(aId).not.toBe('');

      // B's shared week is unchanged by A's private mode.
      const after = await householdOf(ctxB);
      expect(after.body.week.own?.viewerId).not.toBe(aId);
      expect(after.body.week.own?.sick ?? []).toEqual([]);
      expect(after.text).not.toContain(MARKER);
      expect(JSON.stringify(after.body.week.days)).toBe(JSON.stringify(before.body.week.days));

      await b.reload();
      await expect(b.getByRole('heading', { level: 2, name: r.equipment.title })).toBeVisible();
      await expect(weekRegion).toBeVisible();
      expect(await weekRegion.innerText()).toBe(regionBefore);
      const page = (await b.locator('body').innerText()) + (await b.title());
      expect(page).not.toContain(MARKER);
      // "Doente" only as the heading of B's own "Só para ti", which lists nothing of A's.
      expect(await textOutsideOwn(b)).not.toContain(r.sick.heading);
      await expect(
        b.getByRole('region', { name: r.sick.title }).getByText(r.sick.empty, { exact: true }),
      ).toBeVisible();
      const bodies = await Promise.all(reads);
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) expect(body).not.toContain(MARKER);
      const own = bodies.find((x) => x.includes('"week"'));
      if (own) {
        const parsed = JSON.parse(own) as HouseholdBody;
        expect(parsed.week.own?.viewerId).not.toBe(aId);
        expect(parsed.week.own?.sick ?? []).toEqual([]);
      }
    } finally {
      await ctxA.request.post('/api/me/context/ops', {
        headers,
        data: { ops: [{ op: 'removePrivateMode', id: MARKER }] },
      });
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A marks Doente days: unticked B sees nothing; ticked B sees only home and no time', async ({
    browser,
    baseURL,
  }, testInfo) => {
    // Shared household document: one engine only (as the "Fora do habitual" journey).
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const headers = { origin: baseURL ?? '' };
    interface ModeBody {
      context: { modes: { id: string; kind: string; from: string; to: string }[] };
    }
    const iso = (base: string, days: number) =>
      new Date(Date.parse(`${base}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const long = (date: string) =>
      new Intl.DateTimeFormat('pt-PT', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(
        new Date(`${date}T00:00:00Z`),
      );
    let from = '';
    let to = '';
    let selfId = '';
    try {
      // Next Thursday and Friday: the server's week start (a Monday) + 10 and + 11 days.
      const res = await ctxA.request.get('/api/household/context');
      expect(res.status()).toBe(200);
      const hc = (await res.json()) as {
        week: { days: { date: string }[]; own: { viewerId: string } | null };
      };
      const monday = hc.week.days[0]?.date ?? '';
      expect(monday).not.toBe('');
      selfId = hc.week.own?.viewerId ?? '';
      expect(selfId).not.toBe('');
      [from, to] = [iso(monday, 10), iso(monday, 11)];

      const a = await ctxA.newPage();
      await a.goto('/eu/rotina');
      const mine = a.getByRole('region', { name: r.sick.title });
      await expect(mine.getByText(r.sick.private, { exact: true })).toBeVisible();
      await expect(mine.getByRole('heading', { level: 3, name: r.sick.heading })).toBeVisible();
      const box = mine.getByRole('checkbox', { name: r.sick.share, exact: true });
      const save = async (share: boolean) => {
        await mine.getByLabel(r.sick.from, { exact: true }).fill(from);
        await mine.getByLabel(r.sick.to, { exact: true }).fill(to);
        await expect(box).toBeChecked();
        if (!share) await box.uncheck();
        const done = a.waitForResponse(
          (x) => x.url().endsWith('/api/me/context/ops') && x.request().method() === 'POST',
        );
        await mine.getByRole('button', { name: r.sick.submit, exact: true }).click();
        expect((await done).ok()).toBe(true);
      };
      const ownId = async () => {
        const me = await ctxA.request.get('/api/me/context');
        expect(me.status()).toBe(200);
        const body = (await me.json()) as ModeBody;
        const found = body.context.modes.find(
          (m) => m.kind === 'sick' && m.from === from && m.to === to,
        );
        expect(found).toBeDefined();
        return found?.id ?? '';
      };
      const bReads: Promise<string>[] = [];
      const b = await ctxB.newPage();
      b.on('response', (x) => {
        if (x.url().includes('/api/')) bReads.push(x.text().catch(() => ''));
      });
      const bHousehold = async () => {
        const x = await ctxB.request.get('/api/household/context');
        expect(x.status()).toBe(200);
        return x.text();
      };

      // 1. Unticked: the shared document B reads is byte-identical.
      const before = await bHousehold();
      await save(false);
      await expect(mine.getByText(r.status.saved, { exact: true })).toBeVisible();
      const id1 = await ownId();
      expect(await bHousehold()).toBe(before);
      await b.goto('/eu/rotina');
      await expect(
        b.getByRole('region', { name: r.sick.title }).getByText(r.sick.empty, { exact: true }),
      ).toBeVisible();
      expect(await textOutsideOwn(b)).not.toContain(r.sick.heading);
      expect(await b.locator('body').innerHTML()).not.toContain(id1);
      // Removing keeps shared entries; the notice says so.
      // The period shows the year on both ends when either is outside this year (as 029f's test);
      // the Week group names never do, so they keep the year-less `long()`.
      const year = String(new Date().getUTCFullYear());
      const withYear = from.slice(0, 4) !== year || to.slice(0, 4) !== year;
      const dated = (d: string) => (withYear ? `${long(d)} de ${d.slice(0, 4)}` : long(d));
      const period = r.away.period.replace('{de}', dated(from)).replace('{ate}', dated(to));
      await mine
        .getByRole('button', { name: r.removeName.replace('{entrada}', period), exact: true })
        .click();
      await expect(mine.getByText(r.sick.removed, { exact: true })).toBeVisible();
      await expect(mine.getByRole('button', { name: r.undo, exact: true })).toBeFocused();

      // 2. Ticked (the default): B sees A at home, with no time to cook, and never the reason.
      const shared = a.waitForResponse(
        (x) =>
          x.url().endsWith('/api/household/context/ops') &&
          x.request().method() === 'POST' &&
          x.ok(),
      );
      await save(true);
      await shared;
      await expect(mine.getByText(r.status.saved, { exact: true })).toBeVisible();
      const id2 = await ownId();
      await b.reload();
      const week = b.getByRole('region', { name: r.week.title });
      await week.getByRole('button', { name: r.week.next, exact: true }).click();
      const lunch = r.week.group
        .replace('{refeicao}', r.meal.lunch)
        .replace('{dia}', 'quinta')
        .replace('{data}', long(from))
        .replace('{nome}', USER_A.name);
      await expect(
        week
          .getByRole('group', { name: lunch, exact: true })
          .getByRole('radio', { name: r.attendance.home, exact: true }),
      ).toBeChecked();
      const busy = week.getByRole('switch', {
        name: `${r.week.busy}${r.week.busyName
          .replace('{dia}', 'quinta')
          .replace('{data}', long(from))
          .replace('{nome}', USER_A.name)}`,
        exact: true,
      });
      await expect(busy).toBeChecked();
      await expect(busy).toHaveAccessibleDescription(r.week.busyNone);
      expect(await textOutsideOwn(b)).not.toContain(r.sick.heading);
      await expect(
        b.getByRole('region', { name: r.sick.title }).getByText(r.sick.empty, { exact: true }),
      ).toBeVisible();
      const bodies = await Promise.all(bReads);
      expect(bodies.length).toBeGreaterThan(0);
      for (const text of bodies) {
        expect(text).not.toContain(id1);
        expect(text).not.toContain(id2);
      }
      const page = (await b.locator('body').innerHTML()) + (await b.title());
      expect(page).not.toContain(id1);
      expect(page).not.toContain(id2);
    } finally {
      // Leave both documents as found: drop A's periods and the shared entries for those dates.
      const me = await ctxA.request.get('/api/me/context');
      if (me.ok() && from !== '') {
        const body = (await me.json()) as ModeBody;
        const ops = body.context.modes
          .filter((m) => m.kind === 'sick' && m.from === from && m.to === to)
          .map((m) => ({ op: 'removePrivateMode', id: m.id }));
        if (ops.length > 0) {
          await ctxA.request.post('/api/me/context/ops', { headers, data: { ops } });
        }
      }
      if (selfId !== '' && from !== '') {
        await ctxA.request.post('/api/household/context/ops', {
          headers,
          data: {
            ops: [
              {
                op: 'setAttendance',
                memberId: selfId,
                from,
                to,
                meals: ['lunch', 'dinner'],
                value: null,
              },
              { op: 'setBusy', memberId: selfId, date: from, minutes: null },
              { op: 'setBusy', memberId: selfId, date: to, minutes: null },
            ],
          },
        });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('targets, gaps, focus ring, 200% text and the notice stays in view', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: STATE.a });
    try {
      const page = await ctx.newPage();
      const big = async (loc: ReturnType<Page['locator']>, what: string) => {
        const box = await loc.boundingBox();
        expect(box, what).not.toBeNull();
        expect(box?.height ?? 0, `${what} height`).toBeGreaterThanOrEqual(44);
        expect(box?.width ?? 0, `${what} width`).toBeGreaterThanOrEqual(44);
      };
      await page.goto('/eu');
      await big(page.getByRole('main').getByRole('link', { name: r.row, exact: true }), 'row');
      await page.goto('/eu/rotina');
      await expect(page.getByRole('heading', { level: 2, name: r.equipment.title })).toBeVisible();
      await big(
        page
          .getByRole('main')
          .getByRole('link', { name: ptPT.screens.household.home.back, exact: true }),
        'back link',
      );
      const oven = page.getByRole('checkbox', { name: ptPT.equipment.oven });
      await big(oven.locator('xpath=ancestor::label[1]'), 'checkbox chip');
      const lunch = page.getByRole('group', { name: groupName('segunda', USER_A.name) });
      const radios = lunch.locator('label');
      await big(radios.first(), 'radio chip');
      const first = await radios.nth(0).boundingBox();
      const second = await radios.nth(1).boundingBox();
      expect(first && second).toBeTruthy();
      const gap = (second?.x ?? 0) - ((first?.x ?? 0) + (first?.width ?? 0));
      expect(gap).toBeGreaterThanOrEqual(8);
      await lunch.getByRole('radio').first().focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      const outline = await radios
        .first()
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).outlineWidth));
      expect(outline).toBeGreaterThan(0);

      // The notice must be on screen after changing a radio low on the page.
      const low = page
        .getByRole('group')
        .filter({ hasText: ptPT.screens.routine.meal.dinner })
        .filter({ has: page.getByRole('radio') });
      const lastDinner = low.last();
      await lastDinner.scrollIntoViewIfNeeded();
      const checked = lastDinner.getByRole('radio', { checked: true });
      const start = (await checked.getAttribute('value')) ?? '';
      const other = lastDinner.locator(`input:not([value="${start}"])`);
      await savedIn(page, r.pattern.title, () => other.first().check({ force: true }));
      await expect(
        page
          .getByRole('region', { name: r.pattern.title })
          .getByText(r.status.saved, { exact: true }),
      ).toBeInViewport();
      await savedIn(page, r.pattern.title, () =>
        lastDinner.locator(`input[value="${start}"]`).check({ force: true }),
      );

      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
    } finally {
      await ctx.close();
    }
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`axe, no horizontal scroll and keyboard in ${scheme}`, async ({ browser }) => {
      test.slow(); // two axe passes plus six saves; webkit runs past the default 30s in CI
      const ctx = await browser.newContext({ storageState: STATE.a, colorScheme: scheme });
      try {
        const page = await ctx.newPage();
        await page.goto('/eu/rotina');
        await expect(
          page.getByRole('heading', { level: 2, name: r.equipment.title }),
        ).toBeVisible();
        await expectNoAxeViolations(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          page.viewportSize()?.width ?? 0,
        );
        // Férias e ausências with the form open (029f).
        const away = page.getByRole('region', { name: r.away.title });
        await away.getByRole('button', { name: r.away.add }).click();
        await expect(away.getByRole('form')).toBeVisible();
        await expectNoAxeViolations(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          page.viewportSize()?.width ?? 0,
        );
        await away.getByRole('button', { name: r.away.cancel }).click();
        const oven = page.getByRole('checkbox', { name: ptPT.equipment.oven });
        const was = await oven.isChecked();
        await oven.focus();
        await savedIn(page, r.equipment.title, () => page.keyboard.press('Space'));
        await expect(oven).toBeChecked({ checked: !was });
        await savedIn(page, r.equipment.title, () => page.keyboard.press('Space')); // restore
        await expect(oven).toBeChecked({ checked: was });
        const busy = page.getByRole('region', { name: r.week.title }).getByRole('switch').first();
        const busyWas = await busy.isChecked();
        await busy.focus();
        await savedIn(page, r.week.title, () => page.keyboard.press('Space'));
        await expect(busy).toBeChecked({ checked: !busyWas });
        await savedIn(page, r.week.title, () => page.keyboard.press('Space')); // restore
        await expect(busy).toBeChecked({ checked: busyWas });
        const lunch = page.getByRole('group', { name: groupName('segunda', USER_A.name) });
        const checked = lunch.getByRole('radio', { checked: true });
        const start = await checked.getAttribute('value');
        await checked.focus();
        const step = start === 'lunchbox' ? 'ArrowLeft' : 'ArrowRight';
        const back = step === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
        await savedIn(page, r.pattern.title, () => page.keyboard.press(step));
        await savedIn(page, r.pattern.title, () => page.keyboard.press(back)); // restore
        await expect(lunch.getByRole('radio', { checked: true })).toHaveAttribute(
          'value',
          start ?? '',
        );
      } finally {
        await ctx.close();
      }
    });
  }
});

// Férias e ausências (spec 029f). Dates sit 35..37 days after this week's Monday, outside the
// weeks the other journeys use; the created entry is removed through the API in `finally`.
test.describe('Férias e ausências', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds an absence; B removes it with undo; A removes it', async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    let createdId = '';
    try {
      const res = await ctxA.request.get('/api/household/context');
      const body = (await res.json()) as { week: { days: { date: string }[] } };
      const monday = body.week.days[0]?.date ?? '';
      expect(monday).not.toBe('');
      const day = (n: number) =>
        new Date(Date.parse(`${monday}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      const [from, to] = [day(35), day(37)];
      const year = String(new Date().getUTCFullYear());
      const withYear = from.slice(0, 4) !== year || to.slice(0, 4) !== year;
      const long = (d: string) => {
        const text = new Intl.DateTimeFormat('pt-PT', {
          timeZone: 'UTC',
          day: 'numeric',
          month: 'long',
        }).format(Date.parse(`${d}T00:00:00Z`));
        return withYear ? `${text} de ${d.slice(0, 4)}` : text;
      };
      const period = r.away.period.replace('{de}', long(from)).replace('{ate}', long(to));
      const entry = r.away.entry.replace('{tipo}', r.away.kind.away).replace('{periodo}', period);
      const removeName = r.removeName.replace('{entrada}', entry);

      const a = await ctxA.newPage();
      await a.goto('/eu/rotina');
      const regionA = a.getByRole('region', { name: r.away.title });
      await regionA.getByRole('button', { name: r.away.add }).click();
      await regionA.getByRole('radio', { name: r.away.kind.away }).check({ force: true });
      await regionA.getByLabel(r.away.first).fill(from);
      await regionA.getByLabel(r.away.last).fill(to);
      await expectNoAxeViolations(a);
      const posted = a.waitForRequest(
        (req) => req.url().endsWith('/api/household/context/ops') && req.method() === 'POST',
      );
      await savedIn(a, r.away.title, () =>
        regionA.getByRole('button', { name: r.away.submit, exact: true }).click(),
      );
      const post = (await posted).postDataJSON() as { ops: { mode: { id: string } }[] };
      createdId = post.ops[0]?.mode.id ?? '';
      await expect(regionA.getByRole('button', { name: removeName })).toBeVisible();
      await a.reload();
      await expect(
        a.getByRole('region', { name: r.away.title }).getByRole('button', { name: removeName }),
      ).toBeVisible();

      const b = await ctxB.newPage();
      await b.goto('/eu/rotina');
      const regionB = b.getByRole('region', { name: r.away.title });
      await regionB.getByRole('button', { name: removeName }).click();
      const undo = regionB.getByRole('button', { name: r.undo, exact: true });
      await expect(undo).toBeFocused();
      await expect(regionB.getByRole('button', { name: removeName })).toHaveCount(0);
      const restored = b.waitForResponse(
        (res) =>
          res.url().endsWith('/api/household/context/ops') &&
          res.request().method() === 'POST' &&
          res.ok(),
      );
      await undo.click();
      await restored;
      await expect(regionB.getByRole('button', { name: removeName })).toBeVisible();

      await a.reload();
      await expect(
        a.getByRole('region', { name: r.away.title }).getByRole('button', { name: removeName }),
      ).toBeVisible();
      const removed = a.waitForResponse(
        (res) =>
          res.url().endsWith('/api/household/context/ops') &&
          res.request().method() === 'POST' &&
          res.ok(),
      );
      await a
        .getByRole('region', { name: r.away.title })
        .getByRole('button', { name: removeName })
        .click();
      await removed;
      await expect(
        a.getByRole('region', { name: r.away.title }).getByRole('button', { name: r.undo }),
      ).toBeVisible();
      await a.reload();
      await expect(
        a.getByRole('region', { name: r.away.title }).getByRole('button', { name: removeName }),
      ).toHaveCount(0);
    } finally {
      if (createdId) {
        await ctxA.request.post('/api/household/context/ops', {
          headers: { origin: baseURL ?? '' },
          data: { ops: [{ op: 'removeMode', id: createdId }] },
        });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });

  /** A date `n` days after this week's Monday, from the server's own week. */
  async function dayAfterMonday(request: APIRequestContext, n: number) {
    const res = await request.get('/api/household/context');
    const body = (await res.json()) as { week: { days: { date: string }[] } };
    const monday = body.week.days[0]?.date ?? '';
    expect(monday).not.toBe('');
    return new Date(Date.parse(`${monday}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  }

  test('targets are at least 44px with 8px gaps, and 200% text does not scroll sideways', async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctx = await browser.newContext({ storageState: STATE.a });
    const id = crypto.randomUUID();
    try {
      const date = await dayAfterMonday(ctx.request, 41);
      const put = await ctx.request.post('/api/household/context/ops', {
        headers: { origin: baseURL ?? '' },
        data: { ops: [{ op: 'putMode', mode: { id, kind: 'away', from: date, to: date } }] },
      });
      expect(put.ok()).toBe(true);
      const page = await ctx.newPage();
      await page.goto('/eu/rotina');
      const region = page.getByRole('region', { name: r.away.title });
      const big = async (loc: Locator, what: string) => {
        const box = await loc.boundingBox();
        expect(box, what).not.toBeNull();
        expect(box?.height ?? 0, `${what} height`).toBeGreaterThanOrEqual(44);
        expect(box?.width ?? 0, `${what} width`).toBeGreaterThanOrEqual(44);
        return box;
      };
      const remove = region.getByRole('button', { name: /^Remover/ }).last();
      await big(remove, 'Remover');
      const disclosure = region.getByRole('button', { name: r.away.add });
      await big(disclosure, 'disclosure');
      await disclosure.click();
      const chips = region.getByRole('radio').locator('xpath=ancestor::label[1]');
      await big(chips.nth(0), 'chip');
      const c0 = await big(chips.nth(0), 'chip 1');
      const c1 = await big(chips.nth(1), 'chip 2');
      expect((c1?.x ?? 0) - ((c0?.x ?? 0) + (c0?.width ?? 0))).toBeGreaterThanOrEqual(8);
      await big(region.getByLabel(r.away.first), 'first day');
      await big(region.getByLabel(r.away.last), 'last day');
      const submit = await big(
        region.getByRole('button', { name: r.away.submit, exact: true }),
        'Adicionar',
      );
      const cancel = await big(region.getByRole('button', { name: r.away.cancel }), 'Cancelar');
      expect((cancel?.x ?? 0) - ((submit?.x ?? 0) + (submit?.width ?? 0))).toBeGreaterThanOrEqual(
        8,
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await region.getByRole('button', { name: r.away.cancel }).click();
      const removed = page.waitForResponse(
        (res) =>
          res.url().endsWith('/api/household/context/ops') &&
          res.request().method() === 'POST' &&
          res.ok(),
      );
      await remove.click();
      await removed;
      await big(region.getByRole('button', { name: r.undo, exact: true }), 'Desfazer');
    } finally {
      await ctx.request.post('/api/household/context/ops', {
        headers: { origin: baseURL ?? '' },
        data: { ops: [{ op: 'removeMode', id }] },
      });
      await ctx.close();
    }
  });

  test('keyboard: Space on the radios, Enter in a date submits', async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctx = await browser.newContext({ storageState: STATE.a });
    let createdId = '';
    try {
      const date = await dayAfterMonday(ctx.request, 43);
      const page = await ctx.newPage();
      await page.goto('/eu/rotina');
      const region = page.getByRole('region', { name: r.away.title });
      await region.getByRole('button', { name: r.away.add }).focus();
      await page.keyboard.press('Enter');
      const holiday = region.getByRole('radio', { name: r.away.kind.holiday });
      const away = region.getByRole('radio', { name: r.away.kind.away });
      await holiday.focus();
      await page.keyboard.press('ArrowRight');
      await expect(away).toBeFocused();
      await page.keyboard.press('Space');
      await expect(away).toBeChecked();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Space');
      await expect(holiday).toBeChecked();
      await region.getByLabel(r.away.first).fill(date);
      await region.getByLabel(r.away.last).fill(date);
      await region.getByLabel(r.away.last).focus();
      const posted = page.waitForRequest(
        (req) => req.url().endsWith('/api/household/context/ops') && req.method() === 'POST',
      );
      await savedIn(page, r.away.title, () => page.keyboard.press('Enter'));
      const post = (await posted).postDataJSON() as { ops: { mode: { id: string } }[] };
      createdId = post.ops[0]?.mode.id ?? '';
      await expect(region.getByRole('form')).toHaveCount(0);
      await expect(region.getByRole('button', { name: r.away.add })).toBeFocused();
    } finally {
      if (createdId) {
        await ctx.request.post('/api/household/context/ops', {
          headers: { origin: baseURL ?? '' },
          data: { ops: [{ op: 'removeMode', id: createdId }] },
        });
      }
      await ctx.close();
    }
  });

  test('A adds a weekly event; B sees it and removes it with undo', async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-360', 'shared state: chromium mobile-360 only');
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const label = `e2e-evento-${Math.random().toString(36).slice(2, 8)}`;
    let createdId = '';
    try {
      const anchor = await dayAfterMonday(ctxA.request, 36);
      const region = (p: Page) => p.getByRole('region', { name: r.events.title });
      const a = await ctxA.newPage();
      await a.goto('/eu/rotina');
      await region(a).getByRole('button', { name: r.events.add }).click();
      await region(a).getByLabel(r.events.name).fill(label);
      await region(a).getByLabel(r.events.first).fill(anchor);
      await region(a).getByLabel(r.events.until).fill(anchor);
      await expectNoAxeViolations(a);
      const posted = a.waitForRequest(
        (req) => req.url().endsWith('/api/household/context/ops') && req.method() === 'POST',
      );
      await savedIn(a, r.events.title, () =>
        region(a).getByRole('button', { name: r.events.submit, exact: true }).click(),
      );
      const post = (await posted).postDataJSON() as { ops: { event: { id: string } }[] };
      createdId = post.ops[0]?.event.id ?? '';
      await expect(region(a).getByText(label)).toBeVisible();

      const b = await ctxB.newPage();
      await b.goto('/eu/rotina');
      await expect(region(b).getByText(label)).toBeVisible();
      await region(b)
        .getByRole('button', { name: new RegExp(`^${r.remove}: ${label}`) })
        .click();
      const undo = region(b).getByRole('button', { name: r.undo, exact: true });
      await expect(undo).toBeFocused();
      await expect(region(b).getByText(label, { exact: false }).first()).toBeVisible();
      await undo.click();
      await expect(
        region(b).getByRole('button', { name: new RegExp(`^${r.remove}: ${label}`) }),
      ).toBeVisible();
    } finally {
      if (createdId) {
        await ctxA.request.post('/api/household/context/ops', {
          headers: { origin: baseURL ?? '' },
          data: { ops: [{ op: 'removeEvent', id: createdId }] },
        });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });
});
