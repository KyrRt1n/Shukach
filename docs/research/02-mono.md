# monoмаркет и monoбазар

Проверено 2026-12-01.

## Сайты
- `monomarket.com.ua` делает 301 на `https://monomarket.ua/`. Это **лендинг без каталога**:
  «Переходьте в розділ маркету або скануй QR код». Покупки идут только в приложении mono.
- `monobazar.com.ua` делает 307 на `https://monobank.ua/`. Публичного веб-каталога нет.
- Значит, обычный HTML-парсинг невозможен.

## Официальный MCP-коннектор mono-ecom
Источник: [dev.ua, 17.10.2026](https://dev.ua/en/news/monobank-zapustyv-vlasnyi-mcp-konektor-1792234620),
анонс в [t.me/OGoMono/2679](https://t.me/OGoMono/2679).

- Endpoint: `https://ai.monoecom.tech/mcp` (Streamable HTTP)
- По статье:
  - **monoмаркет**: поиск и сравнение товаров, корзина, история заказов, ссылка на оформление заказа
  - **monoбазар**: просмотр и управление **своими** объявлениями, создание новых.
    **Поиска по чужим объявлениям в статье нет.** Нужно проверить через `tools/list` после входа.
- Вход по номеру телефона, это OAuth каждого пользователя.

### OAuth (проверено curl)
Без токена `POST /mcp` возвращает `401` с
`WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.

`/.well-known/oauth-protected-resource/mcp`:
```json
{"resource":"https://ai.monoecom.tech/mcp","authorization_servers":["https://ai.monoecom.tech"],"scopes_supported":["mcp"],"resource_name":"monobank marketplace"}
```

`/.well-known/oauth-authorization-server`:
- `authorization_endpoint`: `/oauth/authorize`
- `token_endpoint`: `/oauth/token`, `token_endpoint_auth_methods_supported: ["none"]` (публичный клиент)
- `registration_endpoint`: `/oauth/register`, то есть Dynamic Client Registration
- PKCE `S256`, grants `authorization_code` и `refresh_token`, есть `revocation_endpoint`
- Rate limit: `100/с, 3000/мин`

### Что из этого следует для Шукача
- Анонимно искать в monoмаркете нельзя: каждый посетитель сайта сам входит в mono,
  и Шукач хранит его токен в серверной сессии.
- Названия и схемы инструментов MCP неизвестны до входа. Клиент берёт `tools/list`
  и выбирает инструмент поиска эвристикой, а ответ нормализует универсально.
  Реальный список инструментов снят после входа: см. [05-mono-tools.md](05-mono-tools.md).
  Поиск по monoбазару через коннектор **невозможен**, есть только свои объявления.
- Сторонние «monobank MCP» на GitHub (akutishevsky, Aler1x и другие) работают с личным
  банковским API (выписки, курсы), а не с маркетом. Они нам не подходят.

## Страница входа mono (снято 2026-12-03)
`/oauth/authorize` ставит cookie `SESSION` (Secure, Lax) и делает 302 на `/login`. Это страница mono с reCAPTCHA v3.
1. Номер телефона → `POST /login/push`. В приложение monobank приходит пуш **с кодом**.
2. Код из пуша надо **ввести на странице** (`POST /login/push/verify`), и только потом нажать «Підтвердити» в приложении.
   Если сначала подтвердить в приложении, mono отвечает `CONFIRMED_BEFORE_CODE` и страница стоит на месте.
3. Страница опрашивает `/login/push/status` раз в 2 с. На `APPROVED` отправляется скрытая форма `POST /login/push/complete`,
   дальше mono делает редирект на наш `redirect_uri` с `code` и `state`.

DCR (`/oauth/register`) на любой `redirect_uri` отдаёт один и тот же `client_id: "mcp-client"`, и CSP у страницы нет.

## Вход в Шукаче: что сделано, чтобы он не «застывал»
- Незавершённый вход (`state` → sid, PKCE verifier, redirect_uri) пишется в `data/mono-sessions.json`. Перезапуск сервера посреди входа его больше не теряет.
- Любая ошибка возврата ведёт на `/?mono_error=…`, и строка с ошибкой видна на любом экране, включая главный (раньше на главном её не было).
- У запросов к mono есть таймауты: 20 с на OAuth, 30 с на MCP.
- Каждый шаг пишется в лог сервера с префиксом `[mono-auth]` (без кодов и токенов).
- Весь цикл проверяет `tests/mono-login.test.ts` на поддельном mono (`MONO_ISSUER`):
  старт, возврат, `/?mono=connected`, статус, перезапуск, чужой браузер, отказ, устаревший `state`, настройки прокси Vite.

## Зависание входа 2026-12-04 (на стороне mono)
- Две попытки подряд, вторая из обычного Chrome. Шукач видит старт (`[mono-auth] start`), а возврата от mono нет.
- `GET /login/push/status` долго после нажатия «Підтвердити» в приложении отвечает `{"state":"PENDING","codeVerified":true}`. Даже после истечения кода не приходит ни `APPROVED`, ни `FAILED`.
- При этом токен-эндпоинт mono работает: `refresh_token` grant отдал 200.
- Вывод: подтверждение из приложения не доходит до сервиса входа mono. Код Шукача тут ни при чём.
- **Осторожно:** mono **ротирует refresh token**. Старый после обновления сразу даёт `invalid_grant`. Не обновлять токен вручную в обход сервера: новый токен надо сохранить, иначе сессия теряется.

## Проверка независимым клиентом, 2026-12-05
MCP Inspector 2.13.0 (`npx @modelcontextprotocol/inspector`) — отдельный клиент со своей DCR-регистрацией и своим redirect_uri, Шукач не участвует.
Результат тот же: код принят, пользователь нажал «Підтвердити авторизацію», а `/login/push/status` раз за разом отвечает `{"state":"PENDING","codeVerified":true}`. Возврата в клиент нет.
**Вывод: вход сломан на стороне mono для сторонних клиентов (а может, и для всех). Код Шукача тут ни при чём.**
