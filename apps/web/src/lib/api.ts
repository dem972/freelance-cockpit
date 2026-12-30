import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`/api${url}`, init);
  const text = await res.text();
  const json: unknown = text === "" ? null : JSON.parse(text);
  if (!res.ok) {
    const failure = json as { issues?: { message: string }[]; message?: string } | null;
    const message =
      failure?.issues?.map((i) => i.message).join(", ") ??
      failure?.message ??
      (res.status === 409 ? "Existe déjà" : `Erreur ${String(res.status)}`);
    throw new ApiError(res.status, message);
  }
  return json as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body: unknown) => request<T>("POST", url, body),
  put: <T>(url: string, body: unknown) => request<T>("PUT", url, body),
  del: (url: string) => request<null>("DELETE", url),
};

/** Loads a GET endpoint; `reload` refetches (after a mutation). */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- T names the expected JSON shape
export function useApi<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  // Not the same as `data !== null`: some endpoints answer null (no forecast for the year).
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get<T>(url)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setLoaded(true);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [url, version]);

  const reload = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  // Refetch when the copilot (or anything else) reports a data change.
  useEffect(() => {
    window.addEventListener("fc:data-changed", reload);
    return () => {
      window.removeEventListener("fc:data-changed", reload);
    };
  }, [reload]);
  return { data, loaded, error, reload };
}
