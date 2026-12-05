"use server";

// VGRP-18 — Server Actions de login y registro.
//
// Zod es la frontera de confianza real (ver `_schemas.ts`): el form del
// cliente valida con el mismo esquema para dar feedback inmediato, pero acá
// se vuelve a correr `.safeParse()` sobre el `FormData` crudo — nunca se
// confía en que el cliente mandó algo válido.

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { flattenError } from "zod";
import { registrarConversionDeRegistro } from "@/lib/analytics/registro";
import { guardarOrigenSiFalta } from "@/lib/auth/origen-server";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/auth/server";
import { getFlags } from "@/lib/config";
import { dispararBienvenida } from "@/lib/email/bienvenida";
import type { ActionState } from "@/lib/forms/action-state";
import { terminosAceptadosFields } from "@/lib/legal/aceptacion";
import { excedeLimite, ipDelCliente } from "@/lib/rate-limit";
import { esProduccion, getSiteUrlProduccion } from "@/lib/site-url";
import { loginSchema, nuevaPasswordSchema, registroSchema, solicitarResetSchema } from "./_schemas";

// `ActionState`/`INITIAL_ACTION_STATE` viven en `lib/forms/action-state.ts`,
// no acá: este archivo es `"use server"` y Next exige que TODO export suyo
// sea una función async (`Error: A "use server" file can only export async
// functions, found object` — bug real encontrado probando /login). Sólo se
// reimporta el *tipo* (se borra en build, no cuenta como export de runtime).

/**
 * `createSupabaseServerClient()` sirve tal cual acá: estamos en una Server
 * Action, así que a diferencia de un Server Component puro, el `try/catch`
 * de su `setAll` NO se dispara — las cookies de sesión se escriben de
 * verdad (ver el comentario del propio archivo en `lib/auth/server.ts`).
 */

export async function iniciarSesion(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { fieldErrors: flattenError(parsed.error).fieldErrors };
  }

  if (excedeLimite(`login:${await ipDelCliente()}`, { max: 20, ventanaMs: 10 * 60 * 1000 })) {
    return { error: "Demasiados intentos. Probá de nuevo en unos minutos." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    // Mensaje SIEMPRE genérico, tanto si el email no existe como si la
    // contraseña está mal: acá sí importa la enumeración de emails (ver
    // docs/AUTH.md, sección "Enumeración de emails"). Nunca diferenciar.
    return { error: "Email o contraseña incorrectos." };
  }

  const next = safeRedirectPath(formData.get("next")?.toString());
  redirect(next);
}

