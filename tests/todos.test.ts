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

describe('duplicate todos', () => {
  const title = 'Write the release notes';
  const other = 'Book the venue';
  const paddedTitle = '  wRiTe ThE rElEaSe NoTeS  ';
  const message = 'That todo is already on the list';
  const addTodo = 'Add a todo named {title}';

  test.for([
    { submitted: title, route: 'Add' },
    { submitted: paddedTitle, route: 'Enter' },
  ])('refuses an existing title via $route', async ({ submitted, route }, { agent, page }) => {
    const input = page.getByRole('textbox', { name: 'New todo', exact: true });
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    const remaining = page.getByRole('status', { name: 'Remaining', exact: true });
    await agent.act(addTodo, { params: { title: other } });
    await agent.act(addTodo, { params: { title } });

    await input.fill(submitted);
    if (route === 'Add') {
      await page.getByRole('button', { name: 'Add', exact: true }).click();
    } else {
      await input.press('Enter');
    }

    await expect.poll(() => list.getByRole('listitem').count()).toBe(2);
    await expect.poll(() => list.getByRole('checkbox', { name: other, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => list.getByRole('checkbox', { name: title, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => remaining.textContent()).toBe('2 remaining');
  });

  test('refuses the title of a completed todo after reload', async ({ agent, page }) => {
    const input = page.getByRole('textbox', { name: 'New todo', exact: true });
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    const original = list.getByRole('checkbox', { name: title, exact: true, checked: true });
    await agent.act(addTodo, { params: { title } });
    await agent.act('Mark {title} as done', { params: { title } });
    await original.waitFor();
    await page.goto('/');

    await input.fill(title);
    await input.press('Enter');

    await expect.poll(() => list.getByRole('listitem').count()).toBe(1);
    await expect.poll(() => original.isVisible()).toBe(true);
    await expect.poll(() => page.getByText(message, { exact: true }).isVisible()).toBe(true);
  });

  test('shows duplicate feedback beside the submitted text', async ({ agent, page }) => {
    const form = page.getByRole('form', { name: 'Add a todo', exact: true });
    const input = form.getByRole('textbox', { name: 'New todo', exact: true });
    const feedback = form.getByText(message, { exact: true });
    await agent.act(addTodo, { params: { title } });

    await input.fill(paddedTitle);
    await input.press('Enter');

    await expect.poll(() => feedback.isVisible()).toBe(true);
    await expect.poll(() => input.inputValue()).toBe(paddedTitle);
    await expect.poll(() => input.getAttribute('aria-describedby')).toBe(await feedback.getAttribute('id'));
    await expect
      .poll(async () => {
        const field = await input.boundingBox();
        const messageBounds = await feedback.boundingBox();
        return !!field && !!messageBounds && messageBounds.x === field.x && messageBounds.y >= field.y + field.height;
      })
      .toBe(true);
  });

  test('clears duplicate feedback on input', async ({ agent, page }) => {
    const input = page.getByRole('textbox', { name: 'New todo', exact: true });
    const feedback = page.getByText(message, { exact: true });
    await agent.act(addTodo, { params: { title } });
    await input.fill(title);
    await input.press('Enter');
    await feedback.waitFor();

    await input.press('End');
    await input.press('Space');

    await expect.poll(() => feedback.isHidden()).toBe(true);
    await expect.poll(() => input.inputValue()).toBe(title + ' ');
  });

  test('adds a different todo after a duplicate', async ({ agent, page }) => {
    const input = page.getByRole('textbox', { name: 'New todo', exact: true });
    const feedback = page.getByText(message, { exact: true });
    const list = page.getByRole('list', { name: 'Todos', exact: true });
    await agent.act(addTodo, { params: { title } });
    await input.fill(title);
    await input.press('Enter');
    await feedback.waitFor();

    await agent.act('Replace the text in New todo with {title} and submit it', { params: { title: other } });

    await expect.poll(() => list.getByRole('listitem').count()).toBe(2);
    await expect.poll(() => list.getByRole('checkbox', { name: title, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => list.getByRole('checkbox', { name: other, exact: true }).isChecked()).toBe(false);
    await expect.poll(() => input.inputValue()).toBe('');
    await expect.poll(() => feedback.isHidden()).toBe(true);
  });
});
