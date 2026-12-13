# Hotelia · Sistema de Reservaciones Hoteleras

Aplicación con frontend HTML/CSS/JavaScript, Express y dos modalidades:

- **Local:** `npm start` usa `better-sqlite3` y guarda la base en `data/aplicacion.sqlite`.
- **Netlify:** el frontend se publica como sitio estático, Express corre en una Netlify Function y los datos persistentes viven en Turso/libSQL.

La modalidad Netlify no usa el archivo SQLite local. Los respaldos se guardan como instantáneas JSON lógicas en Turso; no son archivos `.sqlite`.

## Publicar en Netlify

Necesitas Node.js 20+, una cuenta de Netlify y una base de datos Turso/libSQL. Crea la base en Turso y guarda su URL y token. En Netlify, crea un sitio vacío y configura estas variables en **Site configuration → Environment variables**:

| Variable | Valor |
|---|---|
| `TURSO_DATABASE_URL` | URL `libsql://...` de tu base |
| `TURSO_AUTH_TOKEN` | Token de acceso de Turso |
| `SESSION_SECRET` | Secreto aleatorio de al menos 32 caracteres |
| `HOTEL_ADMIN_PASSWORD` | Contraseña inicial única, mínimo 12 caracteres |
| `HOTEL_RECEPTION_PASSWORD` | Contraseña inicial única, mínimo 12 caracteres |
| `HOTEL_GUEST_PASSWORD` | Contraseña inicial única, mínimo 12 caracteres |

No compartas ni subas los tokens o contraseñas a Git. Puedes generar un secreto local con `openssl rand -base64 48`. Las contraseñas iniciales se aplican solo al crear las cuentas por primera vez; se almacenan con scrypt. Los usuarios sembrados son `admin`, `recepcion` y `huesped`.

Desde esta carpeta del proyecto, instala dependencias, autoriza Netlify en el navegador y vincula el sitio:

```bash
npm install
npx netlify-cli login
npx netlify-cli link
npx netlify-cli deploy --prod
```

La primera petición a `/api` crea las tablas y los datos de demostración (5 huéspedes, 5 habitaciones, 8 reservaciones y las tres cuentas iniciales). Configura las variables antes de probar el login. La función devuelve un error de configuración explícito si faltan variables o falla la inicialización de Turso.

Para desarrollo local con la configuración de Netlify, copia `.env.example` a `.env`, reemplaza todos los valores y ejecuta:

```bash
npm run netlify:dev
```

No subas `.env` al repositorio. La modalidad local original sigue disponible con `npm start`, pero usa su propia base SQLite local.

## Funcionalidad

- Roles Administrador, Recepcionista y Huésped, autorizados también en el backend.
- CRUD de huéspedes, habitaciones, reservaciones y usuarios; búsqueda, filtros y prevención de cruces de habitación.
- Cuatro reportes con descarga CSV, guardado JSON e impresión del navegador para PDF.
- Respaldos y restauración de instantáneas lógicas JSON almacenadas en Turso.
- Conexiones de usuario firmadas y protegidas con cookies HTTP-only.

Antes de usar información real, sustituye las contraseñas iniciales, limita el acceso a la cuenta Netlify/Turso y configura políticas de respaldo apropiadas para esos servicios.
