import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Lo único que se testea acá es la propiedad central del módulo: ninguna de
 * las tres funciones de tracking de servidor lanza NUNCA, pase lo que pase
 * con PostHog o con Sentry. Mismo criterio que `lib/email/send.test.ts`.
 */

const mockCaptureImmediate = vi.fn();
const mockAliasImmediate = vi.fn();
const mockIdentifyImmediate = vi.fn();
const mockCaptureException = vi.fn();

vi.mock("posthog-node", () => ({
  PostHog: class {
    captureImmediate = (...args: unknown[]) => mockCaptureImmediate(...args);
    aliasImmediate = (...args: unknown[]) => mockAliasImmediate(...args);
    identifyImmediate = (...args: unknown[]) => mockIdentifyImmediate(...args);
  },
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

describe("lib/analytics/server", () => {
  beforeEach(() => {
    // Módulo fresco por test: este módulo cachea el cliente de PostHog en
    // scope de módulo, así que sin esto un test heredaría el cliente del
    // anterior (mismo comentario que en lib/email/send.test.ts).
    vi.resetModules();
    mockCaptureImmediate.mockReset();
    mockAliasImmediate.mockReset();
    mockIdentifyImmediate.mockReset();
    mockCaptureException.mockReset();
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_clave_de_prueba");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("sin NEXT_PUBLIC_POSTHOG_KEY", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    });

    it("capturarServidor resuelve sin llamar al SDK", async () => {
      const { capturarServidor } = await import("./server");
      await expect(
        capturarServidor("user_1", "checkout_iniciado", { nivel: "pro" }),
      ).resolves.toBeUndefined();
      expect(mockCaptureImmediate).not.toHaveBeenCalled();
    });

    it("unirVisitante resuelve sin llamar al SDK", async () => {
      const { unirVisitante } = await import("./server");
      await expect(unirVisitante("user_1", "anon_1")).resolves.toBeUndefined();
      expect(mockAliasImmediate).not.toHaveBeenCalled();
    });

    it("marcarInterno resuelve sin llamar al SDK", async () => {
      const { marcarInterno } = await import("./server");
      await expect(marcarInterno("user_1")).resolves.toBeUndefined();
      expect(mockIdentifyImmediate).not.toHaveBeenCalled();
    });
  });

  it("unirVisitante no-opea si anonId es null, aunque la key esté seteada", async () => {
    const { unirVisitante } = await import("./server");
    await expect(unirVisitante("user_1", null)).resolves.toBeUndefined();
    expect(mockAliasImmediate).not.toHaveBeenCalled();
  });

  it("capturarServidor llama a captureImmediate con el evento y las props del catálogo", async () => {
    mockCaptureImmediate.mockResolvedValue(undefined);
    const { capturarServidor } = await import("./server");

    await capturarServidor("user_1", "pago_confirmado", {
      nivel: "pro",
      monto: 1000,
      moneda: "ARS",
    });

    expect(mockCaptureImmediate).toHaveBeenCalledTimes(1);
    expect(mockCaptureImmediate).toHaveBeenCalledWith({
      distinctId: "user_1",
      event: "pago_confirmado",
      properties: { nivel: "pro", monto: 1000, moneda: "ARS" },
    });
  });

  it("capturarServidor sin 'opciones' manda las properties tal cual (sin $set), igual que antes", async () => {
    mockCaptureImmediate.mockResolvedValue(undefined);
    const { capturarServidor } = await import("./server");

    await capturarServidor("user_1", "checkout_iniciado", { nivel: "pro" });

    expect(mockCaptureImmediate).toHaveBeenCalledWith({
      distinctId: "user_1",
      event: "checkout_iniciado",
      properties: { nivel: "pro" },
    });
  });

  it("capturarServidor con 'opciones.setPersona' agrega $set a las properties del evento", async () => {
    mockCaptureImmediate.mockResolvedValue(undefined);
    const { capturarServidor } = await import("./server");

    await capturarServidor(
      "user_1",
      "registro_completado",
      { metodo: "email", origen: "landing-hero" },
      { setPersona: { origen_registro: "landing-hero" } },
    );

    expect(mockCaptureImmediate).toHaveBeenCalledWith({
      distinctId: "user_1",
      event: "registro_completado",
      properties: {
        metodo: "email",
        origen: "landing-hero",
        $set: { origen_registro: "landing-hero" },
      },
    });
  });

  it("unirVisitante llama a aliasImmediate con distinctId y alias", async () => {
    mockAliasImmediate.mockResolvedValue(undefined);
    const { unirVisitante } = await import("./server");

    await unirVisitante("user_1", "anon_1");

    expect(mockAliasImmediate).toHaveBeenCalledWith({ distinctId: "user_1", alias: "anon_1" });
  });

  it("marcarInterno llama a identifyImmediate seteando es_interno con $set", async () => {
    mockIdentifyImmediate.mockResolvedValue(undefined);
    const { marcarInterno } = await import("./server");

    await marcarInterno("user_1");

    expect(mockIdentifyImmediate).toHaveBeenCalledWith({
      distinctId: "user_1",
      properties: { $set: { es_interno: true } },
    });
  });

  it("si captureImmediate rechaza, capturarServidor igual resuelve y reporta a Sentry con tags", async () => {
    mockCaptureImmediate.mockRejectedValue(new Error("red caída"));
    const { capturarServidor } = await import("./server");

    await expect(
      capturarServidor("user_1", "checkout_iniciado", { nivel: "pro" }),
    ).resolves.toBeUndefined();

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const [error, contexto] = mockCaptureException.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("red caída");
    expect(contexto).toEqual({ tags: { operacion: "capturarServidor:checkout_iniciado" } });
  });

  it("si aliasImmediate rechaza, unirVisitante igual resuelve y reporta a Sentry con tags", async () => {
    mockAliasImmediate.mockRejectedValue(new Error("red caída"));
    const { unirVisitante } = await import("./server");

    await expect(unirVisitante("user_1", "anon_1")).resolves.toBeUndefined();

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException.mock.calls[0][1]).toEqual({ tags: { operacion: "unirVisitante" } });
  });

  it("si identifyImmediate rechaza, marcarInterno igual resuelve y reporta a Sentry con tags", async () => {
    mockIdentifyImmediate.mockRejectedValue(new Error("red caída"));
    const { marcarInterno } = await import("./server");

    await expect(marcarInterno("user_1")).resolves.toBeUndefined();

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException.mock.calls[0][1]).toEqual({ tags: { operacion: "marcarInterno" } });
  });

  it("si el mock de Sentry a su vez lanza, la función igual resuelve sin propagar", async () => {
    mockCaptureImmediate.mockRejectedValue(new Error("red caída"));
    mockCaptureException.mockImplementation(() => {
      throw new Error("sentry roto");
    });
    const { capturarServidor } = await import("./server");

    await expect(
      capturarServidor("user_1", "checkout_iniciado", { nivel: "pro" }),
    ).resolves.toBeUndefined();
  });
});
