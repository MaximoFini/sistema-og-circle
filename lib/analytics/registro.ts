import "server-only";

import { cookies, headers } from "next/headers";
import { ipDelCliente } from "@/lib/rate-limit";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { leerCookiesDeAnalytics } from "./cookies";
import { enviarEventoMeta } from "./meta-capi";
import { capturarServidor, marcarInterno, unirVisitante } from "./server";

/**
 * Helper compartido de T15/T16 (Bloque 17): junta la lectura de cookies/
 * headers de atribución y la escritura best-effort de `profiles.meta_contexto`
 * (design.md § Data model), usado tanto en el alta (`registrarse()` y el
 * callback de Google) como en el inicio del checkout. Se separó de
 * `app/(auth)/_actions.ts` y `app/auth/callback/google/route.ts` para no
 * duplicar esta lógica entre los dos callers del alta.
 *
 * ============================================================================
 * REGLA DURA (misma que `lib/analytics/server.ts` y `meta-capi.ts`): nada de
 * lo que hay acá puede alterar el flujo real. Cada paso best-effort va en su
 * propio `try/catch` con `console.error`, aunque las funciones que llama
 * (`capturarServidor`, `unirVisitante`, `marcarInterno`, `enviarEventoMeta`)
 * ya son fail-open por su cuenta — es la defensa extra que pide el ticket
 * para que un error que de algún modo se escape de ellas no toque el alta ni
 * el checkout.
 * ============================================================================
 */

export interface ContextoDeAnalytics {
  anonId: string | null;
  fbp: string | null;
  fbc: string | null;
  userAgent: string;
  ip: string;
}

/**
 * Lee el `distinct_id` anónimo de PostHog y `_fbp`/`_fbc` de las cookies del
 * request actual, más el `user-agent` y la IP (`ipDelCliente()`, de
 * `lib/rate-limit.ts`). Sólo corre dentro de un Server Action o Route Handler
 * (usa `cookies()`/`headers()` de `next/headers`).
 */
export async function leerContextoDeAnalytics(): Promise<ContextoDeAnalytics> {
  const cookieStore = await cookies();
  const { anonId, fbp, fbc } = leerCookiesDeAnalytics(
    process.env.NEXT_PUBLIC_POSTHOG_KEY,
    (nombre) => cookieStore.get(nombre)?.value,
  );
  const userAgent = (await headers()).get("user-agent") ?? "";
  const ip = await ipDelCliente();
  return { anonId, fbp, fbc, userAgent, ip };
}

/**
 * Guarda/refresca `profiles.meta_contexto` (vía service role: sólo esa capa
 * puede escribir esa columna, ver la migración). Best-effort: nunca lanza, un
 * fallo sólo se loguea.
 */
export async function guardarMetaContexto(
  userId: string,
  contexto: Pick<ContextoDeAnalytics, "fbp" | "fbc" | "userAgent" | "ip">,
): Promise<void> {
  try {
    const { error } = await createServiceRoleClient()
      .from("profiles")
      .update({
        meta_contexto: {
          fbp: contexto.fbp,
          fbc: contexto.fbc,
          user_agent: contexto.userAgent,
          ip: contexto.ip,
          actualizado: new Date().toISOString(),
        },
      })
      .eq("id", userId);
    if (error) {
      console.error("[analytics] no se pudo guardar meta_contexto:", error);
    }
  } catch (error) {
    console.error("[analytics] fallo al guardar meta_contexto:", error);
  }
}

export interface ConversionDeRegistro {
  userId: string;
  metodo: "email" | "google";
  origen: string;
  email: string;
  esPrueba: boolean;
  urlOrigen: string;
}

/**
 * Las cinco llamadas de T15, en orden, para el primer alta de una cuenta
 * (`esPrimerAlta` ya se decidió en el caller con `guardarOrigenSiFalta()`):
 * unir al visitante anónimo, `registro_completado` (con `$set
 * origen_registro`), guardar `meta_contexto`, `CompleteRegistration` por CAPI
 * y, si la cuenta es de prueba, marcarla interna. Nunca lanza: cada paso
 * atrapa su propio error y sigue con el siguiente.
 */
export async function registrarConversionDeRegistro(params: ConversionDeRegistro): Promise<void> {
  const { userId, metodo, origen, email, esPrueba, urlOrigen } = params;
  const { anonId, fbp, fbc, userAgent, ip } = await leerContextoDeAnalytics();

  try {
    await unirVisitante(userId, anonId);
  } catch (error) {
    console.error("[analytics] fallo al unir visitante en el registro:", error);
  }

  try {
    await capturarServidor(
      userId,
      "registro_completado",
      { metodo, origen },
      { setPersona: { origen_registro: origen } },
    );
  } catch (error) {
    console.error("[analytics] fallo al capturar registro_completado:", error);
  }

  await guardarMetaContexto(userId, { fbp, fbc, userAgent, ip });

  try {
    await enviarEventoMeta({
      nombre: "CompleteRegistration",
      eventId: `registro_${userId}`,
      usuario: {
        email,
        telefono: undefined,
        externalId: userId,
        fbp: fbp ?? undefined,
        fbc: fbc ?? undefined,
        userAgent,
        ip: ip === "desconocida" ? undefined : ip,
      },
      urlOrigen,
    });
  } catch (error) {
    console.error("[analytics] fallo al enviar CompleteRegistration:", error);
  }

  if (esPrueba) {
    try {
      await marcarInterno(userId);
    } catch (error) {
      console.error("[analytics] fallo al marcar interno en el registro:", error);
    }
  }
}
