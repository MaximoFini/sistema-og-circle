// Bloque 17 (T15) — tests de `guardarOrigenSiFalta()`: el cambio de firma de
// `Promise<void>` a `Promise<{ esPrimerAlta, origen }>`. Mockea
// `createServiceRoleClient` (estilo con `.update().eq().is().select()`
// encadenado, mismo criterio que `app/(app)/comprar/_actions.test.ts` y
// `app/api/webhooks/mercadopago/route.test.ts`) y `next/headers` `cookies()`
// (mismo patrón que `lib/auth/server.test.ts`).

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdate = vi.fn();
const mockEq = vi.fn();
const mockIs = vi.fn();
const mockSelect = vi.fn();
const mockCookieGet = vi.fn();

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

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (...args: unknown[]) => mockCookieGet(...args) }),
}));

async function importOrigenServer() {
  return import("./origen-server");
}

describe("guardarOrigenSiFalta", () => {
  beforeEach(() => {
    vi.resetModules();
    mockUpdate.mockReset();
    mockEq.mockReset();
    mockIs.mockReset();
    mockSelect.mockReset();
    mockCookieGet.mockReset();

    mockCookieGet.mockReturnValue(undefined);
    mockEq.mockImplementation(() => ({ is: (...isArgs: unknown[]) => mockIs(...isArgs) }));
    mockIs.mockImplementation(() => ({
      select: (...selArgs: unknown[]) => mockSelect(...selArgs),
    }));
  });

  it("primera llamada sobre origen_registro IS NULL: el UPDATE pega, esPrimerAlta true", async () => {
    mockSelect.mockResolvedValue({ data: [{ id: "user-1" }], error: null });

    const { guardarOrigenSiFalta } = await importOrigenServer();
    const resultado = await guardarOrigenSiFalta("user-1");

    expect(resultado).toEqual({ esPrimerAlta: true, origen: "directo" });
  });

  it("segunda llamada sobre la misma fila (ya tiene origen): el UPDATE no pega, esPrimerAlta false", async () => {
    mockSelect.mockResolvedValue({ data: [], error: null });

    const { guardarOrigenSiFalta } = await importOrigenServer();
    const resultado = await guardarOrigenSiFalta("user-1");

    expect(resultado).toEqual({ esPrimerAlta: false, origen: "directo" });
  });

  it("un error de Supabase: esPrimerAlta false, sin lanzar", async () => {
    mockSelect.mockResolvedValue({ data: null, error: { message: "timeout" } });

    const { guardarOrigenSiFalta } = await importOrigenServer();
    const resultado = await guardarOrigenSiFalta("user-1");

    expect(resultado).toEqual({ esPrimerAlta: false, origen: "directo" });
  });

  it("usa el origen normalizado de la cookie og_origen cuando está presente", async () => {
    mockCookieGet.mockImplementation((nombre: string) =>
      nombre === "og_origen" ? { value: "landing-hero" } : undefined,
    );
    mockSelect.mockResolvedValue({ data: [{ id: "user-1" }], error: null });

    const { guardarOrigenSiFalta } = await importOrigenServer();
    const resultado = await guardarOrigenSiFalta("user-1");

    expect(resultado).toEqual({ esPrimerAlta: true, origen: "landing-hero" });
  });
});
