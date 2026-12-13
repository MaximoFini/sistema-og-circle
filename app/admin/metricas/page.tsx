import type { ReactNode } from "react";
import { Suspense } from "react";
import { z } from "zod";
import {
  conversionTotal,
  type DefinicionMetrica,
  type DimensionDeCorte,
  dudasMasFrecuentes,
  type EmbudoCortado,
  type Embudo as EmbudoDatos,
  embudo,
  embudoPorCampania,
  embudoPorCanal,
  embudoPorOrigen,
  embudoPorPerfil,
  hastaDondeLeen,
  type KpisPrincipales,
  pagaron,
  personasQueEntraron,
  type Rango,
  seRegistraron,
  simulador,
  tocaronAnotarme,
  whatsapp,
} from "@/lib/metricas/definiciones";
import { porcentaje } from "@/lib/metricas/lectura";
import adminStyles from "../admin.module.css";
import { BarrasHorizontales, type FilaBarra } from "./_componentes/BarrasHorizontales";
import { Embudo } from "./_componentes/Embudo";
import { EstadoPocosDatos } from "./_componentes/EstadoPocosDatos";
import { Explicacion } from "./_componentes/Explicacion";
import { LimiteDeError } from "./_componentes/LimiteDeError";
import styles from "./_componentes/metricas.module.css";
import { TarjetaKpi } from "./_componentes/TarjetaKpi";

// VGRP-99 (T23) — página `/admin/metricas`: integra las definiciones de
// VGRP-98 (`lib/metricas/`) con los componentes visuales de VGRP-99/T22
// (`_componentes/`). Server Component; cada tarjeta es un async component
// propio envuelto en su `<Suspense>` + `<LimiteDeError>` (design.md §
// "Errores"): si una consulta falla o tarda, sólo esa tarjeta lo muestra y el
// resto de la página carga igual. `?rango=7|30|90` (default 30) y
// `?corte=canal|campania|perfil|origen` (default canal, sólo para "Embudo
// por…") se validan con zod; un valor inválido se ignora y se usa el default
// — a propósito SIN mensaje de "filtro inválido" como en /admin/pagos: así lo
// pide design.md § "Rango" para esta pantalla en particular.

export const dynamic = "force-dynamic";

const RANGOS = [7, 30, 90] as const satisfies readonly Rango[];
const DIMENSIONES: readonly DimensionDeCorte[] = ["canal", "campania", "perfil", "origen"];

const EMBUDOS_POR_CORTE: Record<DimensionDeCorte, DefinicionMetrica<EmbudoCortado>> = {
  canal: embudoPorCanal,
  campania: embudoPorCampania,
  perfil: embudoPorPerfil,
  origen: embudoPorOrigen,
};

const ETIQUETA_DIMENSION: Record<DimensionDeCorte, string> = {
  canal: "Canal",
  campania: "Campaña",
  perfil: "Perfil",
  origen: "Botón de origen",
};

const searchSchema = z.object({
  rango: z.enum(["7", "30", "90"]).optional(),
  corte: z.enum(["canal", "campania", "perfil", "origen"]).optional(),
});

function parseRango(valor: string | string[] | undefined): Rango {
  const parsed = searchSchema.shape.rango.safeParse(Array.isArray(valor) ? valor[0] : valor);
  // Valor ausente o inválido -> 30, sin mensaje de error (design.md § "Rango").
  return parsed.success && parsed.data ? (Number(parsed.data) as Rango) : 30;
}

function parseCorte(valor: string | string[] | undefined): DimensionDeCorte {
  const parsed = searchSchema.shape.corte.safeParse(Array.isArray(valor) ? valor[0] : valor);
  return parsed.success && parsed.data ? parsed.data : "canal";
}

function construirQuery(rango: Rango, corte: DimensionDeCorte): string {
  return `/admin/metricas?rango=${rango}&corte=${corte}`;
}

const formatoNumero = new Intl.NumberFormat("es-AR");
const formatoPorcentaje = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** Frase de lectura + su ícono, el mismo marcado que ya usa `LecturaAutomatica`
 *  (T22) — se repite acá en vez de importar ese componente porque algunas
 *  tarjetas (embudo, barras) ya calculan su `lectura` DESPUÉS de transformar
 *  los datos a las props del componente visual, dentro del mismo `render`. */
