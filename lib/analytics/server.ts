import "server-only";

import * as Sentry from "@sentry/nextjs";
import { PostHog } from "posthog-node";
import type { EventosServidor } from "./catalogo";

/**
 * Tracking de servidor con PostHog (Bloque 17, T12).
 *
 * ============================================================================
 * REGLA DURA: ninguna de las tres funciones de este módulo lanza NUNCA.
 * ============================================================================
 *
 * Mismo criterio que `lib/email/send.ts` (VGRP-25) y el mismo motivo: estas
 * funciones se llaman desde `after()` en Server Actions, en el callback de
 * Google y en el webhook de Mercado Pago — funciones serverless de Vercel que
 * pueden congelarse apenas terminan de responder. Un `throw` acá, o depender
 * de un flush en background que nunca llega a correr, significaría perder el
 * evento en silencio (eso ya lo evita `captureImmediate`/`identifyImmediate`/
 * `aliasImmediate`, que esperan el intento de red antes de resolver) o, peor,
 * romper un flujo de negocio (registro, pago) por un problema de analytics.
 *
 * - Todo el cuerpo de cada función está en un `try/catch`.
 * - El error se loguea con `console.error` y se reporta a Sentry con
 *   `reportarFalloDeTracking()`, que a su vez nunca propaga (ver abajo).
 * - Sin `NEXT_PUBLIC_POSTHOG_KEY` son no-op: no crean cliente, no hacen red.
 *   Es el caso normal hasta que el cliente (VeGroup) entregue las claves de
 *   T1/T3, igual que `getResendClient()` en `lib/email/client.ts`.
 *
 * El cliente usa la key PÚBLICA (`NEXT_PUBLIC_POSTHOG_KEY`), la misma que
 * `Analytics.tsx`/`AuthAnalytics.tsx` en el navegador: no es secreta, solo
 * identifica el proyecto. Y apunta DIRECTO a PostHog (`us.i.posthog.com`), no
 * al proxy `/ingest` — ese proxy existe solo para que el navegador evite
 * adblockers (design.md § Architecture); servidor a servidor no hace falta.
 */

const POSTHOG_HOST = "https://us.i.posthog.com";

// Se cachea el cliente JUNTO CON la key con la que se construyó, mismo
// criterio que `lib/email/client.ts`: cachear solo el cliente haría que una
// rotación de `NEXT_PUBLIC_POSTHOG_KEY` en runtime (o un `vi.stubEnv` en un
// test) siguiera usando el cliente viejo con la key vieja.
let cached: { apiKey: string; client: PostHog } | null = null;

function getPostHogClient(): PostHog | null {
  const apiKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!apiKey) {
    // Caso normal hoy: todavía no hay proyecto de PostHog configurado (T1/T3).
    return null;
  }
  if (!cached || cached.apiKey !== apiKey) {
    cached = {
      apiKey,
      client: new PostHog(apiKey, {
        host: POSTHOG_HOST,
        // `flushAt: 1, flushInterval: 0` es cosmético acá: todas las llamadas
        // de este módulo usan las variantes `*Immediate`, que no pasan por la
        // cola. Se deja igual para que un uso futuro de `capture()` en cola
        // (si alguna vez hiciera falta) no se quede esperando un flush que
        // nunca llega en una lambda de vida corta.
        flushAt: 1,
        flushInterval: 0,
      }),
    };
  }
  return cached.client;
}

/**
 * Punto de instrumentación de fallos de tracking de servidor (único en el
 * módulo). Mismo criterio que `reportarFalloDeEmail()` en `lib/email/send.ts`:
 * un evento de analytics que no sale es un fallo silencioso por definición
 * (nadie lo nota hasta que falta un dato en el admin de métricas), así que va
 * a Sentry. Si Sentry no está inicializado, `captureException` es no-op
 * (fail-open). Si la propia llamada a Sentry lanza, también se traga: reportar
 * un fallo nunca puede romper el tracking.
 */
function reportarFalloDeTracking(operacion: string, error: unknown): void {
  const normalizado = error instanceof Error ? error : new Error(String(error));
  console.error(
    `[analytics] fallo de tracking de servidor (operacion=${operacion}): ${normalizado.message}`,
  );
  try {
    Sentry.captureException(normalizado, { tags: { operacion } });
  } catch {
    // Sentry falló: no hay a dónde reportarlo.
  }
}

/**
 * Manda un evento del catálogo de servidor (`EventosServidor`) a PostHog,
 * identificado con el `userId` de Supabase.
 *
 * `opciones.setPersona` es para el caso de T15 (`registro_completado`): hace
 * un `$set` sobre la PERSONA (no sólo propiedades del evento) en la misma
 * llamada, en vez de un segundo request con `identifyImmediate`. Sin
 * `opciones`, el comportamiento es idéntico al de antes (sólo las `props` del
 * evento, sin `$set`).
 *
 * No-op si falta `NEXT_PUBLIC_POSTHOG_KEY`. Nunca rechaza.
 */
export async function capturarServidor<E extends keyof EventosServidor>(
  userId: string,
  evento: E,
  props: EventosServidor[E],
  opciones?: { setPersona?: Record<string, unknown> },
): Promise<void> {
  try {
    const client = getPostHogClient();
    if (!client) {
      return;
    }
    const properties = opciones?.setPersona ? { ...props, $set: opciones.setPersona } : props;
    await client.captureImmediate({
      distinctId: userId,
      event: evento,
      properties,
    });
  } catch (error) {
    reportarFalloDeTracking(`capturarServidor:${String(evento)}`, error);
  }
}

/**
 * Une al visitante anónimo de la landing (`anonId`, el `distinct_id` que deja
 * posthog-js en la cookie `ph_<token>_posthog`) con el `userId` de Supabase
 * recién creado, vía `alias`.
 *
 * No-op si `anonId` es `null` (por ejemplo, entró directo a la plataforma con
 * un adblocker: no hay nada que unir, y ese registro queda en el embudo como
 * "directo"). No-op también sin `NEXT_PUBLIC_POSTHOG_KEY`. Nunca rechaza.
 */
export async function unirVisitante(userId: string, anonId: string | null): Promise<void> {
  if (anonId === null) {
    return;
  }
  try {
    const client = getPostHogClient();
    if (!client) {
      return;
    }
    await client.aliasImmediate({
      distinctId: userId,
      alias: anonId,
    });
  } catch (error) {
    reportarFalloDeTracking("unirVisitante", error);
  }
}

/**
 * Marca a la persona como tráfico interno (`es_interno: true`), para que el
 * filtro de calidad de `lib/metricas/filtros.ts` y el "Filter out internal and
 * test users" del proyecto de PostHog la excluyan de las métricas (US-8).
 *
 * Se usa con admins (`requireAdminPage()`) y con usuarios `es_prueba` (en
 * `registro_completado`). No-op sin `NEXT_PUBLIC_POSTHOG_KEY`. Nunca rechaza.
 */
export async function marcarInterno(userId: string): Promise<void> {
  try {
    const client = getPostHogClient();
    if (!client) {
      return;
    }
    await client.identifyImmediate({
      distinctId: userId,
      properties: { $set: { es_interno: true } },
    });
  } catch (error) {
    reportarFalloDeTracking("marcarInterno", error);
  }
}
