import { useCallback, useEffect, useState } from "react";

export async function request<T = null>(method: string, path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method, body: body && JSON.stringify(body), headers: body && { "Content-Type": "application/json" },
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  if (response.status === 401) location.reload();
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new Error(problem?.error ?? "Something went wrong. Please try again.");
  }
  return response.status === 204 ? (null as T) : response.json();
}

export function useData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      setData(await request<T>("GET", path));
      setError("");
    } catch (problem) {
      setError((problem as Error).message);
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, reload };
}

/** Runs a change, and keeps its error message and busy state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      await action();
      return true;
    } catch (problem) {
      setError((problem as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

const dayFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const momentFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });
/** The database stores "2026-12-29 10:58:00" in UTC. */
const fromDatabase = (value: string) => new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
export const showDay = (value: string) => dayFormat.format(value.length === 10 ? new Date(`${value}T12:00:00`) : fromDatabase(value));
export const showMoment = (value: string) => momentFormat.format(fromDatabase(value));

export const STATUSES: Record<string, string> = {
  submitted: "Applied", assessment: "Assessment", interview: "Interview", offer: "Offer", rejected: "Rejected", withdrawn: "Withdrawn",
};
export const statusLabel = (status: string) => STATUSES[status] ?? (status === "approved" ? "Approved, not sent yet" : "Being prepared");
