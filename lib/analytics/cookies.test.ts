import { describe, expect, it } from "vitest";
import { leerCookiesDeAnalytics } from "./cookies";

/**
 * `leerCookiesDeAnalytics()` nunca lanza: cookie ausente, vacía o con JSON
 * corrupto siempre dan `anonId: null`. Se testea con un `Map` plano en vez de
 * mockear `next/headers`, a propósito (ver el comentario de diseño en
 * `cookies.ts`).
 */

function getterDesde(cookies: Record<string, string>): (nombre: string) => string | undefined {
  return (nombre) => cookies[nombre];
}

const API_KEY = "phc_clave_de_prueba";

describe("leerCookiesDeAnalytics", () => {
  it("devuelve el anonId cuando la cookie de posthog-js es válida", () => {
    const valor = encodeURIComponent(JSON.stringify({ distinct_id: "abc123" }));
    const resultado = leerCookiesDeAnalytics(
      API_KEY,
      getterDesde({ [`ph_${API_KEY}_posthog`]: valor }),
    );

    expect(resultado.anonId).toBe("abc123");
  });

  it("devuelve anonId null, sin lanzar, cuando la cookie está ausente", () => {
    expect(() => leerCookiesDeAnalytics(API_KEY, getterDesde({}))).not.toThrow();
    const resultado = leerCookiesDeAnalytics(API_KEY, getterDesde({}));

    expect(resultado.anonId).toBeNull();
  });

  it("devuelve anonId null, sin lanzar, cuando la cookie tiene JSON corrupto", () => {
    const cookies = { [`ph_${API_KEY}_posthog`]: "no-es-json{" };

    expect(() => leerCookiesDeAnalytics(API_KEY, getterDesde(cookies))).not.toThrow();
    const resultado = leerCookiesDeAnalytics(API_KEY, getterDesde(cookies));

    expect(resultado.anonId).toBeNull();
  });

  it("devuelve anonId null sin lanzar cuando la cookie está vacía", () => {
    const cookies = { [`ph_${API_KEY}_posthog`]: "" };
    const resultado = leerCookiesDeAnalytics(API_KEY, getterDesde(cookies));

    expect(resultado.anonId).toBeNull();
  });

  it("devuelve anonId null sin falta de apiKey (no sabe qué cookie leer)", () => {
    const valor = encodeURIComponent(JSON.stringify({ distinct_id: "abc123" }));
    const resultado = leerCookiesDeAnalytics(
      undefined,
      getterDesde({ [`ph_${API_KEY}_posthog`]: valor }),
    );

    expect(resultado.anonId).toBeNull();
  });

  it("devuelve _fbp y _fbc tal cual cuando están presentes", () => {
    const resultado = leerCookiesDeAnalytics(
      API_KEY,
      getterDesde({ _fbp: "fb.1.111.222", _fbc: "fb.1.111.333" }),
    );

    expect(resultado.fbp).toBe("fb.1.111.222");
    expect(resultado.fbc).toBe("fb.1.111.333");
  });

  it("devuelve _fbp y _fbc null cuando no están presentes", () => {
    const resultado = leerCookiesDeAnalytics(API_KEY, getterDesde({}));

    expect(resultado.fbp).toBeNull();
    expect(resultado.fbc).toBeNull();
  });
});
