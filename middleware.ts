// =============================================================================
// VGRP-17 / Bloque 2 — Middleware de sesión + gating de acceso FAIL-CLOSED.
//
// Por qué este archivo tiene SU PROPIO cliente de Supabase en vez de
// reusar `createSupabaseServerClient()` / `getVerifiedClaims()` de
// `lib/auth/server.ts`:
//
// Ese módulo lee/escribe cookies con `cookies()` de `next/headers`, una API
// que sólo funciona dentro del contexto de request de Server Components,
// Server Actions y Route Handlers. El Middleware de Next.js corre ANTES de
// ese contexto (Edge runtime, firma `(request: NextRequest) => NextResponse`)
// y no tiene acceso a `next/headers` — es el propio patrón oficial de
// `@supabase/ssr` para Next.js el que pide un cliente separado en
// `middleware.ts`, construido sobre `request.cookies` / `response.cookies`
// en vez de `next/headers`. Ver:
// https://supabase.com/docs/guides/auth/server-side/nextjs (sección
// Middleware).
//
// Lo que SÍ se respeta de `lib/auth/server.ts` es la regla dura: nunca se
// llama a `supabase.auth.getUser()` (roundtrip de red por request). Acá,
// igual que en `getVerifiedClaims()`, se usa `supabase.auth.getClaims()`,
// que verifica el JWT localmente contra las claves públicas del proyecto.
// No hay parsing de cookies ni de JWT a mano en ningún lado de este
// archivo — todo pasa por `@supabase/ssr`.
//
// -----------------------------------------------------------------------------
// LA INVERSIÓN (lo importante de este archivo)
// -----------------------------------------------------------------------------
// Antes, el matcher era una lista literal de rutas privadas
// (`matcher: ["/dashboard/:path*"]`). Eso es FAIL-OPEN: toda página nueva
// bajo `app/(app)/` nacía PÚBLICA hasta que alguien se acordara de sumarla al
// array. Los route groups (`(app)`, `(auth)`, `(legal)`) no dejan rastro en
// la URL, así que no hay un prefijo tipo `/app/*` que matchear — el olvido no
// tiene red de contención. Con las grillas de agentes de compra y los datos
// SWIFT entrando en bloques siguientes, un olvido ahí publica el producto.
//
// Ahora es al revés y es FAIL-CLOSED: el middleware corre sobre TODAS las
// rutas (menos assets estáticos) y **lo único que se enumera acá es lo
// PÚBLICO** (`PUBLIC_ROUTES`). Todo lo que no esté en esa lista exige sesión.
//
// Consecuencia práctica: agregar una ruta privada nueva NO requiere tocar
// este archivo. Sólo se toca para hacer PÚBLICA una ruta — que es
// exactamente la decisión que amerita pensarla dos veces.
// =============================================================================

import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import type { AppMetadataClaims } from "./lib/auth/claims";
import { getNivel, getRol, tieneAcceso } from "./lib/auth/claims";
import { CLAIMS_HEADER, encodeClaims } from "./lib/auth/claims-header";
import { normalizarOrigen, ORIGEN_COOKIE, ORIGEN_COOKIE_MAX_AGE } from "./lib/auth/origen";
import {
  OG_INTERNO_COOKIE,
  OG_INTERNO_COOKIE_DOMAIN,
  OG_INTERNO_COOKIE_MAX_AGE,
} from "./lib/auth/trafico-interno";
import type { Database } from "./lib/database.types";

/**
 * Rutas alcanzables SIN sesión, por IGUALDAD EXACTA.
 *
 * Acá van los endpoints puntuales: nada que cuelgue por debajo hereda el
 * permiso. Es lo que corresponde para un webhook — que un handler anidado
 * futuro naciera público sería exactamente el fail-open que este archivo
 * viene a eliminar, y encima en la superficie de API.
 */