function Lectura({ texto }: { texto: string }) {
  return (
    <p className={styles.lectura}>
      <span className={styles.lecturaIcono} aria-hidden="true">
        ✶
      </span>
      <span className={styles.lecturaTexto}>{texto}</span>
    </p>
  );
}

/** Cuerpo de una tarjeta. Siempre muestra los datos; si la muestra no alcanza
 *  (design.md § "Muestra mínima": < 30 personas), agrega ARRIBA el aviso de
 *  `EstadoPocosDatos` para que los porcentajes se lean con cuidado. Antes el
 *  aviso reemplazaba todo el contenido, y con poco tráfico real el admin no
 *  mostraba ningún número. */
async function CuerpoDeTarjeta<T>({
  definicion,
  rango,
  render,
}: {
  definicion: DefinicionMetrica<T>;
  rango: Rango;
  render: (datos: T) => ReactNode;
}) {
  const datos = await definicion.consulta(rango);
  const muestra = definicion.muestraMinima(datos);
  return (
    <>
      {muestra.suficiente ? null : <EstadoPocosDatos n={muestra.n} />}
      {render(datos)}
      <Explicacion
        explicacion={definicion.explicacion}
        paraQueSirve={definicion.paraQueSirve}
        glosario={definicion.glosario}
      />
    </>
  );
}

function TarjetaConLimite({ children }: { children: ReactNode }) {
  return (
    <LimiteDeError>
      <Suspense fallback={<p className={adminStyles.vacio}>Cargando…</p>}>{children}</Suspense>
    </LimiteDeError>
  );
}

function TarjetaGenerica({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div className={styles.tarjeta}>
      <h3 className={styles.tarjetaTitulo}>{titulo}</h3>
      {children}
    </div>
  );
}

function TarjetaKpiAsync<T>({
  definicion,
  rango,
  valor,
}: {
  definicion: DefinicionMetrica<T>;
  rango: Rango;
  valor: (datos: T) => string;
}) {
  return (
    <TarjetaConLimite>
      <CuerpoDeTarjeta
        definicion={definicion}
        rango={rango}
        render={(datos) => (
          <TarjetaKpi
            titulo={definicion.titulo}
            valor={valor(datos)}
            lectura={definicion.lectura(datos)}
          />
        )}
      />
    </TarjetaConLimite>
  );
}

function EmbudoAsync({
  definicion,
  rango,
}: {
  definicion: DefinicionMetrica<EmbudoDatos>;
  rango: Rango;
}) {
  return (
    <TarjetaGenerica titulo={definicion.titulo}>
      <TarjetaConLimite>
        <CuerpoDeTarjeta
          definicion={definicion}
          rango={rango}
          render={(pasos) => (
            <>
              <Embudo pasos={pasos.map((p) => ({ label: p.etiqueta, valor: p.n }))} />
              <Lectura texto={definicion.lectura(pasos)} />
            </>
          )}
        />
      </TarjetaConLimite>
    </TarjetaGenerica>
  );
}

/** "Embudo por…" de design.md: mismo embudo, cortado por canal/campaña/
 *  perfil/origen. Es una conversión (primer paso -> último paso) por cada
 *  valor del corte, mostrada como barras horizontales — un embudo completo
 *  por cada corte no entra cómodo ni suma información sobre la frase de
 *  `lectura` ("el que mejor convierte es X"). */
function EmbudoPorCorteAsync({ rango, corte }: { rango: Rango; corte: DimensionDeCorte }) {
  const definicion = EMBUDOS_POR_CORTE[corte];
  return (
    <TarjetaGenerica titulo="Embudo por…">
      <nav className={styles.selectorCorte} aria-label="Cortar el embudo por">
        {DIMENSIONES.map((d) => (
          <a
            key={d}
            href={construirQuery(rango, d)}
            className={d === corte ? styles.selectorOpcionActiva : styles.selectorOpcion}
            aria-current={d === corte ? "page" : undefined}
          >
            {ETIQUETA_DIMENSION[d]}
          </a>
        ))}
      </nav>
      <TarjetaConLimite>
        <CuerpoDeTarjeta
          definicion={definicion}
          rango={rango}
          render={(cortes) => {
            const filas: FilaBarra[] = cortes.map((c) => {
              const base = c.pasos[0]?.n ?? 0;
              const final = c.pasos[c.pasos.length - 1]?.n ?? 0;
              const pct = porcentaje(final, base);
              return {
                label: c.corte,
                valor: pct,
                valorTexto: `${formatoPorcentaje.format(pct)}% (${formatoNumero.format(final)} de ${formatoNumero.format(base)})`,
              };
            });
            return (
              <>
                <BarrasHorizontales filas={filas} />
                <Lectura texto={definicion.lectura(cortes)} />
              </>
            );
          }}
        />
      </TarjetaConLimite>
    </TarjetaGenerica>
  );
}