export async function registrarse(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const flags = await getFlags();
  if (!flags.registro_habilitado) {
    return { error: "El registro todavía no está habilitado." };
  }

  const parsed = registroSchema.safeParse({
    nombre: formData.get("nombre"),
    email: formData.get("email"),
    telefono: formData.get("telefono"),
    password: formData.get("password"),
    // La conversión de FormData ("true" | null) a boolean vive en el
    // `z.preprocess` de `aceptaTerminos` en `_schemas.ts`, no acá — mismo
    // criterio que el resto de los campos, que tampoco se tocan antes de
    // llegar al schema.
    aceptaTerminos: formData.get("aceptaTerminos"),
  });

  if (!parsed.success) {
    return { fieldErrors: flattenError(parsed.error).fieldErrors };
  }

  if (excedeLimite(`registro:${await ipDelCliente()}`, { max: 10, ventanaMs: 60 * 60 * 1000 })) {
    return { error: "Demasiados intentos. Probá de nuevo más tarde." };
  }

  const { nombre, email, telefono, password } = parsed.data;

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // Metadata del propio evento de signup, no la fila de `profiles`: el
      // trigger `handle_new_user()` (supabase/migrations/…init_plataforma.sql)
      // sólo inserta `id` + `email`, así que `nombre`/`telefono` se persisten
      // aparte más abajo con un UPDATE autenticado.
      data: { nombre, telefono },
    },
  });

  // MITIGACIÓN DE ENUMERACIÓN DE EMAILS, NO SOLUCIÓN COMPLETA (ver
  // docs/AUTH.md, sección "Enumeración de emails"): con "Confirm email"
  // apagado en el dashboard de Supabase (decisión ya tomada), un email
  // duplicado y cualquier otro error de `signUp()` caen en el MISMO mensaje
  // genérico. Aun así, con emails únicos, la latencia/side-effects distintos
  // entre "creó cuenta" y "rechazó por duplicado" siguen siendo, en teoría,
  // observables — de ahí que sea mitigación y no cierre total del canal.
  if (error || !data.user) {
    return {
      error: "No pudimos crear la cuenta con ese email. Si ya tenés cuenta, iniciá sesión.",
    };
  }

  // Señal para el reporte del ticket: si `signUp()` NO devuelve `session`
  // (con "Confirm email" apagado, debería devolverla siempre), es que
  // "Confirm email" sigue prendido en el dashboard de Supabase. En ese caso
  // no hay sesión todavía para hacer el UPDATE de abajo ni para redirigir
  // al dashboard — el flujo real de confirmación es otro ticket.
  if (!data.session) {
    return {
      error: "No pudimos crear la cuenta con ese email. Si ya tenés cuenta, iniciá sesión.",
    };
  }

  // Best-effort: la cuenta ya existe aunque esto falle (RLS + grants por
  // columna en profiles permiten a `authenticated` actualizar nombre,
  // telefono y la aceptación de términos de su propia fila — ver
  // init_plataforma.sql sección 6 y 20260902232904_terminos_aceptados.sql).
  // No se bloquea el registro por esto; en el peor caso, el usuario queda
  // con estos campos vacíos y soporte los resuelve por otro lado.
  //
  // `terminosAceptadosFields()` se mergea acá y no antes: Zod ya validó
  // `aceptaTerminos === true` más arriba, así que llegar hasta acá implica
  // que el usuario tildó el checkbox para la versión vigente del texto legal.
  // `.select("es_prueba")`: lo necesita el paso de abajo (Bloque 17, T15) para
  // saber si hay que marcar la cuenta como tráfico interno. No es una query
  // nueva: se agrega al mismo UPDATE que ya corría (best-effort, sin chequear
  // error — en el peor caso `esPrueba` queda en `false`, que es el valor más
  // conservador).
  const { data: perfilActualizado } = await supabase
    .from("profiles")
    .update({ nombre, telefono, ...terminosAceptadosFields() })
    .eq("id", data.user.id)
    .select("es_prueba")
    .single();

  // VGRP-76 — también best-effort; va por service role (el usuario no puede
  // escribir su propio origen). Bloque 17 (T15): ahora devuelve si ESTA
  // llamada fue el primer alta, para no duplicar `registro_completado` en un
  // eventual doble submit.
  const { esPrimerAlta, origen } = await guardarOrigenSiFalta(data.user.id);
  const esPrueba = perfilActualizado?.es_prueba ?? false;
  // Se resuelve ACÁ (antes del redirect) y no dentro de `after()`: es la misma
  // función que ya usa este archivo para armar el link de reset de password,
  // y mantiene el acceso a `headers()` dentro del ciclo de vida normal del
  // request, sin depender de que siga disponible una vez encolado `after()`.
  const urlOrigen = await getOrigin();

  // VGRP-26 — bienvenida por email. Fire-and-forget: no bloquea el redirect y
  // `dispararBienvenida()` nunca lanza. Marca la columna sólo si el envío sale OK.
  // `after()` y no `void`: en Vercel la función puede congelarse tras el redirect.
  const userId = data.user.id;
  after(async () => {
    await dispararBienvenida({
      userId,
      email,
      nombre,
    });

    // Bloque 17 (T15) — unir visitante, registro_completado, meta_contexto,
    // CompleteRegistration y es_prueba interno. Sólo en el primer alta (ver
    // comentario de `guardarOrigenSiFalta`). Analytics best-effort: nunca
    // puede tocar el flujo real de registro, que ya respondió el redirect.
    if (!esPrimerAlta) return;
    try {
      await registrarConversionDeRegistro({
        userId,
        metodo: "email",
        origen,
        email,
        esPrueba,
        urlOrigen,
      });
    } catch (error) {
      console.error("[analytics] fallo al registrar la conversión del alta:", error);
    }
  });

  redirect("/dashboard");
}

/**
 * Arma el origen (`https://host`) del request actual a partir de los headers
 * estándar de proxy. No hay `NEXT_PUBLIC_SITE_URL` en este repo (ver
 * `.env.example`): en vez de inventar una env var nueva sólo para este
 * ticket, se lee del request — funciona igual en producción, previews de
 * Vercel y local, sin nada que mantener sincronizado a mano.
 *
 * `x-forwarded-host`/`x-forwarded-proto` son los headers que pone el proxy
 * de Vercel (y cualquier proxy estándar) delante de la app; `host` es el
 * fallback para correr sin proxy (`pnpm dev`). Si ninguno está, se lanza —
 * lo agarra el `catch` de `solicitarReset`, que lo trata como el mismo error
 * de configuración que cualquier otro fallo de red.
 */
