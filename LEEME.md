# Servidor de contactos de «Trenes en Vía»

Este es el servidor que le falta a la app para que funcionen los **contactos en
directo**: cuentas, contactos, compartir el viaje y chat.

La app 2.3.0 ya lo lleva todo programado. Lo único que hay que hacer es poner la
dirección de este servidor en la app, en **⚙ Ajustes → Servidor de contactos**.
No hay que recompilar nada.

## Qué hace

- **Cuentas**: registrarse con un nombre y una contraseña, entrar, salir y borrar la cuenta.
- **Contactos**: se genera un código de 8 letras que caduca en 24 horas; la otra
  persona lo escribe en su app y quedáis conectados en los dos sentidos.
- **Compartir el viaje**: con consentimiento expreso y una duración de 2, 4, 6 o 12
  horas. Pasado ese tiempo se corta solo.
- **Posición**: se guarda **solo la última**. Al dejar de compartir, se borra.
  No hay historial de por dónde ha viajado nadie.
- **Chat** entre contactos, con mensajes sin leer y marcado de leído.
- **Bloquear y denunciar** a un contacto.

## Lo que NO guarda

No guarda recorridos, ni historial de posiciones, ni a quién has seguido. Esto es
a propósito: así se cumple lo que promete la política de privacidad de la app.
Los mensajes de chat de más de 30 días se borran solos.

## Probarlo en tu ordenador

Hace falta tener Node.js instalado (versión 20 o más nueva).

    npm install
    npm start

Se queda escuchando en http://localhost:3000. Para comprobar que vive, abre
http://localhost:3000/api/health en el navegador: tiene que contestar `{"ok":true...}`.

## Ponerlo en internet (gratis para empezar)

La app exige que la dirección sea **https**, así que no vale un ordenador de casa
sin certificado. Lo más sencillo es Render, que da el https hecho.

1. Crea en GitHub un repositorio nuevo, por ejemplo `trenes-en-via-servidor`, y
   sube ahí estos archivos: `server.js`, `package.json`, `.gitignore` y este `LEEME.md`.
2. Entra en **render.com** y crea una cuenta (se puede entrar con la de GitHub).
3. Pulsa **New** y elige **Web Service**. Conecta tu repositorio.
4. Rellena así:
   - Runtime / Entorno: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Plan: **Free** para probar
5. Pulsa crear y espera unos minutos. Te dará una dirección del tipo
   `https://trenes-en-via-servidor.onrender.com`.
6. Comprueba que funciona abriendo esa dirección y añadiéndole `/api/health`.
7. En la app: **⚙ Ajustes → Servidor de contactos**, pega esa dirección y guarda.

## Aviso importante sobre el plan gratuito

El plan Free de Render tiene dos pegas que conviene saber **antes** de darlo a los testers:

- **Se duerme** cuando nadie lo usa durante un rato, y la primera llamada después
  tarda medio minuto largo en responder. En mitad de un viaje eso se nota.
- **Se borra el disco** en cada actualización, así que las cuentas y los contactos
  creados se pierden.

Para probar entre dos móviles vale de sobra. Para dárselo a la gente de verdad,
hay que pasar al plan de pago más barato y añadir un **disco** (Render lo llama
*Disk*), montado en la carpeta del proyecto, y poner la variable de entorno
`DB_FILE` apuntando a ese disco, por ejemplo `/var/data/trenes.db`.

## Ajustes

Se cambian con variables de entorno, sin tocar el código:

- `PORT`: puerto donde escucha. En Render se pone solo.
- `DB_FILE`: dónde se guarda la base de datos. Por defecto `trenes.db`.

## Protección de datos

La posición en tiempo real es un dato personal. Cuando esto entre en
funcionamiento hay que añadir a la política de privacidad de la app:

- que existe un servidor de contactos y quién lo aloja (Render, u otro);
- qué se guarda: nombre de usuario, contraseña cifrada, lista de contactos,
  mensajes y la última posición mientras se comparte;
- que todo se borra al dejar de compartir o al borrar la cuenta;
- cómo se ejerce el derecho de supresión: desde la propia app, borrando la cuenta.
