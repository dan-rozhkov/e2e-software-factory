import { describe } from 'vitest';
import type { Page } from 'playwright-core';
import { expect, test } from './support/agent.ts';

const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
// includeHidden: the count is hidden, not removed, when the list is empty.
const remaining = (page: Page) => page.getByRole('status', { name: 'Remaining', exact: true, includeHidden: true });

describe('remaining count', () => {
  const title = 'Write the release notes';
  const other = 'Book the venue';
  const third = 'Order the snacks';
  const addTodo = 'Add a todo named {title}';
  const markDone = 'Mark {title} as done';

  test('counts a new todo as remaining', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title } });

    await expect.poll(() => checkbox(page, title).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('counts each added todo', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title: other } });
    await checkbox(page, other).waitFor();

    await agent.act(addTodo, { params: { title } });

    await expect.poll(() => checkbox(page, title).isVisible()).toBe(true);
    await expect.poll(() => remaining(page).textContent()).toBe('2 remaining');
  });

  test('excludes a completed todo', async ({ agent, page }) => {
    const todo = checkbox(page, title);
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    // The second todo shown: this list adds new todos at the end.
    await agent.act(markDone, { params: { title } });

    await expect.poll(() => todo.isChecked()).toBe(true);
    await expect.poll(() => checkbox(page, other).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('excludes every completed todo among several', async ({ agent, page }) => {
    const todo = checkbox(page, title);
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await agent.act(addTodo, { params: { title: third } });
    await checkbox(page, third).waitFor();

    await agent.act(markDone, { params: { title } });

    await expect.poll(() => todo.isChecked()).toBe(true);
    await expect.poll(() => checkbox(page, other).isChecked()).toBe(false);
    await expect.poll(() => checkbox(page, third).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('2 remaining');
  });

  test('counts a todo again when it is unchecked', async ({ agent, page }) => {
    const todo = checkbox(page, title);
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();
    await agent.act(markDone, { params: { title } });
    await page.getByRole('checkbox', { name: title, exact: true, checked: true }).waitFor();

    await agent.act('Mark {title} as not done', { params: { title } });

    await expect.poll(() => todo.isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('2 remaining');
  });

  test('shows zero when every todo is done', async ({ agent, page }) => {
    const todo = checkbox(page, title);
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    await agent.act(markDone, { params: { title } });

    await expect.poll(() => todo.isChecked()).toBe(true);
    await expect.poll(() => remaining(page).textContent()).toBe('0 remaining');
  });

  test('drops a deleted todo from the count', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await checkbox(page, title).waitFor();

    await agent.act('Delete the todo named {title}', { params: { title } });

    await expect.poll(() => checkbox(page, title).count()).toBe(0);
    await expect.poll(() => checkbox(page, other).isVisible()).toBe(true);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('keeps the count when a done todo is deleted', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await checkbox(page, title).waitFor();
    await agent.act(markDone, { params: { title } });
    await page.getByRole('checkbox', { name: title, exact: true, checked: true }).waitFor();

    await agent.act('Delete the todo named {title}', { params: { title } });

    await expect.poll(() => checkbox(page, title).count()).toBe(0);
    await expect.poll(() => checkbox(page, other).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });

  test('hides the count when the list is empty', async ({ page }) => {
    await expect.poll(() => page.getByText('Nothing to do yet.').isVisible()).toBe(true);
    await expect.poll(() => remaining(page).isHidden()).toBe(true);
  });

  test('keeps the count after a reload', async ({ agent, page }) => {
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await checkbox(page, title).waitFor();
    await agent.act(markDone, { params: { title } });
    await page.getByRole('checkbox', { name: title, exact: true, checked: true }).waitFor();

    await page.goto('/');

    await expect.poll(() => checkbox(page, title).isChecked()).toBe(true);
    await expect.poll(() => checkbox(page, other).isChecked()).toBe(false);
    await expect.poll(() => remaining(page).textContent()).toBe('1 remaining');
  });
});
