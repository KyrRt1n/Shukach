import type { SourceResult } from "../../../shared/types.ts";

export interface MonoStatus {
  connected: boolean;
  checked: boolean;
}

const MESSAGES: Record<string, string> = {
  not_connected: "увійдіть у mono (кнопка вгорі), щоб шукати й там",
  session_expired: "сесія mono завершилась, увійдіть знову",
};

/** Only real failures get a line here; login lives in the header */
export function MonoNotice({ sources }: { sources: SourceResult[] }) {
  const failed = sources.filter((s) => !s.ok && s.error);
  if (!failed.length) return null;
  const name = { olx: "OLX", monomarket: "monoмаркет" };
  return (
    <div className="notices" role="status">
      {failed.map((s) => (
        <p key={s.source} className="notice">
          {name[s.source]}: {MESSAGES[s.error!] ?? s.error}
        </p>
      ))}
    </div>
  );
}
