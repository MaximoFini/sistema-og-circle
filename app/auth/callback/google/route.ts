// =============================================================================
// VGRP-76 — callback de "Continuar con Google".
//
// Separado de `../route.ts` a propósito: ese es el de recuperar contraseña y
// siempre termina en `/recuperar/nueva`. Este canjea el `code` de OAuth y
// completa lo que el formulario de registro con email haría a mano, porque un
// usuario de Google nunca pasa por ese formulario:
//
// - `profiles.nombre` desde el perfil de Google, si estaba vacío.
// - La aceptación de Términos (el texto legal está junto al botón).
// - `profiles.origen_registro`, desde la cookie que dejó el middleware.
//
// Las tres son idempotentes: en el segundo login con Google (o con una cuenta
// de email ya existente que Supabase vinculó) no pisan nada.
//
// Público por el prefijo `/auth/callback` de `middleware.ts` (quien llega acá
// todavía no tiene sesión: la crea este mismo handler).
// =============================================================================

import type { NextRequest } from "next/server";
import { after, NextResponse } from "next/server";
import { registrarConversionDeRegistro } from "@/lib/analytics/registro";
import { guardarOrigenSiFalta } from "@/lib/auth/origen-server";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/auth/server";
import { dispararBienvenida } from "@/lib/email/bienvenida";
import { terminosAceptadosFields } from "@/lib/legal/aceptacion";

function nombreDeGoogle(metadata: Record<string, unknown>): string | null {
  for (const clave of ["full_name", "name"]) {
    const valor = metadata[clave];
    if (typeof valor === "string" && valor.trim()) return valor.trim().slice(0, 100);
  }
  return null;
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const errorLogin = new URL("/login?error=google", origin);

  // Sin `code`: el usuario canceló en Google (vuelve con `?error=access_denied`)
  // o alguien navegó acá a mano.
  if (!code || searchParams.has("error")) {
    return NextResponse.redirect(errorLogin);
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) {
    return NextResponse.redirect(errorLogin);
  }

  const { user } = data;

  // Best-effort, igual que el UPDATE de `registrarse()`: la sesión ya existe
  // y no se le corta la entrada al usuario si esto falla.
  // `es_prueba` sumado al mismo SELECT que ya corría (Bloque 17, T15): lo
  // necesita el paso de abajo para saber si hay que marcar la cuenta como
  // tráfico interno, sin disparar una query nueva sólo para eso.
  const { data: perfil } = await supabase
    .from("profiles")
    .select("nombre, email, terminos_aceptados_at, bienvenida_enviada_at, es_prueba")
    .eq("id", user.id)
    .maybeSingle();

  if (perfil) {
    const nombre = perfil.nombre ? null : nombreDeGoogle(user.user_metadata ?? {});
    const cambios = {
      ...(nombre ? { nombre } : {}),
      ...(perfil.terminos_aceptados_at ? {} : terminosAceptadosFields()),
    };
    if (Object.keys(cambios).length > 0) {
      await supabase.from("profiles").update(cambios).eq("id", user.id);
    }

    // VGRP-26 — bienvenida en el primer ingreso. "Primer ingreso" = la columna
    // `bienvenida_enviada_at` todavía está vacía: en los logins siguientes ya
    // tiene fecha y no se reenvía. Fire-and-forget, como en `registrarse()`.
    if (!perfil.bienvenida_enviada_at && perfil.email) {
      // `after()` y no `void`: en Vercel la función puede congelarse tras el redirect.
      after(() =>
        dispararBienvenida({
          userId: user.id,
          email: perfil.email,
          nombre: nombre ?? perfil.nombre,
        }),
      );
    }
  }

  // Bloque 17 (T15): devuelve si ESTA llamada fue el primer alta (ver el
  // comentario de `guardarOrigenSiFalta`) — un segundo login con Google no
  // debe disparar `registro_completado`/`CompleteRegistration` de nuevo.
  const { esPrimerAlta, origen } = await guardarOrigenSiFalta(user.id);

  if (esPrimerAlta) {
    const userId = user.id;
    const email = perfil?.email ?? user.email ?? "";
    const esPrueba = perfil?.es_prueba ?? false;
    // `after()` y no `void`, mismo motivo que la bienvenida de arriba: en
    // Vercel la función puede congelarse apenas se manda el redirect.
    // Analytics best-effort: nunca puede tocar la respuesta de este callback,
    // que ya se calculó más abajo.
    after(async () => {
      try {
        await registrarConversionDeRegistro({
          userId,
          metodo: "google",
          origen,
          email,
          esPrueba,
          urlOrigen: origin,
        });
      } catch (error) {
        console.error("[analytics] fallo al registrar la conversión del alta (Google):", error);
      }
    });
  }

  return NextResponse.redirect(new URL(safeRedirectPath(searchParams.get("next")), origin));
}
