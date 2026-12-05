/**
 * Lectura de las cookies de atribución para el tracking de servidor
 * (Bloque 17, T12): el `distinct_id` anónimo que deja posthog-js
 * (`ph_<apiKey>_posthog`) y `_fbp`/`_fbc` de Meta.
 *
 * A propósito SIN `"server-only"`, a diferencia de `server.ts`: tiene que ser
 * testeable con un objeto plano (un `Map` o un closure sobre `Record<string,
 * string>`), sin mockear `next/headers`. El caller en Server Actions o Route
 * Handlers es quien importa `cookies()` de `next/headers` y le pasa a
 * `leerCookiesDeAnalytics()` un getter armado con
 * `(nombre) => cookieStore.get(nombre)?.value` — así este módulo no sabe nada
 * de Next.
 *
 * Nunca lanza: una cookie ausente, vacía o con JSON corrupto da `anonId:
 * null`, no una excepción. No hay nada aquí que dependa de la red ni de
 * variables de entorno, así que no hace falta un criterio fail-open explícito
 * más allá de "nunca tirar".
 */

export interface CookiesDeAnalytics {
  anonId: string | null;
  fbp: string | null;
  fbc: string | null;
}

/** Forma mínima que posthog-js guarda en la cookie `ph_<apiKey>_posthog`. */
interface PosthogCookie {
  distinct_id?: unknown;
}

function nombreCookiePosthog(apiKey: string | undefined): string | null {
  if (!apiKey) {
    // Sin key pública no hay forma de saber el nombre de la cookie que
    // posthog-js usó en el navegador (depende de la key del proyecto).
    return null;
  }
  return `ph_${apiKey}_posthog`;
}

function parsearAnonId(valorCrudo: string | undefined): string | null {
  if (!valorCrudo) {
    return null;
  }
  try {
    // posthog-js guarda la cookie como JSON URL-encoded.
    const decodificado = decodeURIComponent(valorCrudo);
    const parsed: PosthogCookie = JSON.parse(decodificado);
    return typeof parsed.distinct_id === "string" ? parsed.distinct_id : null;
  } catch {
    // Cookie ausente, vacía o con JSON corrupto: no es una excepción, es el
    // caso "no hay anon id todavía" (adblocker, cookie vencida, etc).
    return null;
  }
}

/**
 * Lee las cookies de atribución a partir de un getter de cookies crudo.
 *
 * `apiKey` es `NEXT_PUBLIC_POSTHOG_KEY`: determina el nombre de la cookie de
 * posthog-js. Si falta, `anonId` es `null` (no hay forma de saber qué cookie
 * leer).
 */
export function leerCookiesDeAnalytics(
  apiKey: string | undefined,
  obtenerCookie: (nombre: string) => string | undefined,
): CookiesDeAnalytics {
  const nombreCookie = nombreCookiePosthog(apiKey);
  const anonId = nombreCookie ? parsearAnonId(obtenerCookie(nombreCookie)) : null;

  return {
    anonId,
    fbp: obtenerCookie("_fbp") ?? null,
    fbc: obtenerCookie("_fbc") ?? null,
  };
}
