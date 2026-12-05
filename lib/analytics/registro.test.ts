// Bloque 17 (T15/T16) — tests de `lib/analytics/registro.ts`: el helper
// compartido que junta cookies/headers de atribución, el refresco de
// `profiles.meta_contexto` y las cinco llamadas de la conversión de registro.
// Mismo estilo que `lib/analytics/server.test.ts`: todo mockeado (sin red,
// sin Supabase real), el foco es que NADA de esto puede lanzar.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLeerCookiesDeAnalytics = vi.fn();
const mockIpDelCliente = vi.fn();
const mockHeadersGet = vi.fn();
const mockCookieGet = vi.fn();
const mockUnirVisitante = vi.fn();
const mockCapturarServidor = vi.fn();
const mockMarcarInterno = vi.fn();
const mockEnviarEventoMeta = vi.fn();
const mockUpdate = vi.fn();
const mockEq = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (...args: unknown[]) => mockCookieGet(...args) }),
  headers: async () => ({ get: (...args: unknown[]) => mockHeadersGet(...args) }),
}));

vi.mock("@/lib/rate-limit", () => ({
  ipDelCliente: () => mockIpDelCliente(),
}));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      update: (...args: unknown[]) => {
        mockUpdate(...args);
        return { eq: (...eqArgs: unknown[]) => mockEq(...eqArgs) };
      },
    }),
  }),
}));

vi.mock("./cookies", () => ({
  leerCookiesDeAnalytics: (...args: unknown[]) => mockLeerCookiesDeAnalytics(...args),
}));

vi.mock("./server", () => ({
  unirVisitante: (...args: unknown[]) => mockUnirVisitante(...args),
  capturarServidor: (...args: unknown[]) => mockCapturarServidor(...args),
  marcarInterno: (...args: unknown[]) => mockMarcarInterno(...args),
}));

vi.mock("./meta-capi", () => ({
  enviarEventoMeta: (...args: unknown[]) => mockEnviarEventoMeta(...args),
}));

async function importRegistro() {
  return import("./registro");
}

describe("lib/analytics/registro", () => {
  beforeEach(() => {
    vi.resetModules();
    mockLeerCookiesDeAnalytics.mockReset();
    mockIpDelCliente.mockReset();
    mockHeadersGet.mockReset();
    mockCookieGet.mockReset();
    mockUnirVisitante.mockReset();
    mockCapturarServidor.mockReset();
    mockMarcarInterno.mockReset();
    mockEnviarEventoMeta.mockReset();
    mockUpdate.mockReset();
    mockEq.mockReset();

    mockLeerCookiesDeAnalytics.mockReturnValue({
      anonId: "anon-1",
      fbp: "fb.1.111.222",
      fbc: "fb.1.111.333",
    });
    mockIpDelCliente.mockResolvedValue("1.2.3.4");
    mockHeadersGet.mockReturnValue("Mozilla/5.0 de prueba");
    mockUnirVisitante.mockResolvedValue(undefined);
    mockCapturarServidor.mockResolvedValue(undefined);
    mockMarcarInterno.mockResolvedValue(undefined);
    mockEnviarEventoMeta.mockResolvedValue(undefined);
    mockEq.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("guardarMetaContexto", () => {
    it("escribe fbp/fbc/user_agent/ip/actualizado en profiles.meta_contexto", async () => {
      const { guardarMetaContexto } = await importRegistro();

      await guardarMetaContexto("user-1", {
        fbp: "fb.1.1.1",
        fbc: "fb.1.1.2",
        userAgent: "UA de prueba",
        ip: "9.9.9.9",
      });

      expect(mockUpdate).toHaveBeenCalledTimes(1);
      const [valores] = mockUpdate.mock.calls[0] as [{ meta_contexto: Record<string, unknown> }];
      expect(valores.meta_contexto).toMatchObject({
        fbp: "fb.1.1.1",
        fbc: "fb.1.1.2",
        user_agent: "UA de prueba",
        ip: "9.9.9.9",
      });
      expect(typeof valores.meta_contexto.actualizado).toBe("string");
    });

    it("si la escritura falla, no lanza (best-effort)", async () => {
      mockEq.mockResolvedValue({ error: { message: "rls" } });
      const { guardarMetaContexto } = await importRegistro();

      await expect(
        guardarMetaContexto("user-1", { fbp: null, fbc: null, userAgent: "ua", ip: "ip" }),
      ).resolves.toBeUndefined();
    });

    it("si el cliente de Supabase lanza, no propaga", async () => {
      mockEq.mockRejectedValue(new Error("red caída"));
      const { guardarMetaContexto } = await importRegistro();

      await expect(
        guardarMetaContexto("user-1", { fbp: null, fbc: null, userAgent: "ua", ip: "ip" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("registrarConversionDeRegistro", () => {
    const params = {
      userId: "user-1",
      metodo: "email" as const,
      origen: "landing-hero",
      email: "ana@example.com",
      esPrueba: false,
      urlOrigen: "https://plataforma.ogcircle.com.ar",
    };

    it("llama a las cuatro funciones (sin marcarInterno) en el caso normal", async () => {
      const { registrarConversionDeRegistro } = await importRegistro();

      await registrarConversionDeRegistro(params);

      expect(mockUnirVisitante).toHaveBeenCalledWith("user-1", "anon-1");
      expect(mockCapturarServidor).toHaveBeenCalledWith(
        "user-1",
        "registro_completado",
        { metodo: "email", origen: "landing-hero" },
        { setPersona: { origen_registro: "landing-hero" } },
      );
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockEnviarEventoMeta).toHaveBeenCalledWith(
        expect.objectContaining({
          nombre: "CompleteRegistration",
          eventId: "registro_user-1",
          urlOrigen: "https://plataforma.ogcircle.com.ar",
        }),
      );
      expect(mockMarcarInterno).not.toHaveBeenCalled();
    });

    it("si esPrueba es true, también llama a marcarInterno", async () => {
      const { registrarConversionDeRegistro } = await importRegistro();

      await registrarConversionDeRegistro({ ...params, esPrueba: true });

      expect(mockMarcarInterno).toHaveBeenCalledWith("user-1");
    });

    it("si cualquiera de las llamadas rechaza, igual corren las demás y la función resuelve", async () => {
      mockUnirVisitante.mockRejectedValue(new Error("posthog caído"));
      mockCapturarServidor.mockRejectedValue(new Error("posthog caído"));
      mockEnviarEventoMeta.mockRejectedValue(new Error("meta caído"));
      mockMarcarInterno.mockRejectedValue(new Error("posthog caído"));

      const { registrarConversionDeRegistro } = await importRegistro();

      await expect(
        registrarConversionDeRegistro({ ...params, esPrueba: true }),
      ).resolves.toBeUndefined();

      expect(mockUnirVisitante).toHaveBeenCalledTimes(1);
      expect(mockCapturarServidor).toHaveBeenCalledTimes(1);
      expect(mockEnviarEventoMeta).toHaveBeenCalledTimes(1);
      expect(mockMarcarInterno).toHaveBeenCalledTimes(1);
    });
  });
});
