import type { Listing } from "../../../shared/types.ts";
import { uah } from "../lib/filters.ts";
import { ago, currencySign, money, safeUrl } from "../lib/format.ts";

const SOURCE_LABEL = { olx: "OLX", monomarket: "monoмаркет" } as const;

export function Lot({
  item,
  median,
  why,
  onHide,
  onBlock,
}: {
  item: Listing;
  median: number | null;
  why?: string;
  onHide?: (id: string) => void;
  onBlock?: (sellerId: string, name: string) => void;
}) {
  // median is in UAH, so compare the UAH price (USD/EUR lots are converted on the server)
  const priceUah = uah(item);
  const delta = priceUah != null && median ? (priceUah - median) / median : null;
  const deltaText =
    delta == null ? null : Math.abs(delta) < 0.08 ? "≈ ринок" : `${delta < 0 ? "−" : "+"}${Math.round(Math.abs(delta) * 100)}% від ринку`;
  const deltaTone = delta == null ? "" : delta <= -0.08 ? "is-deal" : delta >= 0.25 ? "is-high" : "";
  const params = item.params.slice(0, 3);
  const href = safeUrl(item.url);
  const image = safeUrl(item.image);

  return (
    <li className="lot">
      <a className="lot-photo" href={href ?? undefined} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden>
        {image ? (
          <img src={image} alt="" width={480} height={360} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
        ) : (
          <span className="lot-nophoto">без фото</span>
        )}
      </a>

      <div className="lot-body">
        <h3 className="lot-title">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {item.title}
            </a>
          ) : (
            item.title
          )}
        </h3>
        <p className="lot-meta">
          {item.city && <span>{item.city}</span>}
          {item.createdAt && <span title={`Створено ${new Date(item.createdAt).toLocaleString("uk-UA")}`}>{ago(item.createdAt)}</span>}
          {item.source === "olx" ? (
            <span>{item.isBusiness ? "бізнес" : "приватна особа"}</span>
          ) : (
            <span className="lot-source">{SOURCE_LABEL[item.source]}</span>
          )}
          {item.rating && (
            <span title={`${item.rating.count} оцінок`}>
              ★ {item.rating.value.toFixed(1)} ({item.rating.count})
            </span>
          )}
        </p>
        <p className="lot-flags">
          {item.discountPercent && <span className="flag is-sale">знижка {item.discountPercent}%</span>}
          {item.delivery && <span className="flag">доставка</span>}
          {item.pickup && (
            <span className="flag" title="Продавець пише про самовивіз або особисту зустріч">
              самовивіз
            </span>
          )}
          {item.condition === "new" && <span className="flag">нове</span>}
          {item.exchange && <span className="flag">обмін</span>}
          {item.category && item.source === "olx" && <span className="flag is-cat">{item.category.name}</span>}
          {params.map((p, i) => (
            <span key={`${p.name}:${i}`} className="flag is-param" title={p.name}>
              {p.value}
            </span>
          ))}
          {why && <span className="flag is-why">через {why}</span>}
        </p>
      </div>

      <div className="lot-side">
        <div className={`tag ${item.price == null ? "is-empty" : ""}`}>
          {item.free ? (
            <span className="tag-price">Безкоштовно</span>
          ) : item.price != null ? (
            <span className="tag-price">
              {item.priceIsFrom && <small className="tag-from">від</small>}
              {money(item.price)}
              <small>{currencySign(item.currency)}</small>
            </span>
          ) : (
            <span className="tag-price">—</span>
          )}
          {!item.free && item.price != null && item.currency !== "UAH" && priceUah != null && (
            <span className="tag-uah" title="За курсом НБУ">
              ≈ {money(priceUah)} грн
            </span>
          )}
          {item.negotiable && <span className="tag-note">торг</span>}
        </div>
        {deltaText && <p className={`delta ${deltaTone}`}>{deltaText}</p>}
        {(onHide || (onBlock && item.sellerId)) && (
          <div className="lot-actions">
            {onHide && (
              <button className="btn-ghost" onClick={() => onHide(item.id)} title="Більше не показувати це оголошення">
                Сховати
              </button>
            )}
            {onBlock && item.sellerId && (
              <button
                className="btn-ghost"
                onClick={() => onBlock(item.sellerId!, item.sellerName ?? "продавець")}
                title={`Сховати всі оголошення продавця ${item.sellerName ?? ""}`}
              >
                Блок продавця
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
