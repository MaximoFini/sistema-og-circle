// =============================================================================
// VGRP-97 / Bloque 17 (T19) — cookie que marca a un admin como tráfico
// interno para el tracking (design.md § Marcado de tráfico interno).
//
// Módulo puro (sin I/O, sin `next/*`): mismo criterio que `lib/auth/origen.ts`.
// Lo importan DOS lugares que no pueden compartir el mismo cliente de
// cookies:
//   - `middleware.ts` (Edge, `request.cookies` / `response.cookies`): es
//     quien ESCRIBE la cookie, porque es el único punto de este flujo que
//     corre dentro de un contexto donde Next permite escribir cookies en la
//     respuesta.
//   - `lib/auth/admin.ts` (`requireAdminPage()`, Server Component puro, vía
//     `next/headers`): sólo la LEE. Ver el comentario de
//     `createSupabaseServerClient()` en `lib/auth/server.ts` sobre por qué un
//     Server Component puro no puede escribir cookies (`cookieStore.set()`
//     ahí tira siempre) — por eso la escritura se hizo en el middleware y no
//     acá.
// =============================================================================

/** Cookie first-party que evita llamar a `marcarInterno()` (PostHog) en cada
 *  carga del admin. Mismo dominio que el resto de cookies cross-subdominio
 *  del tracking (design.md): `.ogcircle.com.ar`, para que la landing también
 *  la lea y mande `$set es_interno=true`. */
export const OG_INTERNO_COOKIE = "og_interno";

export const OG_INTERNO_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 año

export const OG_INTERNO_COOKIE_DOMAIN = ".ogcircle.com.ar";
