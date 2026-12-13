import type { AgentTester } from '@sideform/browser-agent/test';
import type { Page } from 'playwright-core';
import { describe } from 'vitest';
import { expect, test } from './support/agent.ts';

describe('todos', () => {
  const title = 'Write the release notes';
  const other = 'Book the venue';
  const addTodo = 'Add a todo named {title}';

  test('adds a todo to the list', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title } });

    const todo = page.getByRole('checkbox', { name: title, exact: true });
    await expect.poll(() => todo.isChecked()).toBe(false);
    await expect.poll(() => page.getByRole('list', { name: 'Todos' }).getByRole('listitem').count()).toBe(1);
  });

  test('marks a todo as done', async ({ agent, page }) => {
    const todo = page.getByRole('checkbox', { name: title, exact: true });
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    // The second todo shown: this list adds new todos at the end.
    await agent.act('Mark {title} as done', { params: { title } });

    await expect.poll(() => todo.isChecked()).toBe(true);
    await expect.poll(() => page.getByRole('checkbox', { name: other, exact: true }).isChecked()).toBe(false);
  });

  test('deletes a todo', async ({ agent, page }) => {
    const todo = page.getByRole('checkbox', { name: title, exact: true });
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    await agent.act('Delete the todo named {title}', { params: { title } });

    await expect.poll(() => todo.count()).toBe(0);
    await expect.poll(() => page.getByRole('checkbox', { name: other, exact: true }).isVisible()).toBe(true);
  });

  test('ignores an empty submission', async ({ page }) => {
    // An exact interaction: the empty submit is the point of the test.
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect.poll(() => page.getByRole('list', { name: 'Todos' }).getByRole('listitem').count()).toBe(0);
  });
});

