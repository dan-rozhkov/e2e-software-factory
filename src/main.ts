import './style.css';
import {
  addTodo,
  clearCompleted,
  countRemaining,
  loadTodos,
  removeTodo,
  renameTodo,
  saveTodos,
  toggleTodo,
  type Todo,
} from './todos.ts';

const form = document.querySelector<HTMLFormElement>('.add-form')!;
const input = document.querySelector<HTMLInputElement>('#new-todo')!;
const list = document.querySelector<HTMLUListElement>('.todo-list')!;
const clearButton = document.querySelector<HTMLButtonElement>('.clear-completed')!;
const empty = document.querySelector<HTMLParagraphElement>('.empty')!;
const remaining = document.querySelector<HTMLParagraphElement>('.remaining')!;

let todos: Todo[] = loadTodos(localStorage);

function update(next: Todo[], renderList = renderTodos): void {
  todos = next;
  saveTodos(localStorage, todos);
  renderList();
  renderStatus();
}

function renderTodos(): void {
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
      label.className = 'visually-hidden';

      const title = document.createElement('span');
      title.className = 'todo-title';

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => update(removeTodo(todos, todo.id)));

      function renderTitle(value: string): void {
        title.textContent = value;
        label.textContent = value;
        remove.setAttribute('aria-label', `Delete ${value}`);
      }

      title.addEventListener('dblclick', () => {
        const editor = document.createElement('input');
        editor.type = 'text';
        editor.className = 'todo-editor';
        editor.setAttribute('aria-label', 'Edit todo title');
        editor.value = title.textContent ?? '';

        const pointerListeners = new AbortController();
        const pointerOptions = { capture: true, signal: pointerListeners.signal };
        let pointerDown = false;
        let blurred = false;
        let finished = false;
        function finish(save: boolean): void {
          if (finished) return;
          finished = true;
          pointerListeners.abort();

          if (!save) {
            editor.replaceWith(title);
            return;
          }

          const next = renameTodo(todos, todo.id, editor.value);
          const renamed = next.find(({ id }) => id === todo.id);
          update(next, () => {
            if (renamed) {
              renderTitle(renamed.title);
              editor.replaceWith(title);
            } else {
              item.remove();
            }
          });
        }

        // Finish a pointer-triggered blur after the browser resolves the click target.
        // A rename can resize the row, and a blank save can remove it altogether.
        document.addEventListener('pointerdown', () => (pointerDown = true), pointerOptions);
        document.addEventListener(
          'pointerup',
          () => {
            pointerDown = false;
            if (blurred) setTimeout(() => finish(true), 0);
          },
          pointerOptions,
        );
        document.addEventListener(
          'pointercancel',
          () => {
            pointerDown = false;
            if (blurred) finish(true);
          },
          pointerOptions,
        );
        document.addEventListener(
          'click',
          () => {
            if (blurred) finish(true);
          },
          pointerOptions,
        );
        editor.addEventListener('blur', () => {
          blurred = true;
          if (!pointerDown) finish(true);
        });
        editor.addEventListener('keydown', (event) => {
          if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
          event.preventDefault();
          finish(event.key === 'Enter');
        });
        title.replaceWith(editor);
        editor.focus();
      });

      renderTitle(todo.title);
      item.append(checkbox, label, title, remove);
      return item;
    }),
  );
}

function renderStatus(): void {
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

renderTodos();
renderStatus();
