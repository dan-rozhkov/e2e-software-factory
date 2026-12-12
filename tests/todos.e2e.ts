import { test } from '@e2e-dev/web';
import { expect, type TestFixtures } from 'e2e';

test.describe('todos', { tags: ['todos'] }, () => {
  test.beforeEach(async ({ app }) => {
    await app.open('/');
  });

  const list = 'Todos';
  const title = 'Write the release notes';
  const other = 'Book the venue';
  const addTodo = 'Add a todo named {title}';
  const markDone = 'Mark {title} as done';
  const clearButton = 'Clear completed';
  const clearDone = 'Click Clear completed once';

  async function addTodos({ agent, screen }: Pick<TestFixtures, 'agent' | 'screen'>, titles: readonly string[]) {
    for (const todoTitle of titles) {
      await agent.act(addTodo, { params: { title: todoTitle } });
      await screen.getByRole('checkbox', todoTitle).waitFor();
    }
  }

  async function completeTodos({ agent, screen }: Pick<TestFixtures, 'agent' | 'screen'>, titles: readonly string[]) {
    for (const todoTitle of titles) {
      await agent.act(markDone, { params: { title: todoTitle } });
      await screen.getByRole('checkbox', todoTitle, { checked: true }).waitFor();
    }
  }

  test('adds a todo to the list', async ({ agent, screen }) => {
    await agent.act(addTodo, { params: { title } });

    await expect(screen.getByRole('checkbox', title)).not.toBeChecked();
    await expect(screen.getByRole('list', list).getByRole('listitem')).toHaveCount(1);
  });

  test('marks a todo as done', async ({ agent, screen }) => {
    const todo = screen.getByRole('checkbox', title);
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await todo.waitFor();

    // The second todo shown: this list adds new todos at the end.
    await agent.act('Mark {title} as done', { params: { title } });

    await expect(todo).toBeChecked();
    await expect(screen.getByRole('checkbox', other)).not.toBeChecked();
  });

  test('deletes a todo', async ({ agent, screen }) => {
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });
    await screen.getByRole('checkbox', title).waitFor();

    await agent.act('Delete the todo named {title}', { params: { title } });

    await expect(screen.getByRole('checkbox', title)).toHaveCount(0);
    await expect(screen.getByRole('checkbox', other)).toBeVisible();
  });

  test('ignores an empty submission', async ({ screen }) => {
    // An exact interaction: the empty submit is the point of the test.
    await screen.getByRole('button', 'Add').tap();

    await expect(screen.getByRole('list', list).getByRole('listitem')).toHaveCount(0);
    await expect(screen.getByRole('button', clearButton)).toBeHidden();
  });

  test('hides Clear completed when all todos are open', async ({ agent, screen }) => {
    const open = 'Sort the mail';
    await agent.act(addTodo, { params: { title: open } });

    await expect(screen.getByRole('checkbox', open, { checked: false })).toBeVisible();
    await expect(screen.getByRole('button', clearButton)).toBeHidden();
  });

  test('shows Clear completed when a todo is completed', async ({ agent, screen }) => {
    const open = 'Pack lunch';
    const done = 'Fill the water bottle';
    await addTodos({ agent, screen }, [open, done]);

    await agent.act(markDone, { params: { title: done } });

    await expect(screen.getByRole('button', clearButton)).toBeVisible();
    await expect(screen.getByRole('checkbox', done)).toBeChecked();
    await expect(screen.getByRole('checkbox', open)).not.toBeChecked();
  });

  test('shows Clear completed after reloading a saved completion', async ({ agent, browser, screen }) => {
    const done = 'Buy envelopes';
    await addTodos({ agent, screen }, ['Find the address', done]);
    await completeTodos({ agent, screen }, [done]);

    await browser.reload();

    await expect(screen.getByRole('button', clearButton)).toBeVisible();
    await expect(screen.getByRole('checkbox', done)).toBeChecked();
  });

  test('hides Clear completed when the last completed todo is reopened', async ({ agent, screen }) => {
    const open = 'Plan the route';
    const done = 'Check the forecast';
    const clear = screen.getByRole('button', clearButton);
    await addTodos({ agent, screen }, [open, done]);
    await completeTodos({ agent, screen }, [done]);
    await clear.waitFor();

    await agent.act('Mark {title} as not done', { params: { title: done } });

    await expect(clear).toBeHidden();
    await expect(screen.getByRole('checkbox', done, { checked: false })).toBeVisible();
    await expect(screen.getByRole('checkbox', open, { checked: false })).toBeVisible();
  });

  test('hides Clear completed when the last completed todo is deleted', async ({ agent, screen }) => {
    const open = 'Send the invitation';
    const done = 'Reserve the room';
    const clear = screen.getByRole('button', clearButton);
    await addTodos({ agent, screen }, [open, done]);
    await completeTodos({ agent, screen }, [done]);
    await clear.waitFor();

    await agent.act('Delete the todo named {title}', { params: { title: done } });

    await expect(clear).toBeHidden();
    await expect(screen.getByRole('checkbox', done)).toHaveCount(0);
    await expect(screen.getByRole('checkbox', open, { checked: false })).toBeVisible();
  });

  test('clears all completed todos while preserving open todos in order', async ({ agent, screen }) => {
    const first = 'Wash the towels';
    const second = 'Fold the blankets';
    const completed = ['Sweep the porch', 'Wipe the counters'] as const;
    await addTodos({ agent, screen }, [first, completed[0], second, completed[1]]);
    await completeTodos({ agent, screen }, completed);

    await agent.act(clearDone);

    const rows = screen.getByRole('list', list).getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole('checkbox', first, { checked: false })).toBeVisible();
    await expect(rows.nth(1).getByRole('checkbox', second, { checked: false })).toBeVisible();
  });

  test('hides Clear completed after clearing the completed todos', async ({ agent, screen }) => {
    const done = 'Refill the soap';
    const clear = screen.getByRole('button', clearButton);
    await addTodos({ agent, screen }, ['Replace the towels', done]);
    await completeTodos({ agent, screen }, [done]);
    await clear.waitFor();

    await agent.act(clearDone);

    await expect(clear).toBeHidden();
  });

  test('keeps the cleared list after reload', async ({ agent, browser, screen }) => {
    const first = 'Draft the agenda';
    const second = 'Print the handouts';
    const completed = ['Confirm the speakers', 'Order the refreshments'] as const;
    const clear = screen.getByRole('button', clearButton);
    await addTodos({ agent, screen }, [first, completed[0], second, completed[1]]);
    await completeTodos({ agent, screen }, completed);
    await clear.waitFor();
    await agent.act(clearDone);
    await clear.waitFor({ state: 'hidden' });

    await browser.reload();

    const rows = screen.getByRole('list', list).getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole('checkbox', first, { checked: false })).toBeVisible();
    await expect(rows.nth(1).getByRole('checkbox', second, { checked: false })).toBeVisible();
  });
});
