import './style.css';
import {
  addTodo,
  clearCompleted,
  countRemaining,
  loadTodos,
  removeTodo,
  saveTodos,
  toggleTodo,
  type Todo,
} from './todos.ts';

const form = document.querySelector<HTMLFormElement>('.add-form')!;
const input = document.querySelector<HTMLInputElement>('#new-todo')!;
const feedback = document.querySelector<HTMLParagraphElement>('#new-todo-feedback')!;
const list = document.querySelector<HTMLUListElement>('.todo-list')!;
const clearButton = document.querySelector<HTMLButtonElement>('.clear-completed')!;
const empty = document.querySelector<HTMLParagraphElement>('.empty')!;
const remaining = document.querySelector<HTMLParagraphElement>('.remaining')!;

let todos: Todo[] = loadTodos(localStorage);

function update(next: Todo[]): void {
  todos = next;
  saveTodos(localStorage, todos);
  render();
}

function render(): void {
  list.replaceChildren(
    ...todos.map((todo) => {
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
  const next = addTodo(todos, title);
  if (next === todos) {
    feedback.textContent = 'That todo is already on the list';
    return;
  }

  feedback.textContent = '';
  update(next);
  input.value = '';
  input.focus();
});

input.addEventListener('input', () => {
  feedback.textContent = '';
});

clearButton.addEventListener('click', () => update(clearCompleted(todos)));

render();
