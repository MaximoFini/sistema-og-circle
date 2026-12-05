import { describe, expect, it } from "vitest";
import { porcentajeCaida, porcentajeSobreBase } from "./Embudo";

// VGRP-99 (T22) — la única lógica no trivial de `Embudo` (ancho de barra
// respecto al primer paso, % de caída respecto al paso anterior). El entorno
// de test es `node` (vitest.config.ts) sin testing-library, así que se testea
// la lógica pura exportada en vez de renderizar el JSX.
describe("porcentajeSobreBase", () => {
  it("devuelve 100 para el primer paso (valor == base)", () => {
    expect(porcentajeSobreBase(1000, 1000)).toBe(100);
  });

  it("calcula el % proporcional a la base", () => {
    expect(porcentajeSobreBase(250, 1000)).toBe(25);
  });

  it("devuelve 0 si la base es 0 (nada para proporcionar)", () => {
    expect(porcentajeSobreBase(0, 0)).toBe(0);
    expect(porcentajeSobreBase(5, 0)).toBe(0);
  });

  it("nunca pasa de 100 aunque el valor supere la base", () => {
    expect(porcentajeSobreBase(1200, 1000)).toBe(100);
  });
});

describe("porcentajeCaida", () => {
  it("es null en el primer paso (no hay anterior)", () => {
    expect(porcentajeCaida(1000, null)).toBeNull();
  });

  it("calcula la caída respecto al paso anterior", () => {
    expect(porcentajeCaida(300, 1000)).toBe(70);
  });

  it("es 0 cuando no hubo caída (se mantiene igual)", () => {
    expect(porcentajeCaida(1000, 1000)).toBe(0);
  });

  it("es null si el paso anterior es 0 (no hay de dónde caer)", () => {
    expect(porcentajeCaida(0, 0)).toBeNull();
  });
});
