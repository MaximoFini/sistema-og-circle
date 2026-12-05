// VGRP-76 — escritura de `profiles.origen_registro`. Separado de `origen.ts`
// porque usa el cliente service-role (el usuario no tiene grant de update
// sobre esa columna, a propósito) y `next/headers`: nada de eso puede llegar
// al middleware ni al bundle de cliente.

import "server-only";

import { cookies } from "next/headers";
import { createServiceRoleClient } from "../supabase/service-role";
import { normalizarOrigen, ORIGEN_COOKIE, type Origen } from "./origen";

/**
 * Escribe el origen del registro a partir de la cookie `og_origen` (sin
 * cookie: `directo`), SÓLO si la fila todavía no tiene uno — el `is null` va
 * en el mismo UPDATE, así que dos llamadas seguidas (doble carga del
 * callback) no pisan el primero.
 *
 * Bloque 17 (T15) — además devuelve si ESTA llamada fue la que escribió el
 * origen por primera vez (`esPrimerAlta`), a partir del `.select()` agregado
 * al UPDATE: si `data` trae filas, el UPDATE pegó (la fila todavía tenía
 * `origen_registro IS NULL`); si no, ya tenía un origen de antes (o la fila
 * no existe). Lo usan `registrarse()` y el callback de Google para disparar
 * `registro_completado`/`CompleteRegistration` una sola vez, nunca en un
 * segundo login. Ante CUALQUIER duda (incluido un error de Supabase)
 * `esPrimerAlta` es `false`: nunca se manda un evento de "primer alta" por
 * las dudas.
 *
 * Best-effort: si falla, la cuenta ya existe y el registro no se bloquea por
 * esto. Se loguea para que aparezca en Sentry.
 */
export async function guardarOrigenSiFalta(
  userId: string,
): Promise<{ esPrimerAlta: boolean; origen: Origen }> {
  const cookieStore = await cookies();
  const origen = normalizarOrigen(cookieStore.get(ORIGEN_COOKIE)?.value);

  const { data, error } = await createServiceRoleClient()
    .from("profiles")
    .update({ origen_registro: origen })
    .eq("id", userId)
    .is("origen_registro", null)
    .select("id");

  if (error) {
    console.error("No se pudo guardar el origen del registro", error);
    return { esPrimerAlta: false, origen };
  }

  return { esPrimerAlta: (data?.length ?? 0) > 0, origen };
}
