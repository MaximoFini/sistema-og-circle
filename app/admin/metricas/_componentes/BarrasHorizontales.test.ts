import { describe, expect, it } from "vitest";
import { porcentajeSobreMaximo } from "./BarrasHorizontales";

// VGRP-99 (T22) — única lógica no trivial de `BarrasHorizontales`: el ancho
// de cada barra es proporcional al máximo de la lista (no a 100 fijo).
describe("porcentajeSobreMaximo", () => {
  it("el valor máximo de la lista llega a 100", () => {
    expect(porcentajeSobreMaximo(80, 80)).toBe(100);
  });

  it("calcula el % proporcional al máximo", () => {
    expect(porcentajeSobreMaximo(40, 80)).toBe(50);
  });

  it("devuelve 0 si el máximo es 0 (lista vacía de datos)", () => {
    expect(porcentajeSobreMaximo(0, 0)).toBe(0);
  });

  it("nunca es negativo", () => {
    expect(porcentajeSobreMaximo(-5, 80)).toBe(0);
  });
});
