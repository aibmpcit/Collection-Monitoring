const configuredApiBase = import.meta.env.VITE_API_BASE_URL ?? import.meta.env.VITE_REACT_APP_API_BASE_URL;

function isLoopbackApiBase(value: string) {
  try {
    const parsed = new URL(value);
    return ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

const API_BASE = (
  import.meta.env.PROD && configuredApiBase && isLoopbackApiBase(configuredApiBase)
    ? "/api"
    : configuredApiBase || "/api"
).replace(/\/$/, "");

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export async function apiRequest<T>(path: string, method: HttpMethod = "GET", body?: unknown): Promise<T> {
  const token = localStorage.getItem("token");
  let response: Response;

  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (error) {
    if (error instanceof TypeError) {
      // A phone without signal still opens the installed app; say so in plain words.
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new Error("You're offline. Check your signal or Wi-Fi, then try again.");
      }
      throw new Error("Can't reach the server right now. Try again in a moment.");
    }

    throw error;
  }

  if (response.status === 401 && path !== "/auth/login") {
    localStorage.removeItem("token");
    localStorage.removeItem("user");

    if (typeof window !== "undefined" && window.location.pathname !== "/login") {
      window.location.replace("/login");
    }

    throw new Error("Your session has expired. Please sign in again.");
  }

  if (!response.ok) {
    const responseText = await response.text();
    let parsedMessage = "";
    try {
      const errorBody = JSON.parse(responseText) as { message?: string };
      parsedMessage = errorBody.message ?? "";
    } catch {
      // Use the plain response fallback below.
    }
    const compactText = responseText.replace(/\s+/g, " ").trim();
    const fallbackMessage = compactText && !compactText.startsWith("<")
      ? compactText.slice(0, 180)
      : `Request failed (${response.status})`;
    throw new Error(parsedMessage || fallbackMessage);
  }

  return response.json() as Promise<T>;
}

export async function apiDownload(path: string, fallbackName: string) {
  const token = localStorage.getItem("token");
  const response = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Unable to download attachment");
  const disposition = response.headers.get("content-disposition") ?? "";
  const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const name = encodedName ? decodeURIComponent(encodedName) : fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Fetches a protected file (e.g. a remark photo) and returns an object URL for <img>; revoke it when done. */
export async function apiBlobUrl(path: string): Promise<string> {
  const token = localStorage.getItem("token");
  const response = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Unable to load file");
  return URL.createObjectURL(await response.blob());
}