async function getOrigin(): Promise<string> {
  // Seguridad: en producción el origen sale de `NEXT_PUBLIC_SITE_URL` y NO de los headers
  // del request (un `Host` manipulado podría apuntar el link de reset a otro dominio).
  // En previews/local se sigue leyendo del request, porque ahí la URL cambia por deploy.
  if (esProduccion()) return getSiteUrlProduccion();

  const headersList = await headers();
  const host = headersList.get("x-forwarded-host") ?? headersList.get("host");
  if (!host) {
    throw new Error("No se pudo determinar el host del request.");
  }
  const proto = headersList.get("x-forwarded-proto") ?? "https";
  return `${proto}://${host}`;
}

/**
 * VGRP-76 — "Continuar con Google". Corre en el servidor y no desde el
 * navegador para no mandarle `supabase-js` entero a `/login` y `/registro`
 * (+63 kB de First Load JS, ver docs/RENDIMIENTO.md): el flujo PKCE guarda el
 * `code_verifier` en una cookie, y el cliente de servidor la escribe igual de
 * bien desde una Server Action. El callback (`app/auth/callback/google/route.ts`)
 * la lee al canjear el `code`.
 *
 * `redirect()` va afuera del `try`: lanza a propósito (`NEXT_REDIRECT`).
 */
export async function continuarConGoogle(next: string): Promise<void> {
  let destino = "/login?error=google";
  try {
    const callback = new URL("/auth/callback/google", await getOrigin());
    callback.searchParams.set("next", safeRedirectPath(next));
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: callback.toString() },
    });
    if (!error && data.url) destino = data.url;
  } catch {
    // Mismo destino que un fallo de Supabase: el login muestra el error.
  }
  redirect(destino);
}

export async function solicitarReset(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = solicitarResetSchema.safeParse({
    email: formData.get("email"),
  });

  if (!parsed.success) {
    return { fieldErrors: flattenError(parsed.error).fieldErrors };
  }

  // Mensaje de éxito SIEMPRE igual, exista o no la cuenta (VGRP-19, ver
  // docs/AUTH.md sección "Enumeración de emails"): `resetPasswordForEmail()`
  // de Supabase ya no revela nada por su cuenta, así que a propósito NO se
  // lee su `error` de respuesta acá — inspeccionarlo y bifurcar el mensaje
  // según lo que diga sería justamente la fuga que este punto del ticket
  // pide evitar. Lo único que se distingue es un error real de red/config
  // (host indetectable, Supabase inalcanzable, etc.), que no tiene nada que
  // ver con si la cuenta existe.
  //
  // El pedido a Supabase corre en `after()`, no antes de responder: así las dos ramas
  // tardan lo mismo (ver "Canal de timing" en docs/AUTH.md). Sólo la configuración
  // (cliente y origen) se resuelve antes, porque es lo único que puede fallar sin
  // depender de si la cuenta existe.
  const config = await Promise.all([createSupabaseServerClient(), getOrigin()]).catch(() => null);
  if (!config) {
    return { error: "No pudimos procesar tu pedido. Probá de nuevo en un momento." };
  }
  const [supabase, origin] = config;

  // Superado el límite se responde IGUAL que en el caso normal (sin enumeración ni canal
  // de timing) y simplemente no se manda el mail.
  const limitado = excedeLimite(`reset:${await ipDelCliente()}`, {
    max: 10,
    ventanaMs: 60 * 60 * 1000,
  });

  after(async () => {
    if (limitado) return;
    try {
      await supabase.auth.resetPasswordForEmail(parsed.data.email, {
        redirectTo: `${origin}/auth/callback`,
      });
    } catch (error) {
      // Ya se respondió: acá no hay a quién devolverle el error, sólo dejar rastro.
      console.error(`[reset-password] fallo al pedir el reset: ${String(error)}`);
    }
  });

  return {
    mensaje: "Si el email está registrado, te mandamos un link para recuperar tu contraseña.",
  };
}

/**
 * Requiere sesión activa: la establece `app/auth/callback/route.ts` al
 * canjear el `code` del link de recuperación ANTES de redirigir acá. Si no
 * hay sesión (por ejemplo, alguien navega directo a `/recuperar/nueva` sin
 * pasar por el callback), `updateUser()` simplemente falla — la página ya se
 * encarga de no mostrar el form en ese caso (ver `nueva/page.tsx`), esto es
 * la segunda barrera, no la única.
 */
export async function definirNuevaPassword(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = nuevaPasswordSchema.safeParse({
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { fieldErrors: flattenError(parsed.error).fieldErrors };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });

  if (error) {
    return {
      error: "No pudimos actualizar tu contraseña. Pedí un link nuevo e intentá de nuevo.",
    };
  }

  // El canje del código en el callback ya dejó sesión activa; `updateUser()`
  // no la rompe. No hay que loguear de nuevo ni mandar a `/login`.
  redirect("/dashboard");
}
