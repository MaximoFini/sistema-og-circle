import * as Sentry from "@sentry/nextjs";
import { track } from "@vercel/analytics/server";
import { z } from "zod";
import { enviarEventoMeta } from "@/lib/analytics/meta-capi";
import { capturarServidor } from "@/lib/analytics/server";
import { normalizarNivelLegacy } from "@/lib/auth/claims";
import { getPrecios } from "@/lib/config";
import { insertarPago, proyectarNivel } from "@/lib/data/pagos";
import type { Json } from "@/lib/database.types";
import { notificarPagoAprobado } from "@/lib/email/pago-aprobado";
import { getEnv } from "@/lib/env";
import { getPaymentClient } from "@/lib/mercadopago/client";
import { mapearEstadoMercadoPago } from "@/lib/mercadopago/mapEstado";
import { validarFirmaMercadoPago } from "@/lib/mercadopago/validarFirma";
import { getSiteUrl } from "@/lib/site-url";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/**
 * Webhook de notificaciones de pago de Mercado Pago (VGRP-23).
 *
 * ============================================================================
 * El componente más crítico de la fase
 * ============================================================================
 * Si esto falla, alguien pagó y no tiene acceso (o peor: se le da acceso sin
 * haber pagado). El diseño de este archivo prioriza, en este orden:
 *
 *   1. Nunca confiar en el body del webhook sin verificar la firma primero.
 *   2. Nunca confiar en el `status` del BODY del webhook — siempre se
 *      re-consulta el estado real contra la API de MP con el `data.id`.
 *   3. Idempotencia: un reintento de MP para la misma notificación no debe
 *      duplicar el efecto (lo garantiza `insertarPago`, ver lib/data/pagos.ts).
 *   4. Responder 200 en todo caso "procesado o descartado a conciencia"
 *      (duplicado, tipo irrelevante, estado no mapeable, referencia
 *      faltante) para que MP no reintente indefinidamente algo que nunca
 *      vamos a poder resolver — y 500 sólo cuando SÍ queremos que reintente
 *      (fallo de red, error de Postgres real, fallo de `proyectarNivel`).
 *
 * Es "lo contrario" del webhook del Send Email Hook de Supabase (ver el
 * comentario en `app/api/auth/send-email/route.tsx`): ahí el email ES el
 * propósito del request y un fallo de envío es un 500. Acá el pago se procesa
 * igual y el email de confirmación es un efecto secundario fire-and-forget
 * que nunca bloquea ni tira abajo la respuesta 200.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Payload mínimo que este webhook necesita del body. Sin `strict`: Mercado
 * Pago manda otros campos (`action`, `api_version`, `date_created`, `user_id`
 * a nivel raíz, etc.) que se ignoran a propósito para que un campo nuevo del
 * lado de ellos no rompa el endpoint.
 */
const payloadSchema = z.object({
  type: z.string(),
  data: z.object({
    id: z.union([z.string(), z.number()]),
  }),
});

/** Arma la respuesta de error estándar de este endpoint. */
function respuestaDeError(httpCode: number, message: string): Response {
  return Response.json({ error: message }, { status: httpCode });
}

/**
 * Log de problemas de CONFIGURACIÓN o PAYLOAD inválido — separado a
 * propósito de los errores de negocio/infraestructura de más abajo (mismo
 * criterio que `reportarProblemaDeHook()` en el webhook de referencia): "el
 * webhook está mal configurado" y "esta notificación puntual no se pudo
 * procesar" son alertas distintas y no deberían taparse entre sí cuando entre
 * Sentry (VGRP-41).
 */
function reportarProblemaDeHook(detalle: string): void {
  console.error(`[mercadopago-webhook] ${detalle}`);
  // Severidad baja (VGRP-41): caso ya manejado a conciencia (se responde
  // 200), no un fallo que amerite la misma urgencia que
  // `reportarFalloDeProcesamiento`. Fail-open: sin `SENTRY_DSN`,
  // `Sentry.init` nunca corrió (ver instrumentation.ts) y esta llamada no
  // hace nada.
  Sentry.captureMessage(`[mercadopago-webhook] ${detalle}`, "warning");
}

/**
 * Log de fallos de negocio/infraestructura reales — el que VGRP-41 va a
 * convertir en alerta con severidad alta. Separado de `reportarProblemaDeHook`
 * porque acá el 500 le pide a MP que reintente; ahí no.
 */
