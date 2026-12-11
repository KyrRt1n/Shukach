import { useState, type ReactNode } from "react";
import type { RegionFacet } from "../../../shared/types.ts";
import type { Facet, FilterResult, Filters } from "../lib/filters.ts";
import { money } from "../lib/format.ts";
import { PRESETS } from "../lib/presets.ts";
import { REGION_LABELS } from "../lib/regions.ts";
import type { Scope } from "../lib/storage.ts";
import { parseList } from "../lib/text.ts";
import { PriceChart } from "./PriceChart.tsx";

interface Props {
  filters: Filters;
  patch: (p: Partial<Filters>) => void;
  result: FilterResult | null;
  regions: RegionFacet[];
  scope: Scope;
  onScope: (s: Scope) => void;
  onNarrow: (categoryPath: string) => void;
  blockedCount: number;
  onUnblockAll: () => void;
  /** sellerId -> name */
  blocked?: Record<string, string>;
  onUnblock?: (sellerId: string) => void;
}

export function FilterPanel({
  filters: f,
  patch,
  result,
  regions,
  scope,
  onScope,
  onNarrow,
  blockedCount,
  onUnblockAll,
  blocked = {},
  onUnblock,
}: Props) {
  const blockedSellers = Object.entries(blocked);
  // with a region chosen OLX sends no region facet: keep every region pickable (without counts)
  const regionList: RegionFacet[] = regions.length ? regions : Object.entries(REGION_LABELS).map(([slug, label]) => ({ slug, label, count: 0 }));
  const toggleIn = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const singleCat = f.categories.length === 1 ? result?.categories.find((c) => c.id === f.categories[0]) : null;

  return (
    <div className="filter-groups">
      <Group title="Категорія" hint="Чохли, запчастини й готові ПК лежать в інших розділах OLX.">
        <FacetList
          items={result?.categories ?? []}
          selected={f.categories}
          onToggle={(id) => patch({ categories: toggleIn(f.categories, id) })}
          empty="Категорії зʼявляться після пошуку"
        />
        {singleCat?.path && !scope.category && (
          <button className="btn-secondary narrow" onClick={() => onNarrow(singleCat.path!)}>
            Завантажити більше з «{singleCat.label}»
          </button>
        )}
      </Group>

      <Group title="Ціна, грн">
        {result && <PriceChart stats={result.price} min={f.priceMin} max={f.priceMax} />}
        <div className="range">
          <NumInput label="від" value={f.priceMin} onChange={(v) => patch({ priceMin: v })} />
          <span aria-hidden>—</span>
          <NumInput label="до" value={f.priceMax} onChange={(v) => patch({ priceMax: v })} />
        </div>
      </Group>

      <Group title="Відсіювати" hint="Перевіряємо заголовок. Слова з вашого запиту не відсіюються.">
        <ul className="presets">
          {PRESETS.map((p) => (
            <li key={p.id}>
              <label className="check">
                <input type="checkbox" checked={f.presets.includes(p.id)} onChange={() => patch({ presets: toggleIn(f.presets, p.id) })} />
                <span>
                  {p.label}
                  <small>{p.hint}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <TagInput label="Свої стоп-слова" placeholder="напр. 64gb, mini…" values={f.exclude} onChange={(exclude) => patch({ exclude })} />
        <label className="check">
          <input type="checkbox" checked={f.excludeInDescription} onChange={(e) => patch({ excludeInDescription: e.target.checked })} />
          <span>Шукати стоп-слова і в описі</span>
        </label>
      </Group>

      <Group title="Точність">
        <label className="check">
          <input type="checkbox" checked={f.strictTitle} onChange={(e) => patch({ strictTitle: e.target.checked })} />
          <span>
            Усі слова запиту в заголовку
            <small>OLX шукає й в описі оголошення</small>
          </span>
        </label>
        <TagInput label="Обовʼязкові слова" placeholder="напр. neverlock…" values={f.include} onChange={(include) => patch({ include })} />
        <label className="check">
          <input type="checkbox" checked={f.dedupe} onChange={(e) => patch({ dedupe: e.target.checked })} />
          <span>Прибирати дублікати</span>
        </label>
      </Group>

      <Group title="Продавець">
        <Segmented
          value={f.seller}
          options={[
            ["all", "Усі"],
            ["private", "Приватні"],
            ["business", "Бізнес"],
          ]}
          onChange={(seller) => patch({ seller })}
        />
        {blockedSellers.length > 0 && onUnblock && (
          <div className="field">
            <span>Заблоковані продавці</span>
            <ul className="tag-list">
              {blockedSellers.map(([id, name]) => (
                <li key={id}>
                  {name}
                  <button aria-label={`Розблокувати «${name}»`} onClick={() => onUnblock(id)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {blockedCount > 0 && (
          <button className="btn-ghost" onClick={onUnblockAll}>
            Повернути все сховане ({blockedCount})
          </button>
        )}
      </Group>

      <Group title="Стан і свіжість">
        <Segmented
          value={f.condition}
          options={[
            ["any", "Будь-який"],
            ["used", "Вживане"],
            ["new", "Нове"],
          ]}
          onChange={(condition) => patch({ condition })}
        />
        <label className="field">
          <span>Опубліковано</span>
          <select value={f.maxAgeDays} onChange={(e) => patch({ maxAgeDays: Number(e.target.value) })}>
            <option value={0}>будь-коли</option>
            <option value={1}>за добу</option>
            <option value={3}>за 3 дні</option>
            <option value={7}>за тиждень</option>
            <option value={30}>за місяць</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={f.deliveryOnly} onChange={(e) => patch({ deliveryOnly: e.target.checked })} />
          <span>Тільки з OLX-доставкою</span>
        </label>
      </Group>

      <Group title="Де">
        <label className="field">
          <span>Область (шукати на OLX)</span>
          <select value={scope.region} onChange={(e) => onScope({ ...scope, region: e.target.value })}>
            <option value="">Уся Україна</option>
            {regionList.map((r) => (
              <option key={r.slug} value={r.slug}>
                {r.count ? `${r.label} · ${money(r.count)}` : r.label}
              </option>
            ))}
            {scope.region && !regionList.some((r) => r.slug === scope.region) && (
              <option value={scope.region}>{REGION_LABELS[scope.region] ?? scope.region}</option>
            )}
          </select>
        </label>
        <FacetList
          items={result?.cities ?? []}
          selected={f.cities}
          onToggle={(id) => patch({ cities: toggleIn(f.cities, id) })}
          empty="Міста зʼявляться після пошуку"
          collapsed={6}
        />
      </Group>
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="group">
      <h3>{title}</h3>
      {hint && <p className="group-hint">{hint}</p>}
      {children}
    </section>
  );
}

function FacetList({
  items,
  selected,
  onToggle,
  empty,
  collapsed = 7,
}: {
  items: Facet[];
  selected: string[];
  onToggle: (id: string) => void;
  empty: string;
  collapsed?: number;
}) {
  const [all, setAll] = useState(false);
  if (!items.length) return <p className="muted">{empty}</p>;
  // keep selected visible even when collapsed
  const shown = all ? items : items.filter((x, i) => i < collapsed || selected.includes(x.id));
  const max = items[0]?.count || 1;
  return (
    <>
      <ul className="facets">
        {shown.map((x) => (
          <li key={x.id}>
            <label className={`facet ${selected.includes(x.id) ? "is-on" : ""}`}>
              <input type="checkbox" checked={selected.includes(x.id)} onChange={() => onToggle(x.id)} />
              <span className="facet-name">
                {x.label}
                {x.sub && <small>{x.sub}</small>}
              </span>
              <span className="facet-count">{money(x.count)}</span>
              <span className="facet-fill" style={{ width: `${(x.count / max) * 100}%` }} aria-hidden />
            </label>
          </li>
        ))}
      </ul>
      {items.length > shown.length && (
        <button className="btn-ghost" onClick={() => setAll(true)}>
          Ще {items.length - shown.length}
        </button>
      )}
    </>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div
      className="segmented"
      role="radiogroup"
      // radio pattern: one Tab stop, arrows move the choice
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const i = options.findIndex(([v]) => v === value);
        const next = options[(i + step + options.length) % options.length]![0];
        onChange(next);
        (e.currentTarget.querySelector(`[data-value="${next}"]`) as HTMLElement | null)?.focus();
      }}
    >
      {options.map(([v, label]) => (
        <button
          key={v}
          role="radio"
          data-value={v}
          aria-checked={value === v}
          tabIndex={value === v ? 0 : -1}
          className={value === v ? "is-on" : ""}
          onClick={() => onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function NumInput({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <label className="num">
      <span className="sr-only">Ціна {label}</span>
      <input
        name={`price-${label}`}
        autoComplete="off"
        inputMode="numeric"
        placeholder={label}
        value={value ?? ""}
        onChange={(e) => {
          const d = e.target.value.replace(/\D/g, "");
          onChange(d ? Number(d) : null);
        }}
      />
    </label>
  );
}

function TagInput({
  label,
  placeholder,
  values,
  onChange,
}: {
  label: string;
  placeholder: string;
  values: string[];
  onChange: (v: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const commit = () => {
    const add = parseList(draft).filter((t) => !values.includes(t));
    if (add.length) onChange([...values, ...add]);
    setDraft("");
  };
  return (
    <div className="tags">
      <label className="field">
        <span>{label}</span>
        <input
          name={label}
          autoComplete="off"
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commit();
            }
          }}
          onBlur={commit}
        />
      </label>
      {values.length > 0 && (
        <ul className="tag-list">
          {values.map((v) => (
            <li key={v}>
              {v}
              <button aria-label={`Прибрати «${v}»`} onClick={() => onChange(values.filter((x) => x !== v))}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