const PUBLIC_EXACT = new Set([
  // La raíz no tiene contenido propio: `app/page.tsx` sólo hace
  // `redirect("/dashboard")` (la landing vive en otro deploy). Dejarla pasar
  // no ahorra saltos, pero hace que el `next` que se guarda sea `/dashboard`
  // —el destino real— en vez de `/`, que al volver del login rebotaría de
  // nuevo por ahí.
  //
  // Es además la razón por la que este Set existe: `/` como prefijo sería un
  // comodín que volvería público el sitio entero.
  "/",

  // Hook de envío de mails de Supabase. No trae cookie de sesión: se
  // autentica con su propia firma (standardwebhooks) dentro del handler.
  // Va como exacto y no como prefijo `/api/auth` porque bajo esa carpeta van
  // a vivir handlers de sesión (logout, etc.) que sí tienen que estar
  // gateados.
  "/api/auth/send-email",
]);

/**
 * Rutas alcanzables SIN sesión, ellas y TODO lo que cuelgue por debajo.
 * Match por segmento: `/recuperar` cubre `/recuperar/nueva`, nunca
 * `/recuperarcosas`.
 *
 * Cada entrada tiene un motivo; si no lo tiene, no va acá.
 */
const PUBLIC_PREFIXES = [
  // --- Auth: quien las visita, por definición, todavía no tiene sesión ---
  "/login", //     VGRP-18
  "/registro", //  VGRP-18
  "/recuperar", // VGRP-19 — cubre también `/recuperar/nueva`
  // El link que llega por email en el flujo de reset de contraseña. Quien lo
  // clickea NO tiene sesión (es justamente lo que viene a recuperar): si esta
  // ruta pidiera sesión, el reset no funcionaría nunca. Todavía no existe en
  // el árbol — la crea VGRP-19; se lista desde ya para que ese ticket no
  // tenga que volver a tocar este archivo.
  "/auth/callback",
  // VGRP-26 — link de confirmación de los emails de Supabase (token_hash). Igual
  // que el callback: quien lo clickea todavía no tiene sesión.
  "/auth/confirm",

  // CONVENCIÓN: todo webhook entrante nuevo (Mercado Pago, etc.) va bajo
  // `/api/webhooks/`. Si se respeta, este archivo no se toca nunca más. Se
  // abre este prefijo y NO `/api` entero: abrir todo `/api` haría que
  // cualquier handler futuro con datos del usuario naciera público.
  "/api/webhooks",

  // --- Legales (`app/(legal)/`): son públicas por definición; suelen
  // linkearse desde la landing y desde el pie del registro, antes de que
  // exista una cuenta. El contenido lo entrega Jota (ver CONTEXT.md).
  "/terminos",
  "/privacidad",
  "/reembolsos",
  "/legales",
];

