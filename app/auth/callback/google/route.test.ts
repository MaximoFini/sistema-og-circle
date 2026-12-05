import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDispararBienvenida = vi.fn((_datos: unknown) => Promise.resolve());
vi.mock("@/lib/email/bienvenida", () => ({
  dispararBienvenida: (datos: unknown) => mockDispararBienvenida(datos),
}));

// `after()` sólo corre dentro de un request de Next; en el test se ejecuta en línea.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => {
    void Promise.resolve()
      .then(fn)
      .catch(() => {});
  },
}));

const mockGuardarOrigenSiFalta = vi.fn((_userId: string) =>
  Promise.resolve({ esPrimerAlta: false, origen: "directo" }),
);
vi.mock("@/lib/auth/origen-server", () => ({
  guardarOrigenSiFalta: (userId: string) => mockGuardarOrigenSiFalta(userId),
}));

const mockRegistrarConversionDeRegistro = vi.fn((_params: unknown) => Promise.resolve());
vi.mock("@/lib/analytics/registro", () => ({
  registrarConversionDeRegistro: (params: unknown) => mockRegistrarConversionDeRegistro(params),
}));

let perfilMock: Record<string, unknown> | null = null;
vi.mock("@/lib/auth/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({
        data: { user: { id: "u1", user_metadata: {} } },
        error: null,
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: perfilMock, error: null }) }),
      }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));

import { NextRequest } from "next/server";
import { GET } from "./route";

const PERFIL_BASE = {
  nombre: "Ana",
  email: "ana@example.com",
  terminos_aceptados_at: "2026-01-01T00:00:00Z",
};

function req(): NextRequest {
  return new NextRequest("https://ogcircle.example/auth/callback/google?code=c1&next=/dashboard");
}

describe("GET /auth/callback/google — bienvenida", () => {
  beforeEach(() => {
    mockDispararBienvenida.mockClear();
    mockGuardarOrigenSiFalta.mockReset();
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: false, origen: "directo" });
    mockRegistrarConversionDeRegistro.mockReset();
    mockRegistrarConversionDeRegistro.mockResolvedValue(undefined);
  });

  it("primer ingreso (bienvenida_enviada_at vacío) dispara la bienvenida", async () => {
    perfilMock = { ...PERFIL_BASE, bienvenida_enviada_at: null };
    await GET(req());
    expect(mockDispararBienvenida).toHaveBeenCalledWith({
      userId: "u1",
      email: "ana@example.com",
      nombre: "Ana",
    });
  });

  it("un segundo login (ya enviada) NO reenvía", async () => {
    perfilMock = { ...PERFIL_BASE, bienvenida_enviada_at: "2026-02-01T00:00:00Z" };
    await GET(req());
    expect(mockDispararBienvenida).not.toHaveBeenCalled();
  });
});

// Bloque 17 (T15) — unir visitante, registro_completado, meta_contexto y
// CompleteRegistration, sólo en el primer alta. Un doble callback de Google
// (login repetido con la misma cuenta) no tiene que duplicar el registro.
describe("GET /auth/callback/google — conversión de registro (T15)", () => {
  beforeEach(() => {
    perfilMock = {
      ...PERFIL_BASE,
      bienvenida_enviada_at: "2026-02-01T00:00:00Z",
      es_prueba: false,
    };
    mockRegistrarConversionDeRegistro.mockReset();
    mockRegistrarConversionDeRegistro.mockResolvedValue(undefined);
    mockGuardarOrigenSiFalta.mockReset();
  });

  it("primer alta (esPrimerAlta true): registra la conversión con método 'google'", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: true, origen: "landing-hero" });

    await GET(req());

    expect(mockRegistrarConversionDeRegistro).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        metodo: "google",
        origen: "landing-hero",
        email: "ana@example.com",
        esPrueba: false,
      }),
    );
  });

  it("doble callback (esPrimerAlta false la segunda vez): NO registra la conversión de nuevo", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: false, origen: "landing-hero" });

    await GET(req());

    expect(mockRegistrarConversionDeRegistro).not.toHaveBeenCalled();
  });

  it("si registrarConversionDeRegistro rechaza, el redirect sale igual", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: true, origen: "directo" });
    mockRegistrarConversionDeRegistro.mockRejectedValue(new Error("analytics caído"));

    const res = await GET(req());

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
  });
});