function reportarFalloDeProcesamiento(detalle: string, error: unknown): void {
  const detalleError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error(`[mercadopago-webhook] ${detalle}: ${detalleError}`);
  // VGRP-41 — el corazón de este ticket: severidad alta, es el caso que
  // corresponde al 500 (fallo real, MP va a reintentar). Fail-open: sin
  // `SENTRY_DSN`, `Sentry.init` nunca corrió (ver instrumentation.ts) y
  // `captureException` no hace nada — no lanza, no rompe el flujo del
  // webhook.
  //
  // Pendiente (fuera de este batch): cuando exista el panel de admin
  // (VGRP-35/36/37) tiene que poder leer también los pagos con `estado` que
  // no llegó a proyectarse (PRD §3.8, flujo de recuperación ante webhook
  // fallido) — ver docs/OBSERVABILIDAD.md. La alerta por email de este
  // capture la configura alguien con acceso al dashboard de Sentry (Alert
  // Rule), no algo que el código pueda hacer por sí solo.
  // Tag (VGRP-74): en un captureException el `message` de Sentry es el de la
  // excepción, no este texto, así que la Alert Rule filtra por este tag.
  Sentry.captureException(error, {
    extra: { detalle: `[mercadopago-webhook] ${detalle}` },
    tags: { "mercadopago-webhook": "fallo" },
  });
}

/**
 * Log de una notificación que se descarta A CONCIENCIA porque nunca vamos a
 * poder correlacionarla con un usuario/nivel (falta `external_reference` o
 * `metadata.nivel`). Es la señal más clara de que algo salió mal en el
 * checkout — VGRP-41 tiene que poder verla en los logs, separada de los casos
 * de arriba.
 */
function reportarPagoSinCorrelacion(detalle: string): void {
  console.error(`[mercadopago-webhook] pago sin correlación posible: ${detalle}`);
  // Severidad baja (VGRP-41), mismo criterio que reportarProblemaDeHook: se
  // ackea con 200, no es un fallo. Fail-open sin SENTRY_DSN.
  Sentry.captureMessage(
    `[mercadopago-webhook] pago sin correlación posible: ${detalle}`,
    "warning",
  );
}

/**
 * Log de un pago aprobado cuyo monto NO coincide con el precio vigente del
 * plan (auditoría de Mercado Pago, decisión del equipo).
 *
 * El pago YA quedó registrado en el ledger (`insertarPago` corrió antes de
 * esta validación) — lo único que se evita es `proyectarNivel`: nunca se le
 * da acceso a alguien por un monto que no coincide con lo que el plan
 * cuesta. Severidad alta (no "warning" como `reportarPagoSinCorrelacion`):
 * sólo puede pasar por una manipulación de la preferencia o un cambio
 * de precio en Edge Config a mitad de un checkout en curso, y en ambos casos
 * un admin tiene que mirarlo — por eso se ackea con 200 (no tiene sentido que
 * MP reintente lo mismo) pero se alerta como fallo real, no como aviso.
 */
function reportarMontoInesperado(detalle: string): void {
  console.error(`[mercadopago-webhook] monto inesperado: ${detalle}`);
  Sentry.captureMessage(`[mercadopago-webhook] monto inesperado: ${detalle}`, "error");
}

