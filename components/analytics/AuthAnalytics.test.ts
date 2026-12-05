// VGRP-97 / Bloque 17 (T18) — tests de `AuthAnalytics.tsx`.
//
// Dos cosas:
// 1. La regla de "sólo grabar en /registro y /login" (`debeGrabarSesion()`),
//    exportada justo para esto — sin montar el componente ni mockear
//    `posthog-js`.
// 2. El criterio de aceptación "no se carga nada fuera de (auth)": por
//    construcción eso ya lo garantiza que el componente se monte SOLO en
//    `app/(auth)/layout.tsx` (no se monta en ningún otro layout, así que
//    nunca se ejecuta su `useEffect` fuera de ahí) — este test estructural lo
//    confirma recorriendo el árbol de `app/`, mismo patrón que
//    `test/structural/video-provider-boundary.test.ts`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { debeGrabarSesion } from "./AuthAnalytics";

describe("debeGrabarSesion", () => {
  it.each([
    ["/registro", true],
    ["/registro/", true],
    ["/registro/paso-2", true],
    ["/login", true],
    ["/login/", true],
    [null, false],
    ["/", false],
    ["/dashboard", false],
    ["/admin", false],
    ["/registro-cosa", false], // no es prefijo de segmento: no debe matchear
    ["/loginx", false],
  ] as const)("debeGrabarSesion(%s) -> %s", (pathname, esperado) => {
    expect(debeGrabarSesion(pathname)).toBe(esperado);
  });
});

describe("AuthAnalytics — sólo se monta en app/(auth)/layout.tsx", () => {
  const ROOT = path.resolve(__dirname, "../..");
  const APP_DIR = path.join(ROOT, "app");
  const LAYOUT_AUTH = path.join(APP_DIR, "(auth)", "layout.tsx");
  const EXTENSIONES = new Set([".ts", ".tsx"]);

  function archivosRecursivos(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        out.push(...archivosRecursivos(full));
      } else if (EXTENSIONES.has(path.extname(entry))) {
        out.push(full);
      }
    }
    return out;
  }

  function rel(p: string): string {
    return path.relative(ROOT, p).split(path.sep).join("/");
  }

  const archivos = archivosRecursivos(APP_DIR);
  const PATRON = /AuthAnalytics/;

  it("hay archivos bajo app/ para revisar (ancla)", () => {
    expect(archivos.length).toBeGreaterThan(0);
  });

  it("app/(auth)/layout.tsx SÍ monta <AuthAnalytics /> (ancla)", () => {
    const content = readFileSync(LAYOUT_AUTH, "utf8");
    expect(PATRON.test(content)).toBe(true);
  });

  it.each(archivos.filter((a) => a !== LAYOUT_AUTH).map((a) => [rel(a), a] as const))(
    "%s no referencia AuthAnalytics",
    (_label, archivo) => {
      const content = readFileSync(archivo, "utf8");
      expect(
        PATRON.test(content),
        `${rel(archivo)} referencia AuthAnalytics. El único lugar permitido es ` +
          "app/(auth)/layout.tsx (design.md § Grabaciones / T18): montarlo en otro " +
          "layout haría que posthog-js, el Pixel de Meta o /ingest se carguen fuera " +
          "de las páginas de auth.",
      ).toBe(false);
    },
  );
});
