// The Utility tab's arithmetic. Contract: docs/guides/task-utility.md.

export interface UtilityTerm {
  instance?: string;
  workspace?: string;
  metric: string;
  date: string;
  weight: number | null;
  inverse?: boolean;
}

export interface TaskUtility {
  terms: UtilityTerm[];
  divisor: number;
  pricedBy?: { instance?: string; workspace?: string; number: number } | null;
}

export interface UtilityEstimate {
  at: string;
  session: string | null;
  terms: string[];
  stop: number[];
  finish: number[];
  uncertainty?: string | null;
  shared_effects?: string | null;
}

export interface UtilitySnapshot {
  source?: number | null;
  utility: TaskUtility | null;
  terms: string[];
  estimate: UtilityEstimate | null;
  asked: { at: string; session: string; terms: string[] } | null;
  next_at: string | null;
  can_refresh: boolean;
}

/** `metric[date]`, prefixed `workspace:` for a market on telarchy.com; My Utility's terms (the fleet) have none. */
export function termMarket(t: UtilityTerm): string {
  const host = (t.instance ?? "").replace(/^https:\/\//, "").replace(/\/$/, "");
  const prefix = host === "telarchy.com" && t.workspace ? `${t.workspace}:` : "";
  return `${prefix}${t.metric}[${t.date}]`;
}

/** One term's points: weight × value, or weight × (1000 − value) for an inverse term. */
export function termPoints(t: UtilityTerm, value: number): number | null {
  if (t.weight == null) return null;
  return t.weight * (t.inverse ? 1000 - value : value);
}

/** The utility from one value per term, or null while a weight is unset or the values do not fit the terms. */
export function utilityTotal(u: TaskUtility, values: readonly number[]): number | null {
  if (values.length !== u.terms.length || !(u.divisor > 0)) return null;
  let sum = 0;
  for (const [i, t] of u.terms.entries()) {
    const p = termPoints(t, values[i]!);
    if (p == null) return null;
    sum += p;
  }
  return sum / u.divisor;
}

/** The estimate, when it answers the task's current terms. */
export function currentEstimate(s: UtilitySnapshot): UtilityEstimate | null {
  const e = s.estimate;
  if (!e || e.terms.length !== s.terms.length || e.terms.some((k, i) => k !== s.terms[i])) return null;
  return e;
}

/**
 * The finish line's steps: each term moves the utility by its own gain on its own date, in date order. Starts at the
 * stop total; null while the totals are not computable.
 */
export function finishSteps(u: TaskUtility, e: UtilityEstimate): { date: string; value: number }[] | null {
  const stop = utilityTotal(u, e.stop);
  if (stop == null) return null;
  const gains = u.terms.map((t, i) => ({
    date: t.date,
    gain: ((termPoints(t, e.finish[i]!) ?? 0) - (termPoints(t, e.stop[i]!) ?? 0)) / u.divisor,
  }));
  gains.sort((a, b) => a.date.localeCompare(b.date));
  let value = stop;
  return gains.map(({ date, gain }) => ({ date, value: (value += gain) }));
}
