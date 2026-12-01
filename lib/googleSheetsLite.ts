/**
 * Cliente mínimo de Google Sheets (REST + cuenta de servicio) que reemplaza a `googleapis`,
 * que es demasiado pesado para Cloudflare Workers. Solo implementa lo que usa lib/sheets.ts.
 */
type Json = Record<string, unknown>;

export interface SheetsLite {
  spreadsheets: {
    get(p: { spreadsheetId: string }): Promise<{ data: { sheets?: { properties?: { title?: string } }[] } }>;
    batchUpdate(p: { spreadsheetId: string; requestBody: Json }): Promise<unknown>;
    values: {
      get(p: { spreadsheetId: string; range: string }): Promise<{ data: { values?: string[][] } }>;
      update(p: { spreadsheetId: string; range: string; valueInputOption: string; requestBody: Json }): Promise<unknown>;
      append(p: { spreadsheetId: string; range: string; valueInputOption: string; insertDataOption?: string; requestBody: Json }): Promise<unknown>;
    };
  };
}

const b64url = (b: ArrayBuffer | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export function crearSheetsLite(email: string, privateKeyPem: string): SheetsLite {
  let token: { v: string; exp: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.exp > Date.now() + 60_000) return token.v;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = b64url(JSON.stringify({
      iss: email, scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    }));
    const der = Uint8Array.from(atob(privateKeyPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${body}.${b64url(sig)}` }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!j.access_token) throw new Error(`Google no dio token: ${j.error_description ?? res.status}`);
    token = { v: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return token.v;
  }

  async function call(method: string, path: string, query?: Record<string, string>, body?: Json) {
    const qs = query ? "?" + new URLSearchParams(query).toString() : "";
    const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${path}${qs}`, {
      method,
      headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Google Sheets ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return { data: (await res.json()) as never };
  }

  const enc = encodeURIComponent;
  return {
    spreadsheets: {
      get: ({ spreadsheetId }) => call("GET", `${spreadsheetId}`, { fields: "sheets.properties.title" }),
      batchUpdate: ({ spreadsheetId, requestBody }) => call("POST", `${spreadsheetId}:batchUpdate`, undefined, requestBody),
      values: {
        get: ({ spreadsheetId, range }) => call("GET", `${spreadsheetId}/values/${enc(range)}`),
        update: ({ spreadsheetId, range, valueInputOption, requestBody }) =>
          call("PUT", `${spreadsheetId}/values/${enc(range)}`, { valueInputOption }, requestBody),
        append: ({ spreadsheetId, range, valueInputOption, insertDataOption, requestBody }) =>
          call("POST", `${spreadsheetId}/values/${enc(range)}:append`, { valueInputOption, ...(insertDataOption ? { insertDataOption } : {}) }, requestBody),
      },
    },
  };
}
