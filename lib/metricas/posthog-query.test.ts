import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tests de `consultarHogQL`: 2xx, 4xx/5xx, timeout y env vars faltantes.
 * `next/cache` se mockea con un passthrough (mismo criterio que
 * `lib/data/videos.unit.test.ts`): estos tests ejercitan la lógica de la
 * consulta, no el cacheo en sí.
 */

vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

describe("lib/metricas/posthog-query", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("POSTHOG_PROJECT_ID", "12345");
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "phx_clave_de_prueba");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("devuelve los resultados si PostHog responde 2xx", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ results: [{ n: 1 }, { n: 2 }] }), { status: 200 }),
      );
    vi.stubGlobal("fetch", mockFetch);

    const { consultarHogQL } = await import("./posthog-query");
    const resultado = await consultarHogQL<{ n: number }>("SELECT 1", { rango: 30 });

    expect(resultado).toEqual([{ n: 1 }, { n: 2 }]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://us.posthog.com/api/projects/12345/query/");
    expect(init.headers.Authorization).toBe("Bearer phx_clave_de_prueba");
    expect(JSON.parse(init.body)).toEqual({
      query: { kind: "HogQLQuery", query: "SELECT 1", values: { rango: 30 } },
    });
  });

  it("convierte las filas posicionales de PostHog en objetos con los alias del SELECT", async () => {
    // Forma real de la API de HogQL: `columns` + `results` como arrays.
    const cuerpo = JSON.stringify({
      columns: ["entraron", "tocaron_anotarme", "pagaron"],
      results: [[7, 2, 0]],
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(cuerpo, { status: 200 })));

    const { consultarHogQL } = await import("./posthog-query");
    const [fila] = await consultarHogQL<{
      entraron: number;
      tocaron_anotarme: number;
      pagaron: number;
    }>("SELECT …", {});

    expect(fila).toEqual({ entraron: 7, tocaron_anotarme: 2, pagaron: 0 });
  });

  it("la clave de caché cambia de bloque cada 15 minutos (no depende de revalidar en segundo plano)", async () => {
    vi.useFakeTimers();
    const argumentosCacheados: unknown[][] = [];
    vi.doMock("next/cache", () => ({
      unstable_cache:
        (fn: (...args: unknown[]) => unknown) =>
        (...args: unknown[]) => {
          argumentosCacheados.push(args);
          return fn(...args);
        },
    }));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(
          () => new Response(JSON.stringify({ columns: ["n"], results: [[1]] }), { status: 200 }),
        ),
    );

    try {
      const { consultarHogQL } = await import("./posthog-query");
      vi.setSystemTime(new Date("2026-12-13T20:00:00Z"));
      await consultarHogQL("SELECT 1", {});
      vi.setSystemTime(new Date("2026-12-13T20:14:59Z"));
      await consultarHogQL("SELECT 1", {});
      vi.setSystemTime(new Date("2026-12-13T20:15:00Z"));
      await consultarHogQL("SELECT 1", {});

      const bloques = argumentosCacheados.map((args) => args[2]);
      expect(bloques[0]).toBe(bloques[1]);
      expect(bloques[2]).not.toBe(bloques[1]);
    } finally {
      // Vuelve al passthrough del `vi.mock` de arriba para los demás tests.
      vi.doMock("next/cache", () => ({
        unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
      }));
      vi.useRealTimers();
    }
  });

  it("devuelve [] si la respuesta 2xx no trae 'results'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 200 })),
    );

    const { consultarHogQL } = await import("./posthog-query");
    await expect(consultarHogQL("SELECT 1", {})).resolves.toEqual([]);
  });

  it("lanza ErrorMetrica si PostHog responde 4xx/5xx", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));

    const { consultarHogQL, ErrorMetrica } = await import("./posthog-query");
    await expect(consultarHogQL("SELECT 1", {})).rejects.toBeInstanceOf(ErrorMetrica);
  });

  it("incluye el motivo de PostHog y una pista de configuración en un 403", async () => {
    const cuerpo = JSON.stringify({
      type: "authentication_error",
      code: "permission_denied",
      detail: "API key missing required scope 'query:read'",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(cuerpo, { status: 403 })));

    const { consultarHogQL, ErrorMetrica } = await import("./posthog-query");
    const error = await consultarHogQL("SELECT 1", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorMetrica);
    const mensaje = (error as Error).message;
    expect(mensaje).toContain("status 403");
    expect(mensaje).toContain("missing required scope 'query:read'");
    expect(mensaje).toContain("scope query:read");
  });

  it("borra la key del motivo si PostHog la repite en el cuerpo del error", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("clave phx_clave_de_prueba inválida", { status: 401 })),
    );

    const { consultarHogQL } = await import("./posthog-query");
    const error = await consultarHogQL("SELECT 1", {}).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain("phx_clave_de_prueba");
    expect((error as Error).message).toContain("[oculta]");
  });

  it("lanza ErrorMetrica si el fetch rechaza (red o timeout)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError")),
    );

    const { consultarHogQL, ErrorMetrica } = await import("./posthog-query");
    await expect(consultarHogQL("SELECT 1", {})).rejects.toBeInstanceOf(ErrorMetrica);
  });

  it("el mensaje de ErrorMetrica nunca incluye la Personal API key", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 401 })));

    const { consultarHogQL } = await import("./posthog-query");
    await expect(consultarHogQL("SELECT 1", {})).rejects.toSatisfy((error: Error) => {
      return !error.message.includes("phx_clave_de_prueba");
    });
  });

  describe("sin POSTHOG_PROJECT_ID / POSTHOG_PERSONAL_API_KEY", () => {
    it("lanza ErrorMetrica sin llegar a llamar a fetch si falta POSTHOG_PROJECT_ID", async () => {
      vi.stubEnv("POSTHOG_PROJECT_ID", "");
      const mockFetch = vi.fn();
      vi.stubGlobal("fetch", mockFetch);

      const { consultarHogQL, ErrorMetrica } = await import("./posthog-query");
      await expect(consultarHogQL("SELECT 1", {})).rejects.toBeInstanceOf(ErrorMetrica);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("lanza ErrorMetrica sin llegar a llamar a fetch si falta POSTHOG_PERSONAL_API_KEY", async () => {
      vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
      const mockFetch = vi.fn();
      vi.stubGlobal("fetch", mockFetch);

      const { consultarHogQL, ErrorMetrica } = await import("./posthog-query");
      await expect(consultarHogQL("SELECT 1", {})).rejects.toBeInstanceOf(ErrorMetrica);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  it("no revienta si 'valores' llega con las claves en distinto orden (serialización estable de la clave de caché)", async () => {
    // `mockImplementation` (no `mockResolvedValue`): cada llamada necesita su propio
    // `Response`, porque el body de un `Response` sólo se puede leer una vez.
    const mockFetch = vi
      .fn()
      .mockImplementation(
        () => new Response(JSON.stringify({ results: [{ n: 1 }] }), { status: 200 }),
      );
    vi.stubGlobal("fetch", mockFetch);

    const { consultarHogQL } = await import("./posthog-query");
    await expect(consultarHogQL("SELECT 1", { a: 1, b: 2 })).resolves.toEqual([{ n: 1 }]);
    await expect(consultarHogQL("SELECT 1", { b: 2, a: 1 })).resolves.toEqual([{ n: 1 }]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
