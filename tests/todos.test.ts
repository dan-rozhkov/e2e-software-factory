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
