# Vendor-neutral factory: дизайн

Дата: 2026-12-12. Статус: черновик на согласование.

## Зачем

Фабрика сейчас прибита к двум сервисам:

- **E2B**: каждая песочница агента (`factory/src/sandbox.ts`), браузеры для e2e (`e2bBrowsers()` в `e2e.config.ts`), шаблоны (`factory/template/build.ts`), `doctor` и `smoke` в `factory/src/cli.ts`, `allowedHosts` в `vite.config.ts`.
- **Vercel AI Gateway**: доступ к не-Claude моделям агентов (`factory/src/agent.ts`, `isGatewayModel` в `prompts.ts`), фолбэк для Claude, модель e2e-верификатора (`gateway()` в `e2e.config.ts`), `providerOptions.gateway` у ревьюера.

К тому же агентный рантайм один: Claude Code через Claude Agent SDK.

Нужна версия в форке на GitHub-аккаунте пользователя, где всё это выбирается конфигом:

1. **Песочница**: `docker` или `local`. E2B удаляется целиком (решение пользователя); интерфейс позволяет вернуть его отдельным драйвером позже.
2. **Агентный рантайм** на каждую роль: Claude Code, Codex, OpenCode и любые другие агенты с ACP.
3. **Авторизация**: API-ключ **или** подписка (Claude Pro/Max, ChatGPT и т.п.), смотря что поддерживает рантайм.
4. **Модели**: никакого AI Gateway. OpenAI-совместимые эндпоинты работают через рантаймы, которые умеют их сами (OpenCode, Codex), и через верификатор.

## Цели

- Вся фабрика работает на одной машине с Docker и одной подпиской Claude, без E2B и Vercel.
- В конфиге одна строка решает, на каком рантайме работает роль (planner/implementer/reviewer/merger).
- Новый ACP-агент добавляется записью в конфиге, без нового кода.
- Правила безопасности не слабеют. GitHub-токен не попадает в окружение агентов. Мерджер вливает только коммит, который одобрил ревьюер, и только при зелёном CI.

## Не-цели

- Свой прокси, который переводит Anthropic API в OpenAI API. OpenAI-совместимые модели подключаются через рантайм, который говорит с ними сам: OpenCode (провайдер `openai-compatible` с `baseURL`) или Codex (`model_providers`).
- Сохранять паритет с Claude Agent SDK по `maxBudgetUsd` и точной стоимости. Где рантайм не отдаёт usage, его в трейсе нет.
- Менять todo-приложение, тесты приложения и промпты сверх снятия упоминаний E2B и Gateway.

## Анти-цели (провал, даже если «работает»)

- GitHub-токен виден агенту: в env, файле или git config песочницы.
- Мерджер может влить неодобренный коммит.
- Для запуска по-прежнему нужен `E2B_API_KEY` или `AI_GATEWAY_API_KEY`, или в зависимостях остались `e2b`, `@e2e-dev/e2b`.
- Под каждый рантайм пишется свой адаптер.

## Подходы (выбран A)

- **A. Единый ACP-адаптер для всех рантаймов (выбран пользователем).** Фабрика это ACP-клиент. В песочнице она запускает команду агента (`claude-code-acp`, `codex-acp`, `opencode acp`, ...) и говорит с ней JSON-RPC по stdio. Один код на все рантаймы, «и пр.» почти бесплатно. Цена: структурированный вывод и бюджеты приходится делать поверх протокола, телеметрии меньше, чем у нативного SDK.
- B. Нативный адаптер на каждый рантайм (Agent SDK, `codex exec --output-schema`, OpenCode SDK). У каждого максимум возможностей, но три кодовые базы, и новый агент означает новый код.
- C. Гибрид: Claude на нативном SDK, остальные через ACP. Два пути. Пользователь выбрал A ради единообразия.

## Дизайн

### 1. Песочница: интерфейс `Sandbox` и два драйвера

`factory/src/sandbox/` заменяет `factory/src/sandbox.ts`.

```ts
interface Sandbox {
  readonly id: string;
  readonly repoDir: string;
  readonly appUrl: string; // URL приложения для браузера e2e
  exec(cmd: string, opts?): Promise<ExecResult>; // без throw на ненулевом коде
  spawn(argv: string[], opts: { cwd; env }): SandboxProcess; // stdin/stdout/stderr-потоки, kill, exit
  readFile(path): Promise<Uint8Array>;
  writeFile(path, bytes): Promise<void>;
  kill(): Promise<void>;
}
```

`Workspace` остаётся тонкой обёрткой над `Sandbox` и сохраняет нынешнее поведение: `execOrThrow`, `gitRemote` с токеном только в одной команде, `clone`, `download`, редактирование секретов в выводе.