describe('Clear completed', () => {
  const open = 'Book the venue';
  const completed = 'Write the release notes';
  const otherOpen = 'Order the snacks';
  const otherCompleted = 'Send the invitations';
  const addTodo = 'Add a todo named {title}';
  const markDone = 'Mark {title} as done';
  const clickClear = 'Click the {button} button';
  const clearOptions = { name: 'Clear completed', exact: true };
  const clearParams = { params: { button: clearOptions.name } };

  test('shows Clear completed below the list', async ({ agent, page }) => {
    const button = page.getByRole('button', clearOptions);
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    await button.waitFor({ state: 'hidden' });
    await agent.act(addTodo, { params: { title: open } });
    await agent.act(addTodo, { params: { title: completed } });
    await page.getByRole('checkbox', { name: completed, exact: true, checked: false }).waitFor();
    await button.waitFor({ state: 'hidden' });

    await agent.act(markDone, { params: { title: completed } });

    await expect.poll(() => button.isVisible()).toBe(true);
    await expect
      .poll(async () => {
        const listBounds = await list.boundingBox();
        const buttonBounds = await button.boundingBox();
        return !!listBounds && !!buttonBounds && buttonBounds.y >= listBounds.y + listBounds.height;
      })
      .toBe(true);
  });

  test('hides Clear completed when the last completed todo is unchecked', async ({ agent, page }) => {
    const button = page.getByRole('button', { ...clearOptions, includeHidden: true });
    await agent.act(addTodo, { params: { title: open } });
    await agent.act(addTodo, { params: { title: completed } });
    await agent.act(markDone, { params: { title: completed } });
    await button.waitFor();

    await agent.act('Mark {title} as not done', { params: { title: completed } });

    await expect.poll(() => page.getByRole('checkbox', { name: completed, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => page.getByRole('checkbox', { name: open, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => button.isHidden()).toBe(true);
  });

  test('hides Clear completed when the last completed todo is deleted', async ({ agent, page }) => {
    const button = page.getByRole('button', { ...clearOptions, includeHidden: true });
    await agent.act(addTodo, { params: { title: open } });
    await agent.act(addTodo, { params: { title: completed } });
    await agent.act(markDone, { params: { title: completed } });
    await button.waitFor();

    await agent.act('Delete the todo named {title}', { params: { title: completed } });

    await expect.poll(() => page.getByRole('checkbox', { name: completed, exact: true }).count()).toBe(0);
    await expect.poll(() => page.getByRole('checkbox', { name: open, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => button.isHidden()).toBe(true);
  });

  test('clears all completed todos from a mixed list', async ({ agent, page }) => {
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    const remaining = page.getByRole('status', { name: 'Remaining', exact: true });
    for (const title of [open, completed, otherOpen, otherCompleted]) {
      await agent.act(addTodo, { params: { title } });
    }
    for (const title of [completed, otherCompleted]) {
      await agent.act(markDone, { params: { title } });
      await list.getByRole('checkbox', { name: title, exact: true, checked: true }).waitFor();
    }

    await agent.act(clickClear, clearParams);

    await expect.poll(() => list.getByRole('listitem').count()).toBe(2);
    await expect
      .poll(() => list.getByRole('listitem').nth(0).getByRole('checkbox', { name: open, exact: true }).isChecked())
      .toBe(false);
    await expect
      .poll(() => list.getByRole('listitem').nth(1).getByRole('checkbox', { name: otherOpen, exact: true }).isChecked())
      .toBe(false);
    await expect.poll(() => page.getByRole('button', { ...clearOptions, includeHidden: true }).isHidden()).toBe(true);
    await expect.poll(() => remaining.isVisible()).toBe(true);
    await expect.poll(() => remaining.textContent()).toBe('2 remaining');
  });

  test('persists the cleared list across reload', async ({ agent, page }) => {
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    const doneTodo = list.getByRole('checkbox', { name: completed, exact: true });
    await agent.act(addTodo, { params: { title: open } });
    await agent.act(addTodo, { params: { title: completed } });
    await agent.act(markDone, { params: { title: completed } });
    await list.getByRole('checkbox', { name: completed, exact: true, checked: true }).waitFor();
    await agent.act(clickClear, clearParams);
    await doneTodo.waitFor({ state: 'detached' });

    await page.goto('/');

    await expect.poll(() => list.getByRole('listitem').count()).toBe(1);
    await expect.poll(() => list.getByRole('checkbox', { name: open, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => page.getByRole('button', { ...clearOptions, includeHidden: true }).isHidden()).toBe(true);
  });

  test('shows the empty state when clearing an all-completed list', async ({ agent, page }) => {
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    const remaining = page.getByRole('status', { name: 'Remaining', exact: true, includeHidden: true });
    for (const title of [open, completed]) {
      await agent.act(addTodo, { params: { title } });
    }
    for (const title of [completed, open]) {
      await agent.act(markDone, { params: { title } });
      await list.getByRole('checkbox', { name: title, exact: true, checked: true }).waitFor();
    }

    await agent.act(clickClear, clearParams);

    await expect.poll(() => list.getByRole('listitem').count()).toBe(0);
    await expect.poll(() => page.getByText('Nothing to do yet.', { exact: true }).isVisible()).toBe(true);
    await expect.poll(() => remaining.isHidden()).toBe(true);
    await expect.poll(() => page.getByRole('button', { ...clearOptions, includeHidden: true }).isHidden()).toBe(true);
  });
});

const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const title = (page: Page, text: string) => page.locator('.todo-title').and(page.getByText(text, { exact: true }));
const editor = (page: Page) => page.getByRole('textbox', { name: 'Edit todo title', exact: true });
const rows = (page: Page) => page.getByRole('list', { name: 'Todos', exact: true }).getByRole('listitem');
const remaining = (page: Page) => page.getByRole('status', { name: 'Remaining', exact: true, includeHidden: true });
const clear = (page: Page) => page.getByRole('button', { name: 'Clear completed', exact: true, includeHidden: true });

describe('Edit title', () => {
  const first = 'Book the venue';
  const original = 'Write the release notes';
  const renamed = 'Publish the release notes';
  const addTodo = 'Add a todo named {title}';

  async function addPair(agent: AgentTester): Promise<void> {
    await agent.act(addTodo, { params: { title: first } });
    await agent.act(addTodo, { params: { title: original } });
  }

  test('opens a focused editor prefilled with the current title', async ({ agent, page }) => {
    await addPair(agent);
    await agent.act('Mark {title} as done', { params: { title: original } });
    await page.getByRole('checkbox', { name: original, exact: true, checked: true }).waitFor();

    await title(page, original).dblclick();

    await expect.poll(() => editor(page).inputValue()).toBe(original);
    await expect.poll(() => editor(page).evaluate((element) => element === document.activeElement)).toBe(true);
    await expect.poll(() => title(page, original).count()).toBe(0);
    await expect.poll(() => checkbox(page, original).isChecked()).toBe(true);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });

  test('saves a trimmed title in place with Enter', async ({ agent, page }) => {
    await addPair(agent);
    await agent.act('Mark {title} as done', { params: { title: original } });
    await page.getByRole('checkbox', { name: original, exact: true, checked: true }).waitFor();

    await title(page, original).dblclick();
    await editor(page).fill(`  ${renamed}  `);
    await editor(page).press('Enter');

    const second = rows(page).nth(1);
    await expect.poll(() => editor(page).count()).toBe(0);
    await expect.poll(() => second.locator('.todo-title').textContent()).toBe(renamed);
    await expect.poll(() => second.getByRole('checkbox', { name: renamed, exact: true }).isChecked()).toBe(true);
    await expect
      .poll(() => second.getByRole('button', { name: `Delete ${renamed}`, exact: true }).isVisible())
      .toBe(true);
    await expect
      .poll(() => rows(page).first().getByRole('checkbox', { name: first, exact: true }).isChecked())
      .toBe(false);
  });

  test('saves on blur without interrupting the checkbox click', async ({ agent, page }) => {
    const longTitle = renamed.repeat(8);
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill(`  ${longTitle}  `);
    await checkbox(page, original).click();

    await expect.poll(() => editor(page).count()).toBe(0);
    await expect.poll(() => title(page, longTitle).textContent()).toBe(longTitle);
    await expect.poll(() => checkbox(page, longTitle).isChecked()).toBe(true);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });

  test('discards a changed draft with Escape across reload', async ({ agent, page }) => {
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill(renamed);
    await editor(page).press('Escape');
    await title(page, original).waitFor();
    await editor(page).waitFor({ state: 'detached' });
    await page.goto('/');

    await expect.poll(() => rows(page).count()).toBe(2);
    await expect.poll(() => title(page, original).isVisible()).toBe(true);
    await expect.poll(() => title(page, renamed).count()).toBe(0);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });

  test('restores the original title when Escape cancels an empty draft', async ({ agent, page }) => {
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill('');
    await editor(page).press('Escape');

    await expect.poll(() => editor(page).count()).toBe(0);
    await expect.poll(() => rows(page).count()).toBe(2);
    await expect.poll(() => title(page, original).isVisible()).toBe(true);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });

  test('removes the target todo when Enter saves an empty title', async ({ agent, page }) => {
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill('');
    await editor(page).press('Enter');

    await expect.poll(() => rows(page).count()).toBe(1);
    await expect.poll(() => checkbox(page, original).count()).toBe(0);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('shows the empty state when blur saves a whitespace-only title on the last todo', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title: original } });
    await agent.act('Mark {title} as done', { params: { title: original } });
    await clear(page).waitFor();

    await title(page, original).dblclick();
    await editor(page).fill('   ');
    await page.getByRole('textbox', { name: 'New todo', exact: true }).click();

    await expect.poll(() => rows(page).count()).toBe(0);
    await expect.poll(() => page.getByText('Nothing to do yet.', { exact: true }).isVisible()).toBe(true);
    await expect.poll(() => remaining(page).isHidden()).toBe(true);
    await expect.poll(() => clear(page).isHidden()).toBe(true);
  });

  test('persists a renamed title across reload', async ({ agent, page }) => {
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill(renamed);
    await editor(page).press('Enter');
    await title(page, renamed).waitFor();
    await page.goto('/');

    await expect.poll(() => title(page, renamed).isVisible()).toBe(true);
    await expect.poll(() => title(page, original).count()).toBe(0);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });

  test('persists a deletion from saving a blank title across reload', async ({ agent, page }) => {
    await addPair(agent);

    await title(page, original).dblclick();
    await editor(page).fill('');
    await editor(page).press('Enter');
    await checkbox(page, original).waitFor({ state: 'detached' });
    await page.goto('/');

    await expect.poll(() => rows(page).count()).toBe(1);
    await expect.poll(() => checkbox(page, original).count()).toBe(0);
    await expect.poll(() => checkbox(page, first).isChecked()).toBe(false);
  });
});
