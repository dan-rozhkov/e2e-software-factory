import { describe } from 'vitest';
import type { Page } from 'playwright-core';
import type { AgentTester } from '@sideform/browser-agent/test';
import { expect, test } from './support/agent.ts';

const open = 'Book the venue';
const done = 'Write the release notes';
const names = ['All', 'Active', 'Completed'] as const;
const filtered = [
  { name: 'Active', hash: '#/active', title: open },
  { name: 'Completed', hash: '#/completed', title: done },
] as const;

const list = (page: Page) => page.getByRole('list', { name: 'Todos', exact: true });
const rows = (page: Page) => list(page).getByRole('checkbox');
const group = (page: Page) => page.getByRole('group', { name: 'Filter todos', exact: true });
const button = (page: Page, name: string) => group(page).getByRole('button', { name, exact: true });
const remaining = (page: Page) => page.getByRole('status', { name: 'Remaining', exact: true });
const add = (agent: AgentTester, title: string) => agent.act('Add a todo named {title}', { params: { title } });
const markDone = (agent: AgentTester, title: string) => agent.act('Mark {title} as done', { params: { title } });
const choose = (agent: AgentTester, name: string) => agent.act('Click the {name} button', { params: { name } });
const pressed = (page: Page, name: string) => group(page).getByRole('button', { name, exact: true, pressed: true });

async function mix(agent: AgentTester, page: Page) {
  await add(agent, open);
  await add(agent, done);
  await markDone(agent, done);
  await list(page).getByRole('checkbox', { name: done, exact: true, checked: true }).waitFor();
}

async function expectRows(page: Page, titles: readonly string[]) {
  await expect.poll(() => rows(page).count()).toBe(titles.length);
  for (const [index, name] of titles.entries()) {
    await expect
      .poll(() =>
        rows(page)
          .and(list(page).getByRole('checkbox', { name, exact: true }))
          .and(rows(page).nth(index))
          .isVisible(),
      )
      .toBe(true);
  }
}

async function expectPressed(page: Page, selected: string) {
  for (const name of names) {
    await expect.poll(() => button(page, name).getAttribute('aria-pressed')).toBe(String(name === selected));
  }
}

describe('todo filters', () => {
  test('places All, Active, and Completed below the list in order', async ({ page }) => {
    await expect.poll(() => group(page).getByRole('button').allTextContents()).toEqual([...names]);
    await expect
      .poll(async () => {
        const listBounds = await list(page).boundingBox();
        const groupBounds = await group(page).boundingBox();
        return !!listBounds && !!groupBounds && groupBounds.y >= listBounds.y + listBounds.height;
      })
      .toBe(true);
  });

  test('keeps filter buttons available with no matching rows', async ({ agent, page }) => {
    await add(agent, open);
    await choose(agent, 'Completed');

    await expectRows(page, []);
    for (const name of names) {
      await expect.poll(() => button(page, name).isVisible()).toBe(true);
      await expect.poll(() => button(page, name).isEnabled()).toBe(true);
    }
  });

  test('restores open and completed rows in their original order in All', async ({ agent, page }) => {
    await mix(agent, page);
    await choose(agent, 'Completed');
    await pressed(page, 'Completed').waitFor();

    await choose(agent, 'All');

    await expectRows(page, [open, done]);
  });

  test.for(filtered)('shows only the matching row in $name', async ({ name, title }, { agent, page }) => {
    await mix(agent, page);

    await choose(agent, name);

    await expectRows(page, [title]);
  });

  test.for(names)('marks only %s as pressed', async (name, { agent, page }) => {
    if (name === 'All') {
      await choose(agent, 'Active');
      await pressed(page, 'Active').waitFor();
    }

    await choose(agent, name);

    await expectPressed(page, name);
  });

  test('defaults to All without a fragment', async ({ page }) => {
    expect(new URL(page.url()).hash).toBe('');
    await expectPressed(page, 'All');
  });

  test.for([...filtered, { name: 'All', hash: '' }])(
    'sets the exact fragment for $name',
    async ({ name, hash }, { agent, page }) => {
      if (name === 'All') {
        await choose(agent, 'Active');
        await pressed(page, 'Active').waitFor();
      }

      await choose(agent, name);

      await expect.poll(() => new URL(page.url()).hash).toBe(hash);
      if (name === 'All') expect(page.url()).not.toContain('#');
    },
  );

  test.for(filtered)('restores $name on reload', async ({ name, title }, { agent, page }) => {
    await mix(agent, page);
    await choose(agent, name);
    await pressed(page, name).waitFor();

    await page.reload();

    await expectRows(page, [title]);
    await expectPressed(page, name);
  });

  test.for(filtered)('opens a direct link to $name', async ({ name, hash, title }, { agent, page }) => {
    await mix(agent, page);
    const linkedPage = await page.context().newPage();

    await linkedPage.goto('/' + hash);

    await expectRows(linkedPage, [title]);
    await expectPressed(linkedPage, name);
  });

  test('restores filter views when traversing browser history', async ({ agent, page }) => {
    await mix(agent, page);
    await choose(agent, 'Active');
    await pressed(page, 'Active').waitFor();
    await choose(agent, 'Completed');
    await pressed(page, 'Completed').waitFor();

    await page.goBack();
    await pressed(page, 'Active').waitFor();
    const back = {
      hash: new URL(page.url()).hash,
      rowCount: await rows(page).count(),
      openVisible: await list(page).getByRole('checkbox', { name: open, exact: true }).isVisible(),
    };
    await page.goForward();

    expect(back).toEqual({ hash: '#/active', rowCount: 1, openVisible: true });
    await expect.poll(() => new URL(page.url()).hash).toBe('#/completed');
    await expectRows(page, [done]);
    await expectPressed(page, 'Completed');
  });

  test('counts open todos hidden by Completed', async ({ agent, page }) => {
    await mix(agent, page);

    await choose(agent, 'Completed');

    await expectRows(page, [done]);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('keeps Remaining visible when Completed has no matches', async ({ agent, page }) => {
    await add(agent, open);

    await choose(agent, 'Completed');

    await expectRows(page, []);
    await expect.poll(() => remaining(page).isVisible()).toBe(true);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('removes a newly completed row from Active', async ({ agent, page }) => {
    await add(agent, open);
    await add(agent, done);
    await choose(agent, 'Active');
    await pressed(page, 'Active').waitFor();

    await markDone(agent, done);

    await expectRows(page, [open]);
  });

  test('removes a reopened row from Completed', async ({ agent, page }) => {
    await mix(agent, page);
    await markDone(agent, open);
    await choose(agent, 'Completed');
    await pressed(page, 'Completed').waitFor();

    await agent.act('Mark {title} as not done', { params: { title: done } });

    await expectRows(page, [open]);
  });

  test('uses All for an unrecognized fragment', async ({ agent, page }) => {
    await mix(agent, page);
    await choose(agent, 'Completed');
    await pressed(page, 'Completed').waitFor();

    await page.goto('/#/unknown');

    await expectRows(page, [open, done]);
    await expectPressed(page, 'All');
  });
});