- **docker** (по умолчанию). Образ собирается из `factory/template/Dockerfile` на базе того же `mcr.microsoft.com/playwright:v1.65.1-noble`. Внутри git, ripgrep, ffmpeg, Node 24, pnpm и **все** настроенные ACP-рантаймы. `docker run -d` с именем `factory-<run>-<purpose>` и меткой для уборки, `docker exec` для команд и spawn, `docker cp` для файлов. Браузер e2e работает внутри того же контейнера (`browsers: 'local'`), поэтому `appUrl = http://localhost:<appPort>`. CPU и память берутся из конфига.
- **local**. `mkdtemp` на хосте, `child_process` для команд. Изоляции нет. `doctor` и лог предупреждают об этом явно. Нужен для отладки и для CI-раннера, где Docker недоступен. Рантаймы должны стоять на хосте.
- **e2b**: удаляется. Пакеты `e2b` и `@e2e-dev/e2b`, `factory/template/build.ts`, шаблон `e2e-chromium`, `trafficToken`/`APP_TRAFFIC_TOKEN`, `E2E_BROWSER=e2b` уходят из кода, конфигов и доков.

`pnpm factory template` делает `docker build` образа, параметризованного списком рантаймов из конфига.

### 2. Агенты: ACP-раннер

`factory/src/agent.ts` переписывается на ACP-клиент (`@agentclientprotocol/sdk` или актуальный пакет протокола, выберет билдер). Раннер:

1. запускает в песочнице `harness.command` через `sandbox.spawn` и передаёт env авторизации (см. §3);
2. делает `initialize` и `session/new` с `cwd = repoDir` и `mcpServers`:
   - `e2e`: stdio, `pnpm exec e2e mcp` (как сейчас);
   - `factory-result`: stdio, `node factory/src/result-mcp.ts` в песочнице (см. ниже);
3. выставляет модель и effort через ACP (`session/set_model`, config options), если агент их объявил. Если не объявил, пишет предупреждение в трейс и не падает;
4. отправляет `session/prompt`. Системный промпт роли идёт первым блоком промпта, потому что в ACP нет отдельного system;
5. отвечает на `session/request_permission`: по умолчанию «allow always». Для ролей с `readOnly: true` правки (`kind: edit/delete/move`) отклоняются;
6. пишет каждое `session/update` (сообщения, tool calls, план, usage, если есть) в `StageTrace`;
7. ограничивает работу таймаутом `timeoutMs` из frontmatter, а по истечении делает `session/cancel` и kill.

**Структурированный вывод.** Результат агента нельзя брать из файла в песочнице: в песочнице ревьюера лежит код PR, и тест или setup-скрипт может подделать `verdict: approve`. Поэтому:

- Инструмент `submit_result` предоставляет stdio MCP-сервер, **запечённый в образ** (`/opt/factory/result-mcp.mjs`), а не взятый из репо. Для `local` сервер запускается из checkout фабрики на хосте. Сервер только валидирует аргументы по схеме (её хост передаёт в args при старте) и возвращает ошибку или «принято».
- Хост берёт результат **из ACP-потока**: из `rawInput` последнего успешного `tool_call` с `submit_result`, и сам валидирует его по той же схеме.
- Если рантайм не отдаёт `rawInput`, хост требует, чтобы последнее сообщение агента было тем же JSON в блоке ```json, и разбирает текст ответа модели. Этот текст приходит от модели, код в песочнице его не подделает.
- Если результата нет или он невалиден, хост один раз переспрашивает в той же сессии, потом падает с `AgentError`.

**Продолжение сессии** (implementer → fix-checks → review fixes). ACP-процесс и сессия имплементера живут, пока жив его workspace, и следующий промпт уходит в ту же сессию. `session/load` используется, только если процесс упал и агент заявил `loadSession`.

**Read-only планировщик.** Помимо отказа в permission, после этапа хост делает `git status --porcelain` и, если есть изменения, пишет предупреждение и делает `git checkout -- . && git clean -fd`.

### 3. Рантаймы и авторизация

В `factory.config.ts` появляется реестр рантаймов:

```ts
harnesses: {
  claude: {
    command: ['claude-code-acp'],
    install: 'npm i -g <пакет claude-code-acp>',
    env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL'],
  },
  codex: {
    command: ['codex-acp'],
    install: 'npm i -g <пакет codex-acp> @openai/codex',
    env: ['OPENAI_API_KEY'],
    files: [{ from: '~/.codex/auth.json', to: '~/.codex/auth.json', optional: true }], // ChatGPT-подписка
  },
  opencode: {
    command: ['opencode', 'acp'],
    install: 'npm i -g opencode-ai',
    env: ['OPENCODE_*', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY'],
    files: [
      { from: '~/.local/share/opencode/auth.json', to: '~/.local/share/opencode/auth.json', optional: true },
      { from: 'factory/harness/opencode.json', to: '~/.config/opencode/opencode.json', optional: true }, // openai-compatible провайдеры
    ],
  },
}
```

- `env` содержит имена переменных хоста, которые пробрасываются в процесс агента. Переменные, которых нет, не передаются. Поддерживается шаблон `PREFIX_*`.
- `files` это файлы с хоста, которые копируются в песочницу до старта. Так работают подписки: пользователь один раз делает `codex login` или `opencode auth login` на хосте. Для Claude подписка передаётся через `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`).
- `GITHUB_TOKEN` и `FACTORY_GITHUB_TOKEN` никогда не пробрасываются, даже если их случайно перечислить. Это проверяется в коде и в тесте.
- Креды верификатора e2e (§5) добавляются к env ролей, которые гоняют тесты: implementer и reviewer. Planner и merger их не получают.
- OTel-переменные Claude Code (`stage.run.telemetry.claudeEnv`) передаются только рантайму `claude`.

Frontmatter роли (`factory/prompts/<role>/system.md`):

```yaml
harness: claude # ключ из harnesses
model: claude-opus-5-5 # передаётся рантайму как есть; формат id задаёт рантайм
effort: medium # необязательно
timeoutMs: 3600000
readOnly: true # для planner
```

`providerOptions`, `maxBudgetUsd`, `maxTurns` и `disallowedTools` удаляются. `isGatewayModel` удаляется.

По умолчанию все четыре роли работают на `harness: claude`: planner, reviewer и merger на `claude-opus-5-5` (effort как в оригинале), implementer на `claude-opus-5-5`.

### 4. Мерджер без инструментов на хосте

Сейчас `merge_pull_request`, `push_branch` и `pull_request_status` это in-process MCP на хосте. В ACP-рантаймах внутри песочницы хост в общем случае недоступен (и не должен быть нужен), поэтому GitHub-действия переходят в код пайплайна:

1. Хост сам собирает статус PR (mergeable, head, approved SHA, checks) и подставляет его в промпт мерджера.
2. Мерджер возвращает через `submit_result` одно из трёх: `{ action: 'merge', reason }`, `{ action: 'pushed', reason }` (он слил base в ветку и закоммитил, но не пушил) или `{ action: 'blocked', reason }`.
3. Хост выполняет действие. Для `merge` вызывается нынешний `mergeWhenReady` без изменений, со всеми проверками и ожиданием CI. Если он отказал (base ушла вперёд, не mergeable, упал check, истекло ожидание CI), текст отказа и свежий статус уходят мерджеру в ту же сессию следующим промптом, как сейчас агент видит ответ инструмента. Так до 3 раз, потом StopRun `blocked`. Для `pushed` хост сам делает `push` без force через `workspace.gitRemote`, и PR уходит на повторное ревью, как сейчас. Для `blocked` срабатывает StopRun.

`factory/src/tools.ts` сводится к `mergeWhenReady`, `createSdkMcpServer` уходит. Тесты `mergeWhenReady` остаются.

### 5. e2e-верификатор

`factory/prompts/e2e-verifier.md` получает во frontmatter `provider`:

- `acp-claude` (по умолчанию): `claudeCode()` из `@e2e-dev/acp`. Работает по подписке или ключу Claude, модель задаётся опцией executor-а, если он её поддерживает;
- `acp-codex`: `codex()` из `@e2e-dev/acp`;
- `anthropic`: `@ai-sdk/anthropic`, `ANTHROPIC_API_KEY`;
- `openai-compatible`: `@ai-sdk/openai-compatible` с `baseUrl` и `apiKeyEnv` из frontmatter;
- `e2e-login`: модель из `npx e2e login openai|github-copilot`, если e2e даёт для этого API в конфиге (билдер проверит по документации e2e; если нет, вариант убирается).

`e2e.config.ts` собирает `agents.default` по этому полю. Браузер всегда локальный Chromium (в контейнере или на хосте), `e2bBrowsers()` и заголовок трафика удаляются. `allowedHosts` для E2B в `vite.config.ts` удаляется. Поле `e2e.browsers` в конфиге фабрики удаляется.

### 6. CLI, CI, документация

- `pnpm factory doctor` проверяет выбранный драйвер (docker daemon и образ / предупреждение для local), для каждой роли наличие команды рантайма в образе и хотя бы одного источника авторизации, авторизацию верификатора и GitHub-токен.
- `pnpm factory smoke` работает на обоих драйверах.
- `pnpm factory cleanup` убивает контейнеры с меткой фабрики (новая команда, нужна для docker).
- `.github/workflows/factory.yml` использует драйвер `docker` на `ubuntu-latest`. Секреты: `ANTHROPIC_API_KEY` **или** `CLAUDE_CODE_OAUTH_TOKEN`, плюс необязательные ключи других рантаймов. Образ собирается в job (с кэшем слоёв GitHub Actions). `ci.yml`: ключ верификатора вместо `AI_GATEWAY_API_KEY`.
- `.env.example`, `README.md`, `AGENTS.md`, промпты: упоминания E2B и Gateway заменяются на нейтральные («в песочнице», «в Docker-контейнере»). В README появляются разделы «Песочницы», «Рантаймы агентов», «Авторизация: ключ или подписка» с примером OpenCode + OpenAI-совместимый эндпоинт.
- Тесты `tests/factory-agents.e2e.ts`: тесты gateway-авторизации заменяются тестами env/files рантаймов (включая проверку, что GitHub-токен не пробрасывается), разбора frontmatter, новой логики мерджера и неизменного `mergeWhenReady`. Тест публикации, где сейчас подменён E2B, переходит на фейковый `Sandbox`. ACP-раннер тестируется на фейковом ACP-агенте (скрипт, говорящий ACP по stdio): структурированный вывод, переспрос, отказ правок для readOnly, таймаут, продолжение сессии.

### 7. Форк

`gh repo fork e2e-inc/e2e-software-factory` на аккаунт пользователя (решение пользователя), с remote `fork`. Работа идёт в ветке `vendor-neutral`, которая пушится в форк, и в форке открывается PR в его `main`.

## Готово, когда

- `pnpm check` и `pnpm test:e2e` проходят, включая новые тесты на фейковом ACP-агенте.
- `pnpm factory doctor` и `pnpm factory smoke` проходят на драйвере `docker` на машине пользователя с подпиской Claude (`CLAUDE_CODE_OAUTH_TOKEN`).
- В коде, конфигах, CI, README, AGENTS.md и промптах нет `e2b`, `@e2e-dev/e2b`, `ai-gateway.vercel.sh`, `AI_GATEWAY_API_KEY`, `E2B_API_KEY`. Вендорный скилл `.agents/skills/e2e/` (документация пакета e2e) не трогается.
- Форк создан на аккаунте пользователя, ветка `vendor-neutral` запушена, PR в `main` форка открыт. Секреты и настройки форка не трогаются, полный прогон фабрики на issue не делается.
- Codex и OpenCode проверяются тестами с фейковым ACP-агентом и сборкой образа (команды есть в образе). Живой прогон на них не обязателен.

## Что остаётся билдеру

- Точные имена и версии пакетов ACP-адаптеров (`claude-code-acp`, `codex-acp`) и ACP SDK на сегодня. Проверить по npm и документации.
- Как каждый рантайм принимает модель и effort через ACP. Где не принимает, использовать фолбэк через env или конфиг рантайма и документировать.
- Маппинг `session/update` в нынешний формат `StageTrace` и вьюер трейсов.
- Детали Docker-драйвера: стриминг stdin/stdout через `docker exec -i`, лимиты ресурсов, uid пользователя в контейнере.

## Решения, принятые мной (можно оспорить)

- Мерджер без инструментов на хосте, GitHub-действия выполняет пайплайн (§4). Иначе нужен сетевой доступ из песочницы к хосту или токен в песочнице.
- Структурированный вывод через stdio MCP `submit_result` в песочнице (§2).
- Сессия имплементера держится живым ACP-процессом, а не через `session/load`.
- Результат агента берётся из ACP-потока на хосте, а не из файла в песочнице: файл в PR не может подменить одобрение (§2).
- Известный предел (решение после финального ревью): агент и запущенный им код PR работают под одним пользователем, поэтому процесс из PR может дописать строку в stdout агента через `/proc`. Закрыть это внутри одного uid нельзя. Атакующий, способный заставить имплементера написать такой код, тем же путём (промпт-инъекция через issue) может уговорить и ревьюера, поэтому новых возможностей это ему не даёт.
- Git с токеном работает только на хосте, в зеркале репозитория: песочница получает и отдаёт коммиты бандлами (решение после финального ревью).
- Отказ `mergeWhenReady` возвращается мерджеру в той же сессии, до 3 раз (§4).
- Креды верификатора только у implementer и reviewer (§3).
- Docker по умолчанию.
- Верификатор по умолчанию `acp-claude`, чтобы всё работало на одной подписке Claude.