export async function POST(request: Request): Promise<Response> {
  let secret: string;
  try {
    secret = getEnv(
      "MERCADOPAGO_WEBHOOK_SECRET",
      "Necesario para validar la firma HMAC del webhook de Mercado Pago (VGRP-23). Ver .env.example.",
    );
  } catch (error) {
    reportarProblemaDeHook(`MERCADOPAGO_WEBHOOK_SECRET no está configurada: ${String(error)}`);
    return respuestaDeError(500, "El webhook de Mercado Pago no está configurado.");
  }

  const url = new URL(request.url);
  const dataIdQuery = url.searchParams.get("data.id");

  const firmaValida = validarFirmaMercadoPago({
    xSignature: request.headers.get("x-signature"),
    xRequestId: request.headers.get("x-request-id"),
    dataId: dataIdQuery,
    secret,
  });

  if (!firmaValida) {
    // Deliberadamente sin detalle en la respuesta: a un atacante no se le
    // explica por qué falló la validación.
    return respuestaDeError(401, "Firma inválida.");
  }

  // El body se lee como TEXTO CRUDO antes de cualquier `JSON.parse`: la firma
  // ya se validó arriba usando headers + query string, pero se mantiene el
  // mismo orden (texto crudo primero) que el webhook de referencia por
  // consistencia y para no tentar a nadie a mover el parseo antes a futuro.
  const cuerpoCrudo = await request.text();

  let parseado: z.infer<typeof payloadSchema>;
  try {
    parseado = payloadSchema.parse(JSON.parse(cuerpoCrudo));
  } catch (error) {
    reportarProblemaDeHook(`payload inválido: ${String(error)}`);
    return respuestaDeError(400, "Payload inválido.");
  }

  // MP manda otros tipos de eventos (`merchant_order`, etc.) que no nos
  // interesan. Hay que ackearlos igual (200) para que no sigan reintentando.
  if (parseado.type !== "payment") {
    return Response.json({}, { status: 200 });
  }

  // Preferimos el `data.id` del QUERY STRING (el que efectivamente se firmó)
  // por sobre el del body — deberían coincidir, pero éste es el que MP
  // garantiza que forma parte del manifest firmado.
  const paymentId = dataIdQuery ?? String(parseado.data.id);

  try {
    const paymentClient = getPaymentClient();
    const pago = await paymentClient.get({ id: paymentId });

    const estadoInterno = pago.status ? mapearEstadoMercadoPago(pago.status) : null;
    if (!estadoInterno) {
      // Estado no contemplado: mejor no escribir algo que no sabemos
      // interpretar que inventar uno. Se ackea igual (200) para no generar
      // reintentos infinitos de un estado que jamás vamos a mapear distinto.
      reportarProblemaDeHook(
        `status de MP sin mapeo conocido: paymentId=${paymentId} status=${pago.status}`,
      );
      return Response.json({}, { status: 200 });
    }

    const userId = pago.external_reference;
    const nivelCrudo = (pago.metadata as Record<string, unknown> | undefined)?.nivel;
    // VGRP-59/60 — una preferencia creada ANTES del deploy del plan único
    // todavía puede traer `metadata.nivel: "principiante"`/`"avanzado"`
    // (el webhook puede llegar con delay respecto al checkout). Se normaliza
    // ANTES de validar que sea comprable, para no perder un pago real: con
    // el enum nuevo, el único nivel comprable es "completo".
    const nivelComprado = normalizarNivelLegacy(nivelCrudo);

    if (!userId || typeof userId !== "string" || nivelComprado !== "completo") {
      reportarPagoSinCorrelacion(
        `paymentId=${paymentId} external_reference=${String(userId)} metadata.nivel=${String(nivelCrudo)}`,
      );
      return Response.json({}, { status: 200 });
    }

    // Auditoría de seguridad: el monto se guarda como ARS, así que un pago en otra moneda
    // no se registra (se ackea igual para que MP no reintente). Si MP no informa la
    // moneda no se bloquea nada: sólo se rechaza una moneda explícitamente distinta.
    if (pago.currency_id && pago.currency_id !== "ARS") {
      reportarPagoSinCorrelacion(
        `paymentId=${paymentId} moneda inesperada currency_id=${pago.currency_id}`,
      );
      return Response.json({}, { status: 200 });
    }

    const admin = createServiceRoleClient();
    const montoArs = pago.transaction_amount ?? 0;

    const resultado = await insertarPago(admin, {
      userId,
      proveedorRef: String(paymentId),
      nivelComprado,
      montoArs,
      estado: estadoInterno,
      // El objeto completo del pago consultado a la API de MP (`pago`), no el
      // body del webhook (`parseado`, que sólo trae `{type, data.id}`): el PRD
      // pide guardar acá "el evento completo... para auditoría y reproceso", y
      // lo único con valor de auditoría real es la respuesta de la API (monto,
      // estado, external_reference, metadata, payer), no la notificación
      // mínima que sólo nos dijo "andá a buscar este id".
      payloadRaw: pago as unknown as Json,
    });

    // `esPrimerRegistro` distingue "primera vez que vemos este
    // (proveedor_ref, estado)" de "reintento de MP para algo ya visto". Se
    // usa SÓLO para no repetir side effects que no deberían duplicarse
    // (evento de analytics, email) — nunca para decidir si `proyectarNivel`
    // corre, ver el comentario de abajo sobre por qué eso sería el bug que
    // esta auditoría encontró.
    const esPrimerRegistro = resultado.inserted;

    // -------------------------------------------------------------------
    // Por qué `proyectarNivel` se llama SIEMPRE que el estado es
    // approved/refunded, sin importar `esPrimerRegistro`
    // -------------------------------------------------------------------
    // Antes, un pago duplicado (`!resultado.inserted`) cortaba acá con un
    // 200 inmediato, sin volver a llamar a `proyectarNivel`. Eso es exacto
    // SI y SÓLO SI la primera vez `proyectarNivel` llegó a correr. Pero si
    // la primera vez `insertarPago` insertó la fila bien y DESPUÉS
    // `proyectarNivel` tiró (red, Postgres, lo que sea), el handler
    // respondía 500 — MP reintenta — y en el reintento `insertarPago`
    // encuentra la fila ya insertada (23505 → `inserted: false`) y el
    // código viejo cortaba ahí mismo: el pago queda en el ledger para
    // siempre pero el nivel nunca se proyecta. Alguien pagó y no tiene
    // acceso, el peor bug posible del sistema (PRD §3.8) — y encima el
    // propio mecanismo de reintento que debería recuperarlo es lo que lo
    // tapaba, porque a partir de ahí MP deja de reintentar.
    //
    // `proyectarNivel` es una proyección PURA del ledger completo (ver el
    // comentario de idempotencia en `lib/data/pagos.ts`): llamarla de nuevo
    // ante un duplicado no tiene ningún efecto distinto a la primera vez
    // que corrió bien, y es lo que permite que un reintento se recupere solo
    // de un fallo transitorio anterior.
    if (estadoInterno === "approved") {
      // Auditoría de Mercado Pago (decisión del equipo): el monto pagado
      // tiene que coincidir con el precio VIGENTE del plan. Un mismatch
      // (preferencia manipulada, o el precio cambió en Edge Config a mitad
      // de un checkout en curso) deja el pago en el ledger para
      // trazabilidad, pero NUNCA activa el nivel sin que un admin lo mire.
      //
      // VGRP-59/60 (plan único): hay un solo precio (`precios.plan`), así
      // que una preferencia vieja de 'principiante'/'avanzado' creada antes
      // del deploy, pagada al precio de entonces, cae acá como monto
      // inesperado y queda para reproceso manual del admin (VGRP-37) — es
      // preferible a dar acceso por un monto que no es el vigente.
      const precios = await getPrecios();
      const precioEsperado = precios.ok ? precios.precios.plan : undefined;
      const montoValido = precioEsperado !== undefined && montoArs === precioEsperado;

      if (!montoValido) {
        // Alerta de una sola vez, igual que track/notificarPagoAprobado del
        // camino feliz: un reintento de MP para el mismo pago ya mal
        // registrado no necesita volver a avisarle al admin lo mismo.
        if (esPrimerRegistro) {
          reportarMontoInesperado(
            `paymentId=${paymentId} userId=${userId} nivel=${nivelComprado} montoArs=${montoArs} precioEsperado=${String(precioEsperado)}`,
          );
        }
        return Response.json({}, { status: 200 });
      }

      await proyectarNivel(admin, userId);

      // Side effects que SÍ deben ser de una sola vez: sólo en la primera
      // vez que se ve este pago, nunca en un reintento (evitaría un segundo
      // email de confirmación o un segundo evento de conversión para la
      // misma compra).
      if (esPrimerRegistro) {
        // VGRP-41 — evento de conversión por nivel (PRD: cuántos inician
        // checkout vs. cuántos terminan pagando). Mismo criterio de "no
        // bloquear lo importante" que `notificarPagoAprobado` de acá abajo:
        // nunca puede tirar abajo el 200 del webhook.
        try {
          await track("pago_aprobado", { nivel: nivelComprado });
        } catch (error) {
          reportarFalloDeProcesamiento("track('pago_aprobado') falló", error);
        }

        // Bloque 17 (T17) — pago_confirmado en PostHog y Purchase por la
        // Conversions API de Meta. Mismo criterio que el resto del webhook:
        // nunca pueden cambiar la respuesta 200 de abajo, cada uno en su
        // propio try/catch con el mismo reportador que ya usa este archivo.
        try {
          await capturarServidor(userId, "pago_confirmado", {
            nivel: nivelComprado,
            monto: montoArs,
            moneda: "ARS",
          });
        } catch (error) {
          reportarFalloDeProcesamiento("capturarServidor('pago_confirmado') falló", error);
        }

        try {
          // El webhook no tiene cookies ni headers de navegador propios (lo
          // llama Mercado Pago, no el usuario): fbp/fbc/UA/IP salen del
          // `meta_contexto` que ya quedó guardado en el registro/checkout
          // (design.md § Data model, "¿Por qué hace falta?").
          const { data: perfilMeta } = await admin
            .from("profiles")
            .select("email, telefono, meta_contexto")
            .eq("id", userId)
            .maybeSingle();
          const metaContexto = (perfilMeta?.meta_contexto ?? null) as {
            fbp?: string | null;
            fbc?: string | null;
            user_agent?: string | null;
            ip?: string | null;
          } | null;

          await enviarEventoMeta({
            nombre: "Purchase",
            eventId: `pago_${paymentId}`,
            usuario: {
              email: perfilMeta?.email ?? undefined,
              telefono: perfilMeta?.telefono ?? undefined,
              externalId: userId,
              fbp: metaContexto?.fbp ?? undefined,
              fbc: metaContexto?.fbc ?? undefined,
              userAgent: metaContexto?.user_agent ?? "",
              ip: metaContexto?.ip ?? undefined,
            },
            datos: { value: montoArs, currency: "ARS" },
            // No hay request de navegador acá (es un webhook servidor-a-
            // servidor): se usa la URL pública del sitio + la página de
            // compra, mismo criterio que `event_source_url` en el registro
            // (ver lib/analytics/registro.ts) pero sin un `origin` de
            // request del que leerlo.
            urlOrigen: `${getSiteUrl()}/comprar`,
          });
        } catch (error) {
          reportarFalloDeProcesamiento("enviarEventoMeta('Purchase') falló", error);
        }

        // Fire-and-forget: nunca bloquea la respuesta del webhook ni puede
        // tirar abajo el 200 (ver el comentario de `notificarPagoAprobado`).
        // `Promise.resolve` envuelve también un retorno no-promesa; el `.catch`
        // sólo es defensa extra: la función no debería rechazar nunca.
        try {
          void Promise.resolve(
            notificarPagoAprobado({
              userId,
              nivel: nivelComprado,
              montoArs,
              referencia: String(paymentId),
            }),
          ).catch((error) => reportarFalloDeProcesamiento("notificarPagoAprobado falló", error));
        } catch (error) {
          reportarFalloDeProcesamiento("notificarPagoAprobado falló", error);
        }
      }
    }

    // PRD §8 (decisión ya tomada: revocación automática) — un reembolso
    // vuelve a proyectar el nivel del usuario. `nivel_vigente()` ya excluye
    // de su cálculo cualquier pago `approved` que tenga un `refunded`
    // posterior con el mismo `proveedor_ref` (ver la migración
    // `20260905023031_nivel_vigente_precedencia.sql`), así que sólo hace
    // falta volver a llamar a `proyectarNivel` para que ese recálculo se
    // refleje en `profiles.nivel` y en el claim del JWT — es la misma
    // función que usa el camino de aprobación arriba, sin lógica nueva.
    // Se llama sin importar `esPrimerRegistro`, por la misma razón de
    // recuperación ante reintento explicada arriba.
    //
    // Sin email ni evento de conversión acá: no hay "confirmación" que
    // mandar y "pago_aprobado" no aplica a este caso.
    if (estadoInterno === "refunded") {
      await proyectarNivel(admin, userId);
    }

    return Response.json({}, { status: 200 });
  } catch (error) {
    // Fallo de red a la API de MP, error de Postgres que no sea el 23505 (ya
    // manejado dentro de `insertarPago`), o fallo de `proyectarNivel`: se
    // responde 500 para que MP reintente el webhook más tarde.
    reportarFalloDeProcesamiento(`fallo procesando paymentId=${paymentId}`, error);
    return respuestaDeError(500, "Fallo procesando la notificación.");
  }
}
