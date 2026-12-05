import "server-only";

import { createHash } from "node:crypto";
import * as Sentry from "@sentry/nextjs";

/**
 * Conversions API de Meta (VGRP-17 / T13).
 *
 * ============================================================================
 * REGLA DURA: `enviarEventoMeta()` NUNCA lanza. Nunca. Bajo ninguna falla.
 * ============================================================================
 *
 * Mismo criterio que `lib/email/send.ts` (`enviarEmail`): esto se llama desde
 * flujos de registro y de pago (webhook de MercadoPago) donde el evento de
 * tracking no puede voltear la respuesta real. Por eso:
 *
 * - No hay variante que lance. Todo el cuerpo (armado del body, hasheo, `fetch`)
 *   vive dentro de un `try/catch`.
 * - Si falta `NEXT_PUBLIC_META_PIXEL_ID` o `META_CAPI_TOKEN`, es no-op: ni se
 *   arma el body ni se llama a `fetch` (fail-open, mismo criterio que Sentry sin
 *   DSN).
 * - Dos modos de falla de red/API se aplanan al mismo resultado silencioso:
 *   (1) el `fetch` rechaza (red caída, DNS, timeout), y (2) la respuesta llega
 *   pero con status no-2xx. Los dos se loguean con `console.error` y se
 *   reportan a Sentry, sin propagar.
 *
 * CRÍTICO — PII: el email y el teléfono del usuario jamás viajan en claro, ni
 * en el body que se manda a Meta, ni en ningún log, ni en ningún mensaje de
 * error. Sólo sus hashes SHA-256 (`em`/`ph`), como exige Advanced Matching.
 */

type NombreEvento = "CompleteRegistration" | "Purchase";

export interface EventoMeta {
  nombre: NombreEvento;
  eventId: string;
  usuario: {
    email?: string;
    telefono?: string;
    externalId: string;
    fbp?: string;
    fbc?: string;
    userAgent: string;
    ip?: string;
  };
  datos?: { value: number; currency: "ARS" };
  urlOrigen: string;
}

function sha256(valor: string): string {
  return createHash("sha256").update(valor).digest("hex");
}

/** Normaliza el email ANTES de hashear: trim + minúsculas. */
function normalizarEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Normaliza el teléfono ANTES de hashear: sólo dígitos, con prefijo de
 * Argentina (54) si todavía no lo tiene.
 */
function normalizarTelefono(telefono: string): string {
  const soloDigitos = telefono.replace(/\D/g, "");
  return soloDigitos.startsWith("54") ? soloDigitos : `54${soloDigitos}`;
}

/**
 * Punto de instrumentación de fallos de envío a Meta CAPI (único en el módulo).
 *
 * Mismo criterio que `reportarFalloDeEmail`: log de respaldo por si Sentry no
 * está inicializado, y el propio `captureException` envuelto en su `try/catch`
 * porque reportar un fallo nunca puede romper `enviarEventoMeta()`.
 *
 * El mensaje de error nunca incluye el `error` crudo recibido de más arriba
 * sin pasar antes por `String()`/`Error`, pero tampoco hace falta: lo único que
 * puede fallar acá es la llamada de red o el status HTTP, nunca el contenido
 * del `user_data` (que ya llegó hasheado).
 */
function reportarFalloDeMeta(nombre: NombreEvento, error: unknown): void {
  const normalizado = error instanceof Error ? error : new Error(String(error));
  console.error(`[meta-capi] fallo al enviar evento (nombre=${nombre}): ${normalizado.message}`);
  try {
    Sentry.captureException(normalizado, { tags: { origen: "meta-capi", nombre } });
  } catch {
    // Sentry falló: no hay a dónde reportarlo, enviarEventoMeta igual tiene que resolver.
  }
}

export async function enviarEventoMeta(e: EventoMeta): Promise<void> {
  const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  const token = process.env.META_CAPI_TOKEN;

  // Fail-open: sin credenciales configuradas, no-op total (no se arma el body
  // ni se intenta la llamada de red).
  if (!pixelId || !token) {
    return;
  }

  try {
    const userData: Record<string, unknown> = {
      external_id: sha256(e.usuario.externalId),
      client_user_agent: e.usuario.userAgent,
    };
    if (e.usuario.email) {
      userData.em = sha256(normalizarEmail(e.usuario.email));
    }
    if (e.usuario.telefono) {
      userData.ph = sha256(normalizarTelefono(e.usuario.telefono));
    }
    if (e.usuario.ip) {
      userData.client_ip_address = e.usuario.ip;
    }
    if (e.usuario.fbp) {
      userData.fbp = e.usuario.fbp;
    }
    if (e.usuario.fbc) {
      userData.fbc = e.usuario.fbc;
    }

    const evento: Record<string, unknown> = {
      event_name: e.nombre,
      event_time: Math.floor(Date.now() / 1000),
      event_id: e.eventId,
      action_source: "website",
      event_source_url: e.urlOrigen,
      user_data: userData,
    };
    if (e.datos) {
      evento.custom_data = e.datos;
    }

    const body: Record<string, unknown> = { data: [evento] };
    const testEventCode = process.env.META_TEST_EVENT_CODE;
    if (testEventCode) {
      body.test_event_code = testEventCode;
    }

    const respuesta = await fetch(
      `https://graph.facebook.com/v21.0/${pixelId}/events?access_token=${token}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );

    // Modo de falla 1: la API respondió, pero con un status no-2xx.
    if (!respuesta.ok) {
      reportarFalloDeMeta(e.nombre, new Error(`Meta CAPI respondió ${respuesta.status}`));
    }
  } catch (error) {
    // Modo de falla 2: el `fetch` de arriba rechazó (red, DNS, timeout).
    reportarFalloDeMeta(e.nombre, error);
  }
}
