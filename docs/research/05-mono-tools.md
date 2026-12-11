# Инструменты MCP mono-ecom (снято после реального входа, 2026-12-01)

Источник: `tools/list` на `https://ai.monoecom.tech/mcp` после OAuth-входа пользователя.
Всего 22 инструмента. Схемы входных параметров (`inputSchema`) пока не сняты. Статус-эндпоинт их отрезал; теперь `/api/mono/status` отдаёт их целиком.

## monoмаркет: `market__*`
| Инструмент | Тип | Суть |
|---|---|---|
| `market__search_products` | read | Поиск товаров. Одна страница результатов с полями best price, discount, rating, `bestOfferId`, `productUrl`, `photoUrl`. Также отдаёт фильтры и категории со счётчиками. Отдельные параметры `priceFromUah` / `priceToUah` / `minRatingOutOf5`, `filters` (объект код→опции), `categories`, пагинация `offset` / `nextOffset`. Цены в целых гривнах. **Лимит: несколько вызовов в секунду на покупателя.** |
| `market__get_product` | read | Карточка товара: описание, характеристики, вариации, все офферы продавцов, доставка, гарантия, `productUrl`, `photoUrls` (до 5). |
| `market__get_cart` | read | Корзина пользователя |
| `market__add_to_cart` / `remove_from_cart` / `set_cart_item_quantity` / `clear_cart` | **write** | Изменение корзины. Шукач их не вызывает. |
| `market__create_checkout_link` | write-ish | Ссылка на оплату в приложении |
| `market__list_my_orders` / `market__get_order` | read | Заказы пользователя |

Шукач использует **только** `market__search_products`, и только на чтение.

## monoбазар: `bazar__*`
Все инструменты работают с **объявлениями текущего продавца**:
- `list_my_advertisements`, `find_my_advertisement`
- `create_advertisement_draft`, `answer_advertisement_draft_questions`, `get_advertisement_draft`, `publish_advertisement_draft`
- `create_photo_upload_link`, `add_advertisement_photo`
- `update_advertisement_price` / `title` / `description`, `delete_advertisement`

**Поиска по чужим объявлениям monoбазара нет.** Поэтому источник monoбазар убран из интерфейса. Вернуть его можно, если mono добавит публичный поиск.

## Реальный формат `market__search_products` (проверено после входа)
inputSchema:
- `query`, `categories[]`, `filters{}`
- `priceFromUah`, `priceToUah`, `minRatingOutOf5`
- `sort`: `relevance` / `price.asc` / `price.desc`
- `limit`: **по умолчанию 10, максимум 24**
- `offset`

Ответ (JSON в `content[0].text`):
```json
{ "products": [{ "productId", "title", "priceUah", "priceIsFrom", "discountPercent", "bestOfferId",
    "availability", "ratingOutOf5", "ratingCount", "photoUrl", "productUrl" }],
  "total": 100, "hasMore": true, "nextOffset": 3,
  "filters": [{ "code": "brand", "title": "Бренд", "options": [{ "code", "title", "count" }] }, ...] }
```

Особенности:
- `productUrl` приходит с `?utm_source=mcp&utm_medium=ai_assistant`. Шукач эти метки срезает.
- Подвох: у `filters[].options` тоже есть `title`. Поэтому эвристика «самый большой массив с title» могла принять список брендов за товары. Сейчас `products` маппятся явно (`marketProduct` в `server/mono/search.ts`).
- Проверка «Sony WH-1000XM5»: 72 товара за 3 страницы по 24. Сито оставляет 4 (XM5 в 4 цветах, XM6 и прочие отсеяны).

## Выводы для кода
- Поисковый инструмент выбирается явно по имени `market__search_products`, эвристика остаётся запасной.
  Старая эвристика ошибалась: в описании поиска есть «not for Bazar (Базар)», и за это снимались баллы.
- Поля результата, которые ожидаем (точные имена проверить на первом реальном ответе): best price, `productUrl`, `photoUrl`, `productId`, `bestOfferId`, rating, discount.
