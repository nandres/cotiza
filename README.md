# Cotiza

[![CI](https://github.com/nandres/cotiza/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nandres/cotiza/actions/workflows/ci.yml)

Presupuestos para quien trabaja por su cuenta. Armá el presupuesto con tus servicios y precios, compartilo por WhatsApp o en PDF y mirá si el cliente lo aceptó o pidió cambios.

**En línea:** https://cotiza-nine.vercel.app

![Página de inicio de Cotiza](docs/inicio.webp)

> **Software propietario.** Ver [LICENSE](LICENSE).

## Qué hace

- **Presupuestos** con tu marca, tus servicios y tus precios.
- **Clientes y servicios guardados** para el siguiente presupuesto.
- **Enlace público** para que el cliente responda sin crear una cuenta; la respuesta queda junto a la propuesta.
- **PDF** desde el navegador.
- **Cuentas** con confirmación de correo y recuperación de contraseña.

Los cobros están desactivados: todas las cuentas tienen 3 presupuestos nuevos por mes y el plan Profesional todavía es una propuesta.

## Stack

| Capa | Tecnología |
|---|---|
| Aplicación | Next.js, React y TypeScript |
| Base de datos | PostgreSQL, con migraciones SQL propias |
| Cuentas | Supabase Auth |
| Publicación | Vercel |

## Cómo está resuelto

- Cada petición de datos corre en una transacción con un bloqueo por usuario, para que la cuota no dependa de una lectura concurrente.
- Los datos están aislados por usuario. El servidor verifica la sesión con Supabase.
- `npm run db:migrate` aplica `migrations/` en orden, registra el SHA256 de cada archivo y rechaza cambios en los que ya se aplicaron.

## Demo sin registro

Para mostrar la página de presentación y la [demo interactiva](https://cotiza-nine.vercel.app/demo) sin Supabase, configurá `COTIZA_PREVIEW=1` en `.env.local` o en las variables del servidor en Vercel. Reiniciá el servidor local o hacé un nuevo despliegue. El inicio se genera al compilar. Los planes se muestran como referencia, se ocultan los formularios de autenticación y quedan en pausa las sesiones, la API y los enlaces a presupuestos.

En `/demo` se pueden registrar clientes y servicios ficticios, preparar presupuestos, imprimirlos o guardarlos en PDF y simular una aceptación. Los cambios se guardan únicamente en ese navegador, en la clave local `cotiza:demo:v1`. «Reiniciar demo» restaura los datos de muestra sin afectar otras claves. No se envían mensajes ni se crean enlaces públicos. Al quitar la variable, `/demo` devuelve 404.

Para reactivar el servicio, verificá que Supabase y la base de datos estén disponibles, quitá la variable y volvé a compilar y desplegar. En desarrollo basta con reiniciar el servidor.

## Correrlo

Requiere Node.js 24 y un proyecto de Supabase.

```bash
npm ci
cp .env.example .env.local
npm run db:migrate
npm run dev
```

`DATABASE_URL` es privada y solo la usa el servidor. En Supabase Auth hay que dejar activa la confirmación de correo y registrar `/auth/callback` como URL de redirección.

```bash
npm run typecheck
npm test
npm run build
```

Las pruebas usan PostgreSQL en memoria (PGlite) y no requieren credenciales. Incluyen el cálculo de importes, el límite mensual, los presupuestos archivados, la separación de datos entre cuentas y las rutas de autenticación.

Hecho por **Marcos Arellano** · [marcosarellano.vercel.app](https://marcosarellano.vercel.app)