function isPublicRoute(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

// -----------------------------------------------------------------------------
// VGRP-76 — pantallas de acceso (login y registro).
//
// Son el destino de los CTA de la landing (`/registro?origen=landing-hero`).
// Dos cosas pasan acá y no en la página:
//
// 1. Con sesión válida, redirigen a `/dashboard`: quien ya tiene cuenta y
//    vuelve a clickear "Quiero Aprender" no tiene por qué ver el registro.
//    `/recuperar` NO está en la lista: con sesión, el flujo de reset sigue
//    funcionando igual.
// 2. Sin sesión, `?origen=` se guarda en una cookie first-party para que el
//    origen sobreviva al ida y vuelta con Google. First-touch: si la cookie ya
//    existe, no se pisa.
// -----------------------------------------------------------------------------
const PANTALLAS_DE_ACCESO = ["/login", "/registro"];

function esPantallaDeAcceso(pathname: string): boolean {
  return PANTALLAS_DE_ACCESO.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function guardarOrigenEnCookie(request: NextRequest, response: NextResponse): void {
  const origen = request.nextUrl.searchParams.get("origen");
  if (origen === null || request.cookies.has(ORIGEN_COOKIE)) return;
  response.cookies.set(ORIGEN_COOKIE, normalizarOrigen(origen), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    maxAge: ORIGEN_COOKIE_MAX_AGE,
    path: "/",
  });
}

// -----------------------------------------------------------------------------
// VGRP-35 — capa de ROL para el área de admin.
//
// `/admin` es una carpeta LITERAL (no route group), así que es un prefijo real
// de URL que el middleware puede matchear — esa es toda la razón por la que no
// se usó un route group `(admin)`. Igual que el gating de sesión de este
// archivo es fail-closed (todo lo que no está en PUBLIC_* exige sesión), acá el
// prefijo alcanza: una ruta nueva bajo `/admin` o `/api/admin` que nadie
// agregó a ninguna lista IGUAL queda cubierta.
//
// Este check SUMA una capa; no afloja nada del fail-closed de sesión de más
// arriba. Corre sólo cuando YA hay sesión (después del bloque `if (!haySesion)`).
// Si el claim `rol` no es `'admin'`: 404 — nunca 403 (revelaría que la ruta
// existe), nunca un redirect a algo que confirme el área.
// -----------------------------------------------------------------------------
const ADMIN_PREFIXES = ["/admin", "/api/admin"];

function isAdminArea(pathname: string): boolean {
  return ADMIN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// -----------------------------------------------------------------------------
// VGRP-27 / VGRP-77 — páginas con una variante estática por nivel.
//
// `/dashboard` y `/calculadora` se reescriben a `/<ruta>/<nivel>`
// (`generateStaticParams` + `dynamicParams=false` en cada `[variante]`): sin
// plan se sirve la variante `ninguno` (la plataforma borrosa con la tarjeta de
// desbloqueo, VGRP-77) y con plan la `completo`.
//
// La variante `completo` lleva datos que sin plan no se mandan (los
// `embedUrl` de los videos), así que pedirla a mano sin plan redirige a la
// ruta base — el rewrite la vuelve a mandar a `ninguno`. Antes de VGRP-77 eso
// era un hueco: el rewrite era el único camino previsto, pero nada impedía
// escribir la URL interna.
//
// Las rutas `/api/` de la calculadora no pasan por acá: las gatea
// `requierePlan()` (lib/cotizador/server/guard.ts) con 401/403 JSON.
// -----------------------------------------------------------------------------
//
// VGRP-88: `/formacion` se suma con el mismo esquema (su variante `completo` lleva los
// `embedUrl` de los videos de Stage 1/2).
const RUTAS_POR_NIVEL = ["/dashboard", "/calculadora", "/formacion"] as const;

function rutaPorNivel(pathname: string): (typeof RUTAS_POR_NIVEL)[number] | undefined {
  return RUTAS_POR_NIVEL.find((r) => pathname === r || pathname.startsWith(`${r}/`));
}

/**
 * Copia a `destino` las cookies que `@supabase/ssr` haya escrito en la
 * respuesta pass-through.
 *
 * Hace falta en todo camino que NO devuelve esa respuesta. `getClaims()`
 * puede rotar el refresh token: si en ese request devolvemos un redirect (o
 * un 401) construido de cero, la cookie nueva se pierde, y el browser se
 * queda con un refresh token ya consumido — o sea, el usuario se desloguea
 * solo. Es la receta estándar de `@supabase/ssr`: las cookies acompañan a
 * cualquier respuesta que se retorne, no sólo al `NextResponse.next()`.
 */
function withRefreshedCookies(destino: NextResponse, origen: NextResponse): NextResponse {
  for (const cookie of origen.cookies.getAll()) {
    destino.cookies.set(cookie);
  }
  return destino;
}

function getEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name} (config de Supabase).`);
  }
  return value;
}

/**
 * Copia los headers de la request ENTRANTE y borra `CLAIMS_HEADER` de esa
 * copia — VGRP-54 punto 2. Se llama en cada punto donde se construye una
 * respuesta hacia adelante (`NextResponse.next`/`.rewrite`), para que el
 * único lugar donde ese header puede aparecer con un valor real sea el que
 * lo vuelve a poner explícitamente más abajo, con los claims que este mismo
 * middleware verificó — nunca uno que haya mandado el cliente.
 */
function requestHeadersSinClaims(source: NextRequest): Headers {
  const headers = new Headers(source.headers);
  headers.delete(CLAIMS_HEADER);
  return headers;
}

/**
 * Mismos headers de `requestHeadersSinClaims()`, pero con `CLAIMS_HEADER`
 * puesto si `claims` no es null. Cuando `haySesion` es `true`, `getClaims()`
 * siempre trae `claims` — el `null` es sólo el tipo defensivo de la
 * extracción de más arriba; si alguna vez pasara, simplemente no se
 * propaga el header y `getVerifiedClaims()` cae a verificar de nuevo.
 */
function requestHeadersConClaims(source: NextRequest, claims: AppMetadataClaims | null): Headers {
  const headers = requestHeadersSinClaims(source);
  if (claims) headers.set(CLAIMS_HEADER, encodeClaims(claims));
  return headers;
}

function mismoHost(origen: string, host: string): boolean {
  try {
    return new URL(origen).host === host;
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  // Respuesta "pass-through" por default. Si `setAll` de abajo se dispara
  // (Supabase necesita refrescar el access token con el refresh token), se
  // reemplaza por una nueva `NextResponse` que además lleva las cookies de
  // sesión actualizadas — así el refresh de sesión llega al browser en la
  // misma respuesta, sin request extra.
  let response = NextResponse.next({ request: { headers: requestHeadersSinClaims(request) } });

  const supabase = createServerClient<Database>(
    getEnv("NEXT_PUBLIC_SUPABASE_URL"),
    getEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request: { headers: requestHeadersSinClaims(request) } });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Se llama SIEMPRE, también en rutas públicas: es lo que refresca el access
  // token vencido y persiste la cookie nueva (vía `setAll`). Si sólo corriera
  // en rutas privadas, una sesión que pasa un rato en `/login` o en los
  // legales volvería con el token vencido.
  //
  // Costo: para un visitante anónimo (crawler, alguien mirando los legales)
  // no hay cookie de sesión, así que esto resuelve en memoria y sin red. El
  // roundtrip sólo aparece cuando hay un refresh token real que canjear, que
  // es exactamente el caso en el que queremos pagarlo.
  //
  // REGLA DURA (ver lib/auth/server.ts): `getClaims()`, nunca `getUser()`.
  const { data, error } = await supabase.auth.getClaims();
  // `!data` y no `data !== null`: sin sesión, `getClaims()` devuelve `data`
  // como `undefined`, no como `null`. Comparar contra `null` daría "hay
  // sesión" para todo visitante anónimo — o sea, exactamente lo contrario del
  // fail-closed de este archivo. Mismo criterio que `getVerifiedClaims()` en
  // lib/auth/server.ts.
  const haySesion = !error && !!data;

  const { pathname } = request.nextUrl;

  if (esPantallaDeAcceso(pathname)) {
    // Sólo GET: el submit del form de login/registro es un POST de Server
    // Action a esta misma URL, y un redirect ahí rompería la action.
    if (haySesion && request.method === "GET") {
      return withRefreshedCookies(
        NextResponse.redirect(new URL("/dashboard", request.url)),
        response,
      );
    }
    guardarOrigenEnCookie(request, response);
  }

  // Público: pasa con o sin sesión, ya con las cookies refrescadas.
  if (isPublicRoute(pathname)) {
    return response;
  }

  if (!haySesion) {
    // Un Route Handler privado no puede contestar con un redirect a HTML: el
    // cliente que lo llama espera JSON, y `fetch` sigue los redirects sin
    // avisar, así que un 307 a `/login` se le presenta como un 200 con una
    // página adentro. Se responde 401, que es lo que el caller sabe manejar.
    if (pathname.startsWith("/api/")) {
      return withRefreshedCookies(
        NextResponse.json({ error: "No autenticado." }, { status: 401 }),
        response,
      );
    }

    const loginUrl = new URL("/login", request.url);
    // Se preserva el destino original (path + querystring) para que el login
    // devuelva al usuario a donde iba y no siempre al dashboard. Lo consume
    // `safeRedirectPath()` de `lib/auth/redirect.ts`, que valida que sea un
    // path relativo nuestro antes de redirigir — sin esa validación, este
    // parámetro sería un open redirect.
    loginUrl.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return withRefreshedCookies(NextResponse.redirect(loginUrl), response);
  }

  // Acá ya sabemos que `haySesion === true`. `data.claims`: mismo shape que
  // consume `getVerifiedClaims()` en lib/auth/server.ts.
  const claims = (data as { claims?: AppMetadataClaims } | undefined)?.claims ?? null;

  // VGRP-35 — capa de rol.
  if (isAdminArea(pathname)) {
    // `getRol()` cae a `'user'` (default seguro) si el claim falta o no es
    // un valor válido del enum — nunca lanza.
    if (getRol(claims) !== "admin") {
      // 404 — nunca 403, nunca revelar que la ruta existe. El 404 "pelado" de
      // acá es aceptable para el caso (un no-admin sondeando `/admin`);
      // `app/admin/layout.tsx` da el 404 tematizado en el camino normal.
      if (pathname.startsWith("/api/")) {
        return withRefreshedCookies(
          NextResponse.json({ error: "No encontrado." }, { status: 404 }),
          response,
        );
      }
      return withRefreshedCookies(new NextResponse("Not Found", { status: 404 }), response);
    }

    // VGRP-97 (T19) — tráfico interno: un admin nunca debería contar en las
    // métricas de la landing/plataforma (design.md § Marcado de tráfico
    // interno, US-8). `requireAdminPage()` (lib/auth/admin.ts) lee esta
    // cookie para decidir si llama a `marcarInterno()` (PostHog) — una sola
    // vez, no en cada request. Se escribe ACÁ y no en `requireAdminPage()`
    // porque ese guard corre desde un Server Component puro (el layout de
    // `app/admin/`), donde Next no deja escribir cookies (ver el comentario
    // de `trafico-interno.ts`); el middleware sí puede escribir en la
    // respuesta. `request.cookies.has(...)`, no `response.cookies`: lo que
    // importa es si el navegador YA la trae, no si esta misma respuesta ya la
    // seteó (relevante por si el bloque de arriba reconstruyó `response`).
    if (!request.cookies.has(OG_INTERNO_COOKIE)) {
      response.cookies.set(OG_INTERNO_COOKIE, "1", {
        domain: OG_INTERNO_COOKIE_DOMAIN,
        maxAge: OG_INTERNO_COOKIE_MAX_AGE,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
        path: "/",
      });
    }

    // Defensa en profundidad contra CSRF (hoy ya cubierta por SameSite=Lax): una mutación
    // de /api/admin cuyo `Origin` no es este mismo host se rechaza. Sin `Origin`
    // (herramientas que no son un navegador) se deja pasar: la auth ya la exige.
    if (pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const origen = request.headers.get("origin");
      if (origen && !mismoHost(origen, request.nextUrl.host)) {
        return withRefreshedCookies(
          NextResponse.json({ error: "Origen no permitido." }, { status: 403 }),
          response,
        );
      }
    }
  }

  // VGRP-27 / VGRP-77 — variante estática por nivel. Cero query nueva: usa el
  // mismo `claims` que `getClaims()` ya resolvió arriba en este request. La
  // URL que ve el usuario sigue siendo la base (rewrite, no redirect); las
  // páginas en sí quedan estáticas (no leen claims).
  const base = rutaPorNivel(pathname);
  if (base) {
    if (pathname === `${base}/completo` && !tieneAcceso(claims)) {
      return withRefreshedCookies(NextResponse.redirect(new URL(base, request.url)), response);
    }
    if (pathname === base) {
      const url = request.nextUrl.clone();
      url.pathname = `${base}/${getNivel(claims)}`;
      return withRefreshedCookies(
        NextResponse.rewrite(url, {
          request: { headers: requestHeadersConClaims(request, claims) },
        }),
        response,
      );
    }
  }

  // VGRP-54 punto 2 — propaga los claims YA verificados arriba a la request
  // que sigue camino (Route Handlers, Server Components): evita que cada uno
  // llame a `getClaims()` de nuevo para el mismo JWT. `getVerifiedClaims()`
  // (lib/auth/server.ts) lee este header con fallback a la verificación
  // completa si no viene — nunca confía en él si `middleware.ts` no corrió.
  return withRefreshedCookies(
    NextResponse.next({ request: { headers: requestHeadersConClaims(request, claims) } }),
    response,
  );
}

// El matcher es un patrón NEGATIVO: corre sobre todo salvo lo que se excluye
// explícitamente. Eso es lo que hace posible el gating fail-closed de arriba
// (una ruta nueva ya nace cubierta).
//
// Lo único excluido son assets que no tienen nada que proteger y sobre los
// que no queremos pagar la verificación de JWT en cada request:
//
// - `_next` entero (`/static`, `/image`, y lo que Next agregue): son build
//   outputs, no rutas de la app.
// - `favicon.ico`, y los archivos de imagen/fuente servidos desde la raíz de
//   `public/` (hoy: `hero-poster.jpg`, `moon-2k.jpg`).
//
//   OJO con el `[^/]*` de esa alternativa: acota la exclusión a UN solo
//   segmento. Con `.*` (que cruza barras) quedaría afuera del middleware
//   cualquier ruta que termine en esas extensiones a cualquier profundidad —
//   `/dashboard/reportes/anual.webp`, `/api/agentes/123/factura.png`, o un
//   `[slug]` cuyo valor termine en `.svg` — o sea, un bypass de sesión
//   sondeable desde afuera. Si algún día hay assets en subcarpetas de
//   `public/`, se agregan por prefijo (`imagenes|fuentes|…`), nunca
//   aflojando esto a `.*`.
// - `robots.txt` y `sitemap.xml`: los pide un crawler, que por definición no
//   tiene sesión. Sin esta exclusión el crawler recibiría un redirect a
//   `/login` en vez del archivo.
// - `manifest.webmanifest` y `sw.js` (PWA): el navegador los pide sin cookie
//   de sesión (el manifest, sin credenciales por defecto). Con un redirect a
//   `/login` la app dejaría de ser instalable. Son estáticos y sin datos.
// - `ingest` (VGRP-95 / T14): el proxy de PostHog (`/ingest/*` → rewrite en
//   next.config.ts). No es una página de la app, es tráfico de analytics del
//   browser SIN cookie de sesión — pedirle JWT ahí no tiene sentido (nunca lo
//   va a tener) y sólo le suma latencia a cada evento.
//
// Los nombres literales van cerrados con `(?:/|$)` para que la exclusión sea
// por SEGMENTO y no por prefijo de texto: sin eso, `_next` también dejaría
// afuera `/_nextcosa`, y `robots.txt` dejaría afuera `/robots.txt.algo` —
// rutas inventables desde afuera que quedarían sin gating de sesión.
//
// Todo lo demás entra al middleware, y ahí manda `PUBLIC_ROUTES`.
export const config = {
  matcher: [
    "/((?!(?:_next|favicon\\.ico|robots\\.txt|sitemap\\.xml|manifest\\.webmanifest|sw\\.js|ingest)(?:/|$)|[^/]*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
  ],
};
