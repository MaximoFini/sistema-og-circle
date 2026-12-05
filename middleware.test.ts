// =============================================================================
// VGRP-17 / Bloque 5 (VGRP-44) — tests del middleware de sesión.
//
// Mockea `@supabase/ssr` para controlar `auth.getClaims()` sin pegarle a
// ningún proyecto real de Supabase — es lo único que el middleware le pide al
// cliente (nunca `getUser()`, ver el comentario de middleware.ts). Mismo
// patrón que app/api/auth/send-email/route.test.ts: `vi.resetModules()` +
// import dinámico por test, `vi.stubEnv`/`unstubAllEnvs` para las env vars de
// Supabase (el cliente está mockeado, así que los valores no necesitan ser
// reales, sólo truthy para que `getEnv()` no explote).
//
// No se testea acá `safeRedirectPath()` (eso ya está cubierto en
// lib/auth/redirect.test.ts) ni el refresh de cookies de `withRefreshedCookies`
// (requeriría simular lo que hace `@supabase/ssr` internamente al llamar
// `setAll`, que es justo lo que este archivo mockea afuera) — sólo el
// comportamiento de gating que le compete al middleware.
// =============================================================================

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config as middlewareConfig } from "./middleware";

const mockGetClaims = vi.fn();

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: mockGetClaims },
  }),
}));

// Shape real de `getClaims()` con sesión válida (ver middleware.ts): `data`
// truthy, `error` null. El contenido de `claims` no importa acá — el
// middleware no lo lee, sólo chequea `!error && !!data`.
const CON_SESION = { data: { claims: { sub: "user-123" } }, error: null };
// Sin sesión, `data` viene `undefined` (NO `null`) — es la razón por la que
// middleware.ts usa `!data` y no `data !== null`. Se replica ese shape acá
// para no falsear el test contra una implementación que sí distinga null de
// undefined.
const SIN_SESION = { data: undefined, error: { message: "no session" } };

// VGRP-35 — sesión válida con el claim de rol que el middleware lee para el
// área de admin (`data.claims.app_metadata.rol`). Con `rol='user'` el
// middleware corta `/admin` con 404; con `rol='admin'` pasa.
const CON_SESION_USER = {
  data: { claims: { sub: "user-123", app_metadata: { rol: "user" } } },
  error: null,
};
const CON_SESION_ADMIN = {
  data: { claims: { sub: "admin-1", app_metadata: { rol: "admin" } } },
  error: null,
};

// Sesión válida con un claim de nivel puntual (VGRP-57/77).
const conNivel = (nivel: string) => ({
  data: { claims: { sub: "u1", app_metadata: { nivel } } },
  error: null,
});

function req(path: string, headers?: Record<string, string>): NextRequest {
  return new NextRequest(new URL(path, "http://localhost:3000"), { headers });
}

// VGRP-54 punto 2 — el middleware expone en la RESPUESTA los headers que le
// va a reenviar a la request que sigue camino, con esta forma interna de
// Next (comprobado empíricamente, no documentado): `x-middleware-override-headers`
// lista los nombres tocados, y `x-middleware-request-<nombre>` lleva cada
// valor. Se lee así en vez de inspeccionar `request.headers` directamente
// porque el middleware nunca muta el objeto `NextRequest` original — arma un
// `Headers` nuevo y se lo pasa a `NextResponse.next()`/`.rewrite()`.
const CLAIMS_HEADER = "x-vgrp-verified-claims";
function claimsForwardedHeader(res: Response): string | null {
  return res.headers.get(`x-middleware-request-${CLAIMS_HEADER}`);
}

