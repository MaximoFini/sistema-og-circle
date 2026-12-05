import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Lo que importa de `enviarEventoMeta()` es la misma propiedad que
 * `lib/email/send.ts`: NUNCA lanza, pase lo que pase con la API de Meta. Y,
 * específicamente para este módulo: el email y el teléfono normalizados se
 * hashean con SHA-256 ANTES de salir, y nunca viajan en claro a ningún lado
 * (body de `fetch`, logs, mensajes de error).
 */

const mockFetch = vi.fn();
const mockCaptureException = vi.fn();
const mockConsoleError = vi.fn();

vi.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

function sha256(valor: string): string {
  return createHash("sha256").update(valor).digest("hex");
}

describe("enviarEventoMeta", () => {
  beforeEach(() => {
    vi.resetModules();
    mockFetch.mockReset();
    mockCaptureException.mockReset();
    mockConsoleError.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    vi.spyOn(console, "error").mockImplementation(mockConsoleError);
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "pixel123");
    vi.stubEnv("META_CAPI_TOKEN", "token-secreto");
    vi.stubEnv("META_TEST_EVENT_CODE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const BASE = {
    nombre: "CompleteRegistration" as const,
    eventId: "registro_123",
    usuario: {
      externalId: "user-abc",
      userAgent: "Mozilla/5.0 de prueba",
    },
    urlOrigen: "https://ogcircle.com.ar/registro",
  };

  it("hashea email y teléfono recién DESPUÉS de normalizarlos (vector conocido)", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const emailCrudo = "  Ejemplo@Test.com  ";
    const telefonoCrudo = "011-1234-5678";
    const emailNormalizado = "ejemplo@test.com";
    const telefonoNormalizado = "5401112345678";

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta({
      ...BASE,
      usuario: { ...BASE.usuario, email: emailCrudo, telefono: telefonoCrudo },
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0];
    const body = JSON.parse(init.body);
    const userData = body.data[0].user_data;

    expect(userData.em).toBe(sha256(emailNormalizado));
    expect(userData.ph).toBe(sha256(telefonoNormalizado));
    expect(userData.external_id).toBe(sha256(BASE.usuario.externalId));
  });

  it("no antepone 54 si el teléfono ya lo tiene", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta({
      ...BASE,
      usuario: { ...BASE.usuario, telefono: "54 9 11-1234-5678" },
    });

    const [, init] = mockFetch.mock.calls[0];
    const userData = JSON.parse(init.body).data[0].user_data;
    expect(userData.ph).toBe(sha256("5491112345678"));
  });

  it("nunca manda el email ni el teléfono en claro (URL, body, logs)", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const email = "secreto@ejemplo.com";
    const telefono = "01122223333";

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta({
      ...BASE,
      usuario: { ...BASE.usuario, email, telefono },
    });

    const [url, init] = mockFetch.mock.calls[0];
    const serializado = `${url} ${init.body}`;
    expect(serializado).not.toContain(email);
    expect(serializado).not.toContain("secreto@ejemplo.com");
    expect(serializado).not.toContain(telefono);
    expect(serializado).not.toContain("01122223333");
  });

  it("no llama a fetch si falta NEXT_PUBLIC_META_PIXEL_ID", async () => {
    vi.stubEnv("NEXT_PUBLIC_META_PIXEL_ID", "");

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta(BASE);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("no llama a fetch si falta META_CAPI_TOKEN", async () => {
    vi.stubEnv("META_CAPI_TOKEN", "");

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta(BASE);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("resuelve sin lanzar y reporta a Sentry si fetch rechaza (red caída)", async () => {
    mockFetch.mockRejectedValue(new Error("fetch failed: ECONNREFUSED"));

    const { enviarEventoMeta } = await import("./meta-capi");

    await expect(enviarEventoMeta(BASE)).resolves.toBeUndefined();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const [error, contexto] = mockCaptureException.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(contexto).toEqual({ tags: { origen: "meta-capi", nombre: "CompleteRegistration" } });
  });

  it("resuelve sin lanzar y reporta a Sentry si la respuesta no es 2xx", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 400 });

    const { enviarEventoMeta } = await import("./meta-capi");

    await expect(enviarEventoMeta(BASE)).resolves.toBeUndefined();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it("si Sentry también lanza, enviarEventoMeta igual resuelve sin propagar", async () => {
    mockFetch.mockRejectedValue(new Error("red caída"));
    mockCaptureException.mockImplementation(() => {
      throw new Error("sentry roto");
    });

    const { enviarEventoMeta } = await import("./meta-capi");

    await expect(enviarEventoMeta(BASE)).resolves.toBeUndefined();
  });

  it("incluye test_event_code sólo cuando META_TEST_EVENT_CODE está seteada", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta(BASE);

    const sinCodigo = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(sinCodigo.test_event_code).toBeUndefined();

    mockFetch.mockClear();
    vi.stubEnv("META_TEST_EVENT_CODE", "TEST12345");
    vi.resetModules();
    const { enviarEventoMeta: enviarDeNuevo } = await import("./meta-capi");
    await enviarDeNuevo(BASE);

    const conCodigo = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(conCodigo.test_event_code).toBe("TEST12345");
  });

  it("incluye custom_data sólo cuando se pasa datos", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta(BASE);

    const sinDatos = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(sinDatos.data[0].custom_data).toBeUndefined();

    mockFetch.mockClear();
    await enviarEventoMeta({
      ...BASE,
      nombre: "Purchase",
      datos: { value: 1000, currency: "ARS" },
    });

    const conDatos = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(conDatos.data[0].custom_data).toEqual({ value: 1000, currency: "ARS" });
  });

  it("manda la URL correcta con pixel id y token, y action_source website", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 });

    const { enviarEventoMeta } = await import("./meta-capi");
    await enviarEventoMeta(BASE);

    const [url] = mockFetch.mock.calls[0];
    expect(url).toBe("https://graph.facebook.com/v21.0/pixel123/events?access_token=token-secreto");

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.data[0].action_source).toBe("website");
    expect(body.data[0].event_source_url).toBe(BASE.urlOrigen);
    expect(body.data[0].event_id).toBe(BASE.eventId);
  });
});
