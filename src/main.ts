import './style.css';
import {
  addTodo,
  clearCompleted,
  countRemaining,
  filterTodos,
  loadTodos,
  removeTodo,
  saveTodos,
  toggleTodo,
  type Todo,
  type TodoFilter,
} from './todos.ts';

const form = document.querySelector<HTMLFormElement>('.add-form')!;
const input = document.querySelector<HTMLInputElement>('#new-todo')!;
const list = document.querySelector<HTMLUListElement>('.todo-list')!;
const filterButtons = document.querySelectorAll<HTMLButtonElement>('.todo-filters button');
const clearButton = document.querySelector<HTMLButtonElement>('.clear-completed')!;
const empty = document.querySelector<HTMLParagraphElement>('.empty')!;
const remaining = document.querySelector<HTMLParagraphElement>('.remaining')!;

let todos: Todo[] = loadTodos(localStorage);

function update(next: Todo[]): void {
  todos = next;
  saveTodos(localStorage, todos);
  render();
}

function currentFilter(): TodoFilter {
  switch (location.hash) {
    case '#/active':
      return 'active';
    case '#/completed':
      return 'completed';
    default:
      return 'all';
  }
}

function render(): void {
  const filter = currentFilter();
  for (const button of filterButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
  list.replaceChildren(
    ...filterTodos(todos, filter).map((todo) => {
      const item = document.createElement('li');
      item.className = todo.done ? 'todo done' : 'todo';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = `todo-${todo.id}`;
      checkbox.checked = todo.done;
      checkbox.addEventListener('change', () => update(toggleTodo(todos, todo.id)));

      const label = document.createElement('label');
      label.htmlFor = checkbox.id;
      label.textContent = todo.title;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', `Delete ${todo.title}`);
      remove.addEventListener('click', () => update(removeTodo(todos, todo.id)));

      item.append(checkbox, label, remove);
      return item;
    }),
  );
  empty.hidden = todos.length > 0;
  const openCount = countRemaining(todos);
  remaining.textContent = `${openCount} remaining`;
  clearButton.hidden = openCount === todos.length;
  remaining.hidden = todos.length === 0;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const title = input.value.trim();
  if (!title) return;
  update(addTodo(todos, title));
  input.value = '';
  input.focus();
});

clearButton.addEventListener('click', () => update(clearCompleted(todos)));

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    if (button.dataset.filter === 'all') {
      if (!location.href.includes('#')) return;
      history.pushState(null, '', location.pathname + location.search);
      render();
    } else {
      location.hash = `/${button.dataset.filter}`;
    }
  });
}

window.addEventListener('hashchange', render);

render();