describe("middleware", () => {
  beforeEach(() => {
    vi.resetModules();
    mockGetClaims.mockReset();
    // El middleware crea el cliente de Supabase (y por lo tanto exige estas
    // env vars) en TODA request, pública o privada — así que se stubean acá
    // afuera para las dos ramas del describe.
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://hsmodrhbwkromoixrxrt.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "clave-de-prueba-no-real");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("ruta privada sin sesión", () => {
    it("redirige a /login (307)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(307);
      const location = res.headers.get("location");
      expect(location).not.toBeNull();
      expect(new URL(location as string).pathname).toBe("/login");
    });

    it("preserva el destino original (path + querystring) en ?next=", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard/reportes?tab=swift"));

      const location = res.headers.get("location");
      expect(location).not.toBeNull();
      // Se compara por valor DECODEADO (lo que devuelve `URLSearchParams.get`)
      // y no por string crudo, para no acoplarse al encoding exacto que
      // `URLSearchParams.set` haya usado en middleware.ts.
      const next = new URL(location as string).searchParams.get("next");
      expect(next).toBe("/dashboard/reportes?tab=swift");
    });

    it("nunca deja pasar contenido privado (fail-closed), en una ruta existente y en una inventada", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      // `/dashboard/algo/nuevo` no existe todavía en el árbol de la app: como
      // el matcher es negativo (todo entra salvo lo excluido explícitamente),
      // tiene que quedar protegida igual, sin que nadie la haya agregado a
      // ninguna lista.
      for (const path of ["/dashboard", "/dashboard/algo/nuevo"]) {
        const res = await middleware(req(path));
        // Nunca un pass-through con 200: siempre redirect. Es la propiedad
        // que evita el flash de contenido privado.
        expect(res.status).toBe(307);
        expect(res.headers.get("location")).not.toBeNull();
      }
    });
  });

  describe("ruta pública sin sesión", () => {
    it.each([
      ["/", "PUBLIC_EXACT"],
      ["/login", "PUBLIC_PREFIXES"],
      ["/recuperar/nueva", "sub-path de un prefijo (/recuperar)"],
    ])("%s pasa (%s) — sin redirect, sin 401", async (path) => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req(path));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });
  });

  describe("ruta privada con sesión", () => {
    it("no redirige", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });
  });

  describe("rutas /api/*", () => {
    it("una ruta de API privada sin sesión devuelve 401 JSON, no un redirect", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/inventado"));

      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
      const body = await res.json();
      expect(body).toEqual({ error: expect.any(String) });
    });

    it("/api/auth/send-email es pública: pasa sin sesión y sin 401", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/auth/send-email"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });

    // VGRP-49 — /api/agentes es el único camino por el que un contacto real
    // llega al browser (VGRP-30 US-4): no está en PUBLIC_EXACT ni en
    // PUBLIC_PREFIXES, así que queda cubierta por el mismo fail-closed
    // genérico que ya prueba "/api/inventado" arriba — este test la fija a
    // ella en particular, para que un PUBLIC_PREFIXES.push("/api/agentes")
    // accidental quede en rojo con un mensaje específico.
    it("/api/agentes sin sesión -> 401 JSON (no es una ruta pública)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/agentes"));

      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
    });
  });

  // VGRP-35 — capa de ROL sobre `/admin` y `/api/admin`. Suma al fail-closed
  // de sesión: con sesión pero `rol != 'admin'`, el área devuelve 404 (nunca
  // 403, nunca una pantalla parcial).
  describe("área de admin (VGRP-35)", () => {
    it("sin sesión: /admin redirige a /login?next=/admin (307)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/admin"));

      expect(res.status).toBe(307);
      const location = res.headers.get("location");
      expect(new URL(location as string).pathname).toBe("/login");
      expect(new URL(location as string).searchParams.get("next")).toBe("/admin");
    });

    it("sin sesión: /api/admin/x devuelve 401 JSON, no un redirect", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/admin/usuarios/1/nivel"));

      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
    });

    it("con sesión y rol='user': GET /admin devuelve 404 (no 307, no 200)", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_USER);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/admin"));

      expect(res.status).toBe(404);
      expect(res.headers.get("location")).toBeNull();
    });

    it("con sesión y rol='user': GET /api/admin/x devuelve 404 JSON", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_USER);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/admin/usuarios/1/nivel"));

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body).toEqual({ error: expect.any(String) });
    });

    it("con sesión y rol='user': una ruta /admin/inventada (no existe en el árbol) igual da 404 (fail-closed por prefijo)", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_USER);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/admin/inventada/sub"));

      expect(res.status).toBe(404);
    });

    it("con sesión y rol='admin': /admin y /api/admin/x pasan (200, sin redirect)", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_ADMIN);
      const { middleware } = await import("./middleware");

      for (const path of ["/admin", "/admin/auditoria", "/api/admin/usuarios/1/nivel"]) {
        const res = await middleware(req(path));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
      }
    });

    it("el claim de rol NO afecta rutas fuera del área admin: /dashboard con rol='user' pasa normal", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_USER);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(200);
    });
  });

  // VGRP-27 — rewrite de /dashboard a la variante estática según nivel. Ver
  // design.md: NextResponse.rewrite responde 200 (no es un redirect) y deja
  // el destino en el header `x-middleware-rewrite`.
  //
  // VGRP-54 punto 5 — cambio de comportamiento INTENCIONAL: antes, nivel
  // 'ninguno' se quedaba en `/dashboard` sin rewrite (la única variante sin
  // generateStaticParams, forzando esa página a leer getVerifiedClaims() y
  // renderizar dinámico). Ahora reescribe a `/dashboard/ninguno`, que
  // `app/(app)/dashboard/[variante]/page.tsx` ya sirve como variante estática
  // más — es exactamente lo que este punto del ticket pide ("extender el
  // rewrite del middleware"), no una regresión. El test viejo quedaba
  // afirmando el comportamiento anterior a propósito: se actualiza acá en vez
  // de dejarlo en rojo, porque el rojo es el resultado esperado de este
  // punto, no un bug.
  describe("shell de Inicio por nivel (VGRP-27 / VGRP-54 punto 5)", () => {
    it("sesión + nivel='ninguno' (o sin claim de nivel): rewrite a /dashboard/ninguno", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(200);
      const destino = res.headers.get("x-middleware-rewrite");
      expect(destino).not.toBeNull();
      expect(new URL(destino as string).pathname).toBe("/dashboard/ninguno");
    });

    it("sesión + nivel='completo': rewrite a /dashboard/completo", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "u2", app_metadata: { nivel: "completo" } } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(200);
      const destino = res.headers.get("x-middleware-rewrite");
      expect(destino).not.toBeNull();
      expect(new URL(destino as string).pathname).toBe("/dashboard/completo");
    });

    // VGRP-60 — transición de tokens: un JWT viejo con 'avanzado' (emitido
    // antes del deploy de VGRP-59) se mapea a 'completo' por getNivel().
    it("sesión + nivel='avanzado' (token viejo): rewrite a /dashboard/completo", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "u2", app_metadata: { nivel: "avanzado" } } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(res.status).toBe(200);
      const destino = res.headers.get("x-middleware-rewrite");
      expect(destino).not.toBeNull();
      expect(new URL(destino as string).pathname).toBe("/dashboard/completo");
    });

    it("el rewrite no aplica a otras rutas privadas (p. ej. /comprar)", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "u1", app_metadata: { nivel: "completo" } } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/comprar"));

      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    });
  });

  // VGRP-77 — `/calculadora` deja de redirigir a `/comprar` sin plan (antes:
  // `RUTAS_CON_PLAN`, VGRP-57): se reescribe a su variante estática por nivel,
  // igual que `/dashboard`. Las APIs las sigue cubriendo requierePlan().
  describe("calculadora por nivel (VGRP-57 → VGRP-77)", () => {
    it.each([
      ["nivel='ninguno'", conNivel("ninguno")],
      ["sin claim de nivel", CON_SESION],
    ])("sesión + %s: rewrite a /calculadora/ninguno (sin redirect)", async (_, sesion) => {
      mockGetClaims.mockResolvedValue(sesion);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/calculadora"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      const destino = res.headers.get("x-middleware-rewrite");
      expect(new URL(destino as string).pathname).toBe("/calculadora/ninguno");
    });

    // VGRP-60 — 'avanzado' es un token viejo (transición): tieneAcceso()
    // también debe darle paso, vía el mapeo de getNivel().
    it.each(["completo", "avanzado"])(
      "sesión + nivel='%s': rewrite a /calculadora/completo",
      async (nivel) => {
        mockGetClaims.mockResolvedValue(conNivel(nivel));
        const { middleware } = await import("./middleware");

        const res = await middleware(req("/calculadora"));

        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        const destino = res.headers.get("x-middleware-rewrite");
        expect(new URL(destino as string).pathname).toBe("/calculadora/completo");
      },
    );

    it("sin sesión: redirige a /login?next=/calculadora (la capa de sesión corre antes)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/calculadora"));

      expect(res.status).toBe(307);
      const location = new URL(res.headers.get("location") as string);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBe("/calculadora");
    });

    it("una ruta parecida no cubierta (/calculadoras) NO se reescribe por nivel", async () => {
      mockGetClaims.mockResolvedValue(conNivel("ninguno"));
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/calculadoras"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    });

    it("/api/cotizador/* no redirige por nivel (lo gatea requierePlan() con 403 JSON)", async () => {
      mockGetClaims.mockResolvedValue(conNivel("ninguno"));
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/api/cotizador/dolar"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });
  });

  // VGRP-88 — /formacion: misma mecánica por nivel que /dashboard y /calculadora.
  describe("formación por nivel (VGRP-88)", () => {
    it.each([
      ["nivel='ninguno'", conNivel("ninguno"), "/formacion/ninguno"],
      ["sin claim de nivel", CON_SESION, "/formacion/ninguno"],
      ["nivel='completo'", conNivel("completo"), "/formacion/completo"],
      ["nivel='avanzado' (token viejo)", conNivel("avanzado"), "/formacion/completo"],
    ])("sesión + %s: rewrite a la variante estática", async (_, sesion, esperada) => {
      mockGetClaims.mockResolvedValue(sesion);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/formacion"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      const destino = res.headers.get("x-middleware-rewrite");
      expect(new URL(destino as string).pathname).toBe(esperada);
    });

    // El "Continuar" de Inicio lleva a /formacion?video=<id>: el rewrite no puede comerse
    // la query, o el deep link se pierde.
    it("el rewrite conserva ?video= (deep link del Continuar de Inicio)", async () => {
      mockGetClaims.mockResolvedValue(conNivel("completo"));
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/formacion?video=abc-123"));

      const destino = new URL(res.headers.get("x-middleware-rewrite") as string);
      expect(destino.pathname).toBe("/formacion/completo");
      expect(destino.searchParams.get("video")).toBe("abc-123");
    });

    it("sin sesión: redirige a /login?next=/formacion (la capa de sesión corre antes)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/formacion"));

      expect(res.status).toBe(307);
      const location = new URL(res.headers.get("location") as string);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBe("/formacion");
    });

    it("una ruta parecida (/formaciones) NO se reescribe por nivel", async () => {
      mockGetClaims.mockResolvedValue(conNivel("completo"));
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/formaciones"));

      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    });
  });

  // VGRP-77 — la variante `completo` lleva los `embedUrl` de los videos: sin
  // plan, escribir la URL interna a mano no puede servirla.
  describe("variante completo pedida a mano (VGRP-77)", () => {
    it.each(["/dashboard", "/calculadora", "/formacion"])(
      "sin plan: %s/completo redirige a la ruta base",
      async (base) => {
        mockGetClaims.mockResolvedValue(conNivel("ninguno"));
        const { middleware } = await import("./middleware");

        const res = await middleware(req(`${base}/completo`));

        expect(res.status).toBe(307);
        expect(new URL(res.headers.get("location") as string).pathname).toBe(base);
      },
    );

    it.each(["/dashboard", "/calculadora", "/formacion"])(
      "con plan: %s/completo pasa sin redirect",
      async (base) => {
        mockGetClaims.mockResolvedValue(conNivel("completo"));
        const { middleware } = await import("./middleware");

        const res = await middleware(req(`${base}/completo`));

        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
      },
    );

    it("sin sesión: /dashboard/completo va al login, no a la variante", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard/completo"));

      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location") as string).pathname).toBe("/login");
    });
  });

  // VGRP-54 punto 2 — el middleware propaga los claims YA verificados por
  // header, para que getVerifiedClaims() (lib/auth/server.ts) no vuelva a
  // verificar el mismo JWT en cada handler de la misma request.
  describe("propagación de claims verificados (VGRP-54 punto 2)", () => {
    it("ruta privada con sesión: reenvía los claims verificados, decodificables desde el header", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_ADMIN);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/perfil"));

      const forwarded = claimsForwardedHeader(res);
      expect(forwarded).not.toBeNull();
      expect(JSON.parse(atob(forwarded as string))).toEqual(CON_SESION_ADMIN.data.claims);
    });

    it("ruta privada sin sesión: nunca reenvía el header (no hay claims que propagar)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      expect(claimsForwardedHeader(res)).toBeNull();
    });

    it("ruta pública: nunca reenvía el header, con o sin sesión", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/login"));

      expect(claimsForwardedHeader(res)).toBeNull();
    });

    it("infalsificable: un header de claims forjado por el cliente en la request entrante se descarta — el reenviado es siempre el que devolvió getClaims()", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION_USER);
      const { middleware } = await import("./middleware");

      const forjado = btoa(JSON.stringify({ sub: "atacante", app_metadata: { rol: "admin" } }));
      const res = await middleware(req("/perfil", { [CLAIMS_HEADER]: forjado }));

      const forwarded = claimsForwardedHeader(res);
      expect(forwarded).not.toBe(forjado);
      expect(JSON.parse(atob(forwarded as string))).toEqual(CON_SESION_USER.data.claims);
    });

    it("rewrite de /dashboard a la variante estática también reenvía los claims verificados", async () => {
      mockGetClaims.mockResolvedValue({
        data: { claims: { sub: "u1", app_metadata: { nivel: "completo" } } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/dashboard"));

      const forwarded = claimsForwardedHeader(res);
      expect(forwarded).not.toBeNull();
      expect(JSON.parse(atob(forwarded as string))).toEqual({
        sub: "u1",
        app_metadata: { nivel: "completo" },
      });
    });
  });

  // VGRP-76 — /login y /registro con sesión, cookie de origen y callback de Google.
  describe("pantallas de acceso (VGRP-76)", () => {
    function cookieOrigen(res: Response): string | null {
      const header = res.headers.get("set-cookie") ?? "";
      return header.match(/og_origen=([^;]*)/)?.[1] ?? null;
    }

    it.each(["/login", "/registro", "/registro?origen=landing-hero", "/login?next=/perfil"])(
      "con sesión: GET %s redirige a /dashboard (307)",
      async (path) => {
        mockGetClaims.mockResolvedValue(CON_SESION);
        const { middleware } = await import("./middleware");

        const res = await middleware(req(path));

        expect(res.status).toBe(307);
        const location = new URL(res.headers.get("location") as string);
        expect(location.pathname).toBe("/dashboard");
        expect(location.search).toBe("");
      },
    );

    it("con sesión: el POST de la Server Action a /login no se redirige", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(
        new NextRequest(new URL("/login", "http://localhost:3000"), { method: "POST" }),
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });

    it("con sesión: /recuperar y /recuperar/nueva no cambian (pasan, sin redirect)", async () => {
      mockGetClaims.mockResolvedValue(CON_SESION);
      const { middleware } = await import("./middleware");

      for (const path of ["/recuperar", "/recuperar/nueva"]) {
        const res = await middleware(req(path));
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
      }
    });

    it("sin sesión: /registro?origen=landing-hero guarda la cookie og_origen", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/registro?origen=landing-hero"));

      expect(res.status).toBe(200);
      expect(cookieOrigen(res)).toBe("landing-hero");
      const header = (res.headers.get("set-cookie") ?? "").toLowerCase();
      expect(header).toContain("httponly");
      expect(header).toContain("samesite=lax");
      expect(header).toContain("max-age=2592000");
    });

    it("sin sesión: un origen desconocido se guarda normalizado como 'otro'", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/login?origen=cualquiercosa"));

      expect(cookieOrigen(res)).toBe("otro");
    });

    it("first-touch: si la cookie ya existe, no se pisa", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(
        req("/registro?origen=landing-nav", { cookie: "og_origen=landing-hero" }),
      );

      expect(cookieOrigen(res)).toBeNull();
    });

    it("sin ?origen no se setea cookie (el 'directo' lo resuelve quien escribe el perfil)", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/registro"));

      expect(cookieOrigen(res)).toBeNull();
    });

    it("/auth/callback/google es público por el prefijo /auth/callback", async () => {
      mockGetClaims.mockResolvedValue(SIN_SESION);
      const { middleware } = await import("./middleware");

      const res = await middleware(req("/auth/callback/google?code=abc"));

      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    });
  });

  // VGRP-55 punto 8 — el middleware corre en el Edge, en cualquier PoP del
  // mundo (ver STACK.md): medir su latencia real necesita logs de producción
  // que esta sesión no tiene. Lo que SÍ se puede validar sin eso es la palanca
  // más grande sobre su costo agregado — que siga corriendo SÓLO donde tiene
  // algo que proteger, no en cada asset estático. Guarda contra una futura
  // ampliación accidental del matcher (p. ej. aflojar el `[^/]*\.(...)$` a
  // `.*\.(...)$`, exactamente el bypass que el comentario de middleware.ts ya
  // advierte a mano).
  describe("matcher — el middleware no corre sobre assets estáticos (VGRP-55 punto 8)", () => {
    const [patron] = middlewareConfig.matcher;
    const regex = new RegExp(`^${patron}$`);

    it.each([
      "/_next/static/chunk.js",
      "/_next/image",
      "/favicon.ico",
      "/robots.txt",
      "/sitemap.xml",
      "/logo-og-circle.png",
      "/hero-poster.jpg",
      "/manifest.webmanifest",
      "/sw.js",
      "/pwa-192.png",
      // VGRP-95 — proxy de PostHog: lo usan visitantes sin sesión.
      "/ingest",
      "/ingest/e",
      "/ingest/static/array.js",
    ])("%s queda EXCLUIDO del matcher (el middleware no corre ahí)", (path) => {
      expect(regex.test(path)).toBe(false);
    });

    it.each([
      "/dashboard",
      "/api/agentes",
      "/admin",
      "/_nextcosa",
      "/robots.txt.algo",
      "/sw.js.map",
      "/dashboard/sw.js",
      "/ingestx",
      "/ingest-algo",
    ])(
      "%s SÍ entra al matcher (el middleware corre — fail-closed, ver el comentario de middleware.ts)",
      (path) => {
        expect(regex.test(path)).toBe(true);
      },
    );
  });
});
