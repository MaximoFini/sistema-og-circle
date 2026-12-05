// Bloque 17 (T15) — tests unitarios de `registrarse()` enfocados en la
// conversión de analytics: no duplica `registro_completado` en un eventual
// doble submit, y un fallo de PostHog/Meta no le cambia el destino al
// `redirect()`. Todo mockeado (sin Supabase real, a diferencia de
// `test/integration/auth-actions.test.ts`, que sí pega contra el proyecto
// real): el foco acá es sólo el comportamiento de T15, ya que el resto de
// `registrarse()` (validación, mensajes, persistencia) ya tiene su cobertura
// de integración.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetFlags = vi.fn();
const mockSignUp = vi.fn();
const mockUpdateProfiles = vi.fn();
const mockGuardarOrigenSiFalta = vi.fn();
const mockDispararBienvenida = vi.fn();
const mockRegistrarConversionDeRegistro = vi.fn();
const mockHeadersGet = vi.fn();

// `after()` corre inline (no hay request real de Next en un test de Vitest),
// pero SÍ hay que esperarlo: se junta en una lista y el test lo espera a
// mano, mismo criterio que `test/integration/auth-actions.test.ts`.
let tareasAfter: Promise<unknown>[];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => {
    tareasAfter.push(Promise.resolve().then(fn));
  },
}));

vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    const error = new Error(`NEXT_REDIRECT a ${destino}`) as Error & { digest?: string };
    error.digest = `NEXT_REDIRECT;replace;${destino};307;`;
    throw error;
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: (...args: unknown[]) => mockHeadersGet(...args) }),
}));

vi.mock("@/lib/config", () => ({
  getFlags: () => mockGetFlags(),
}));

vi.mock("@/lib/auth/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { signUp: (...args: unknown[]) => mockSignUp(...args) },
    from: () => ({
      update: (valores: unknown) => ({
        eq: () => ({
          select: () => ({ single: () => mockUpdateProfiles(valores) }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/auth/origen-server", () => ({
  guardarOrigenSiFalta: (userId: string) => mockGuardarOrigenSiFalta(userId),
}));

vi.mock("@/lib/email/bienvenida", () => ({
  dispararBienvenida: (...args: unknown[]) => mockDispararBienvenida(...args),
}));

vi.mock("@/lib/analytics/registro", () => ({
  registrarConversionDeRegistro: (params: unknown) => mockRegistrarConversionDeRegistro(params),
}));

vi.mock("@/lib/rate-limit", () => ({
  excedeLimite: () => false,
  ipDelCliente: async () => "1.2.3.4",
}));

// `esProduccion() === false` en test: `getOrigin()` cae al branch que lee
// `headers()` en vez de `getSiteUrlProduccion()`.
vi.mock("@/lib/site-url", () => ({
  esProduccion: () => false,
  getSiteUrlProduccion: () => {
    throw new Error("no debería llamarse fuera de producción");
  },
}));

async function capturarRedirect(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    const err = e as Error & { digest?: string };
    if (!err.digest?.startsWith("NEXT_REDIRECT")) throw err;
    const destino = err.digest.split(";")[2];
    if (!destino) throw new Error(`Digest de redirect con forma inesperada: ${err.digest}`);
    return destino;
  }
  throw new Error("Se esperaba que la Server Action redirigiera (NEXT_REDIRECT) y no lo hizo.");
}

function formData(campos: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(campos)) fd.set(key, value);
  return fd;
}

function fdRegistro(email: string): FormData {
  return formData({
    nombre: "Ada Lovelace",
    email,
    telefono: "+54 9 11 5555-1234",
    password: "una-password-valida-1",
    aceptaTerminos: "true",
  });
}

const USER_OK = { id: "user-1", email: "ada@example.com" };

describe("registrarse — conversión de analytics (Bloque 17, T15)", () => {
  beforeEach(async () => {
    vi.resetModules();
    tareasAfter = [];
    mockGetFlags.mockReset();
    mockSignUp.mockReset();
    mockUpdateProfiles.mockReset();
    mockGuardarOrigenSiFalta.mockReset();
    mockDispararBienvenida.mockReset();
    mockRegistrarConversionDeRegistro.mockReset();
    mockHeadersGet.mockReset();

    mockGetFlags.mockResolvedValue({ registro_habilitado: true });
    mockSignUp.mockResolvedValue({
      data: { user: USER_OK, session: { access_token: "t" } },
      error: null,
    });
    mockUpdateProfiles.mockResolvedValue({ data: { es_prueba: false }, error: null });
    mockDispararBienvenida.mockResolvedValue(undefined);
    mockRegistrarConversionDeRegistro.mockResolvedValue(undefined);
    mockHeadersGet.mockImplementation((nombre: string) =>
      nombre === "host" ? "plataforma.ogcircle.com.ar" : null,
    );
  });

  afterEach(async () => {
    await Promise.allSettled(tareasAfter);
    vi.unstubAllEnvs();
  });

  it("primer alta (esPrimerAlta true): registra la conversión con método 'email'", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: true, origen: "landing-hero" });
    const { registrarse } = await import("./_actions");
    const { INITIAL_ACTION_STATE } = await import("@/lib/forms/action-state");

    const destino = await capturarRedirect(() =>
      registrarse(INITIAL_ACTION_STATE, fdRegistro("ada@example.com")),
    );
    await Promise.allSettled(tareasAfter);

    expect(destino).toBe("/dashboard");
    expect(mockRegistrarConversionDeRegistro).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        metodo: "email",
        origen: "landing-hero",
        email: "ada@example.com",
        esPrueba: false,
      }),
    );
  });

  it("doble submit (esPrimerAlta false la segunda vez): NO registra la conversión de nuevo", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: false, origen: "landing-hero" });
    const { registrarse } = await import("./_actions");
    const { INITIAL_ACTION_STATE } = await import("@/lib/forms/action-state");

    await capturarRedirect(() => registrarse(INITIAL_ACTION_STATE, fdRegistro("ada@example.com")));
    await Promise.allSettled(tareasAfter);

    expect(mockRegistrarConversionDeRegistro).not.toHaveBeenCalled();
  });

  it("si registrarConversionDeRegistro rechaza, el redirect sale igual a /dashboard", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: true, origen: "directo" });
    mockRegistrarConversionDeRegistro.mockRejectedValue(new Error("analytics caído"));
    const { registrarse } = await import("./_actions");
    const { INITIAL_ACTION_STATE } = await import("@/lib/forms/action-state");

    const destino = await capturarRedirect(() =>
      registrarse(INITIAL_ACTION_STATE, fdRegistro("ada@example.com")),
    );
    await Promise.allSettled(tareasAfter);

    expect(destino).toBe("/dashboard");
  });

  it("si esPrueba (es_prueba:true en el perfil actualizado), lo pasa a registrarConversionDeRegistro", async () => {
    mockGuardarOrigenSiFalta.mockResolvedValue({ esPrimerAlta: true, origen: "directo" });
    mockUpdateProfiles.mockResolvedValue({ data: { es_prueba: true }, error: null });
    const { registrarse } = await import("./_actions");
    const { INITIAL_ACTION_STATE } = await import("@/lib/forms/action-state");

    await capturarRedirect(() => registrarse(INITIAL_ACTION_STATE, fdRegistro("ada@example.com")));
    await Promise.allSettled(tareasAfter);

    expect(mockRegistrarConversionDeRegistro).toHaveBeenCalledWith(
      expect.objectContaining({ esPrueba: true }),
    );
  });
});
