"use client";

import { useState, useTransition } from "react";
import { Target } from "lucide-react";
import { useT } from "@/i18n/client";
import { formatMoney, minorDigits } from "@/lib/money";
import { saveGoalAction } from "@/actions/restaurant";

/** Monthly goal with a progress bar; managers can set or change it in place. */
export function GoalCard({ goal, currency, canEdit, daysLeft }: { goal: { kind: "ORDERS" | "SALES"; target: number; current: number } | null; currency: string; canEdit: boolean; daysLeft: number }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<"ORDERS" | "SALES">(goal?.kind ?? "ORDERS");
  const [value, setValue] = useState(goal ? (goal.kind === "ORDERS" ? String(goal.target) : (goal.target / 10 ** minorDigits(currency)).toString()) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const show = (n: number, k: "ORDERS" | "SALES") => (k === "ORDERS" ? String(n) : formatMoney(n, currency));
  const save = () =>
    start(async () => {
      const r = await saveGoalAction(kind, value);
      if (r.ok) {
        setEditing(false);
        setError(null);
      } else setError(t(r.error ?? "Something went wrong"));
    });
  const pct = goal ? Math.min(100, Math.round((goal.current / goal.target) * 100)) : 0;
  return (
    <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5" data-testid="resto-goal">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-extrabold">
          <Target className="h-5 w-5 text-[var(--c-accent)]" />
          {t("This month's goal")}
        </h2>
        {canEdit && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="text-sm font-bold text-[var(--c-accent)]">
            {t(goal ? "Change" : "Set a goal")}
          </button>
        )}
      </div>
      {editing ? (
        <div className="mt-3 space-y-2">
          <div className="flex rounded-xl bg-[var(--c-soft)] p-1 text-sm font-semibold">
            {(["ORDERS", "SALES"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)} className={`flex-1 rounded-lg px-3 py-1.5 ${kind === k ? "bg-[var(--c-card)] shadow-sm" : "text-[var(--c-muted)]"}`}>
                {t(k === "ORDERS" ? "Orders" : "Sales")}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={kind === "ORDERS" ? "200" : currency === "LBP" ? "50,000,000" : "3000"}
              className="input h-10 min-w-0 flex-1"
              aria-label={t("Goal")}
              data-testid="goal-input"
            />
            <button type="button" disabled={pending} onClick={save} className="h-10 rounded-xl bg-[#d93d0b] px-4 text-sm font-bold text-white disabled:opacity-70" data-testid="goal-save">
              {t("Save")}
            </button>
            <button type="button" onClick={() => setEditing(false)} className="h-10 rounded-xl px-3 text-sm font-semibold text-[var(--c-muted)]">
              {t("Cancel")}
            </button>
          </div>
          <p className="text-xs text-[var(--c-muted)]">{t("Leave it empty and save to remove the goal.")}</p>
          {error && <p className="text-sm font-semibold text-[var(--c-down)]">{error}</p>}
        </div>
      ) : goal ? (
        <div className="mt-3">
          <div className="flex items-end justify-between gap-2">
            <span className="text-2xl font-black tabular-nums">{show(goal.current, goal.kind)}</span>
            <span className="pb-1 text-sm text-[var(--c-muted)]">
              {t("of {v}", { v: show(goal.target, goal.kind) })} {t(goal.kind === "ORDERS" ? "orders" : "in sales")}
            </span>
          </div>
          <div className="mt-2 h-3 overflow-hidden rounded-full bg-[var(--c-soft2)]">
            <div className="h-full rounded-full bg-[#e76624]" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 text-xs text-[var(--c-muted)]">
            {pct >= 100 ? t("Goal reached! 🎉") : t("{p}% done · {d} days left this month", { p: pct, d: daysLeft })}
          </p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-[var(--c-muted)]">{t("Set a target for this month (orders or sales) and watch your progress here.")}</p>
      )}
    </div>
  );
}
