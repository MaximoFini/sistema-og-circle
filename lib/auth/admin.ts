// =============================================================================
// VGRP-35 / Bloque 5 — Guards de rol para el área de admin.
//
// Segunda y tercera capa de la verificación de rol (la primera es
// `middleware.ts`). Las tres leen `app_metadata.rol` del JWT YA VERIFICADO
// localmente (`getVerifiedClaims()` -> `supabase.auth.getClaims()`, ES256 en
// memoria) — CERO queries, nunca `getUser()`, nunca un `select` a `profiles`.
// Ver la regla dura de `lib/auth/server.ts` y design.md §"Dónde vive la
// verificación de rol".
//
// Criterio no negociable (requirements.md US-1): un usuario con sesión pero
// `rol != 'admin'` recibe SIEMPRE `404` — nunca `403` (confirmaría que la
// ruta existe), nunca una pantalla parcial de admin.
// =============================================================================

import "server-only";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { marcarInterno } from "../analytics/server";
import { getRol } from "./claims";
import { getVerifiedClaims } from "./server";
import { OG_INTERNO_COOKIE } from "./trafico-interno";

export type AdminGuard = { ok: true; actorId: string } | { ok: false; response: Response };

/**
 * Guard para Route Handlers de `app/api/admin/*`. No hace query: lee el claim
 * ya verificado localmente. Devuelve el `actorId` (claim `sub`) o una
 * `Response` lista para retornar.
 *
 * - Sin sesión -> `{ ok: false }` con `401`.
 * - `rol != 'admin'` (o `sub` vacío) -> `{ ok: false }` con `404` — mismo
 *   criterio que el middleware, nunca `403`.
 *
 * El handler DEBE cortar con `if (!guard.ok) return guard.response;` antes de
 * instanciar `createServiceRoleClient()` o llamar a `lib/data/admin/*`.
 */
export async function requireAdmin(): Promise<AdminGuard> {
  const claims = await getVerifiedClaims();
  if (!claims) {
    return {
      ok: false,
      response: Response.json({ error: "No autenticado." }, { status: 401 }),
    };
  }

  const actorId = typeof claims.sub === "string" ? claims.sub : "";
  if (getRol(claims) !== "admin" || !actorId) {
    return {
      ok: false,
      response: Response.json({ error: "No encontrado." }, { status: 404 }),
    };
  }

  return { ok: true, actorId };
}

/**
 * Variante para Server Components / el layout de `app/admin/`: en vez de
 * devolver una `Response`, interrumpe el render con `redirect()` / `notFound()`
 * (las dos lanzan, así que ningún hijo del layout llega a renderizar —
 * "nunca pantalla parcial").
 *
 * - Sin sesión -> `redirect('/login?next=/admin')`.
 * - `rol != 'admin'` (o `sub` vacío) -> `notFound()` (404 tematizado por
 *   `app/admin/not-found.tsx`).
 */
export async function requireAdminPage(): Promise<{ actorId: string }> {
  const claims = await getVerifiedClaims();
  if (!claims) redirect("/login?next=/admin");

  const actorId = typeof claims.sub === "string" ? claims.sub : "";
  if (getRol(claims) !== "admin" || !actorId) notFound();

  await marcarInternoSiFalta(actorId);

  return { actorId };
}

/**
 * VGRP-97 (T19) — tráfico interno: un admin nunca debería contar en las
 * métricas de la landing/plataforma (design.md § Marcado de tráfico interno,
 * US-8).
 *
 * Esta función SÓLO LEE la cookie `og_interno` — nunca intenta escribirla.
 * `requireAdminPage()` corre desde un Server Component puro (el layout de
 * `app/admin/`), y ahí `cookieStore.set()` SIEMPRE tira (Next no deja
 * escribir cookies fuera de una Server Action / Route Handler / Middleware —
 * ver el comentario de `createSupabaseServerClient()` en `lib/auth/server.ts`
 * sobre `setAll`). Si este guard intentara escribirla acá (la lectura literal
 * de design.md), el `catch` que haría falta para no romper el render dejaría
 * la cookie SIN PERSISTIR NUNCA — y entonces `marcarInterno()` se llamaría en
 * cada carga del admin, exactamente lo que el criterio de aceptación
 * prohíbe. Por eso la escritura se movió a `middleware.ts` (que sí puede
 * escribir cookies en la respuesta y ya decodifica el rol para `/admin`): ver
 * el comentario ahí, junto al chequeo de `getRol(claims) !== "admin"`.
 *
 * Con la cookie ya puesta por el middleware, acá sólo falta: si todavía no
 * llegó (primera carga de este admin, antes de que el browser la haya
 * guardado) o si por algún motivo se perdió, llamar a `marcarInterno()`
 * dentro de `after()` — igual que el resto de las llamadas a PostHog de este
 * bloque, nunca bloquea el render y nunca puede romperlo (ver la regla dura
 * de `lib/analytics/server.ts`: esas funciones no lanzan).
 */
async function marcarInternoSiFalta(actorId: string): Promise<void> {
  const cookieStore = await cookies();
  if (cookieStore.has(OG_INTERNO_COOKIE)) return;

  after(() => marcarInterno(actorId));
}