function BarrasAsync<T>({
  definicion,
  rango,
  aFilas,
}: {
  definicion: DefinicionMetrica<T>;
  rango: Rango;
  aFilas: (datos: T) => FilaBarra[];
}) {
  return (
    <TarjetaGenerica titulo={definicion.titulo}>
      <TarjetaConLimite>
        <CuerpoDeTarjeta
          definicion={definicion}
          rango={rango}
          render={(datos) => (
            <>
              <BarrasHorizontales filas={aFilas(datos)} />
              <Lectura texto={definicion.lectura(datos)} />
            </>
          )}
        />
      </TarjetaConLimite>
    </TarjetaGenerica>
  );
}

export default async function MetricasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const rango = parseRango(raw.rango);
  const corte = parseCorte(raw.corte);

  return (
    <div className={adminStyles.page}>
      <h1 className={adminStyles.h1}>Métricas</h1>
      <p className={adminStyles.lede}>
        Qué hace la gente en la landing y cuánta llega a pagar. Se actualiza cada 15 minutos.
      </p>

      <nav className={styles.selectorRango} aria-label="Rango de días">
        {RANGOS.map((r) => (
          <a
            key={r}
            href={construirQuery(r, corte)}
            className={r === rango ? styles.selectorOpcionActiva : styles.selectorOpcion}
            aria-current={r === rango ? "page" : undefined}
          >
            {r} días
          </a>
        ))}
      </nav>

      <div className={styles.grillaKpis}>
        <TarjetaKpiAsync<KpisPrincipales>
          definicion={personasQueEntraron}
          rango={rango}
          valor={(d) => formatoNumero.format(d.entraron)}
        />
        <TarjetaKpiAsync<KpisPrincipales>
          definicion={tocaronAnotarme}
          rango={rango}
          valor={(d) => `${formatoPorcentaje.format(porcentaje(d.tocaronAnotarme, d.entraron))}%`}
        />
        <TarjetaKpiAsync<KpisPrincipales>
          definicion={seRegistraron}
          rango={rango}
          valor={(d) => formatoNumero.format(d.seRegistraron)}
        />
        <TarjetaKpiAsync<KpisPrincipales>
          definicion={pagaron}
          rango={rango}
          valor={(d) => formatoNumero.format(d.pagaron)}
        />
        <TarjetaKpiAsync<KpisPrincipales>
          definicion={conversionTotal}
          rango={rango}
          valor={(d) => `${formatoPorcentaje.format(porcentaje(d.pagaron, d.entraron))}%`}
        />
      </div>

      <EmbudoAsync definicion={embudo} rango={rango} />

      <EmbudoPorCorteAsync rango={rango} corte={corte} />

      <div className={styles.grillaTarjetas}>
        <BarrasAsync
          definicion={hastaDondeLeen}
          rango={rango}
          aFilas={(secciones) => secciones.map((s) => ({ label: s.etiqueta, valor: s.n }))}
        />
        <BarrasAsync
          definicion={dudasMasFrecuentes}
          rango={rango}
          aFilas={(items) => items.map((i) => ({ label: i.etiqueta, valor: i.n }))}
        />
        <BarrasAsync
          definicion={whatsapp}
          rango={rango}
          aFilas={(items) => items.map((i) => ({ label: i.etiqueta, valor: i.n }))}
        />
      </div>

      <div className={styles.grillaKpis}>
        <TarjetaKpiAsync
          definicion={simulador}
          rango={rango}
          valor={(d) => formatoNumero.format(d.aperturas)}
        />
      </div>
    </div>
  );
}
