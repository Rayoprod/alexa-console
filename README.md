# Alexa Chat

Herramienta web local para escribirle directamente a tu **Amazon Echo Dot** (u otros dispositivos Alexa) desde el navegador.

## Qué puedes hacer

- **Modo Comando (`textCommand`)**: escribe cualquier orden como si se la dijeras a Alexa por voz (ej. *"enciende la luz"*, *"pon música relajante"*, *"pon una alarma a las 7"*).
- **Modo Hablar / TTS (`speak`)**: hace que tu Echo Dot lea en voz alta exactamente lo que escribas (si supera 240 caracteres, lo divide automáticamente en partes).
- **Modo Anuncio (`announcement`)**: reproduce el tono de anuncio de Alexa seguido de tu mensaje.
- **Controles rápidos**: selector de dispositivo Echo, control de volumen, botón de detener reproducción/alarma, comandos rápidos y historial local con reenvío.

## Cómo usar

1. Inicia el servidor:
   ```bash
   npm start
   ```
2. Abre en tu navegador:
   ```
   http://localhost:3000
   ```
3. Selecciona la región de tu cuenta de Amazon (por ejemplo `Amazon.com`, `Amazon.com.mx` o `Amazon.es`) y haz clic en **Conectar con Amazon**.
4. Haz clic en **Abrir inicio de sesión de Amazon** (`http://localhost:3456`) e inicia sesión con tu cuenta.
5. Una vez completado el login, la app se conectará automáticamente y guardará tu sesión localmente en `data/alexa-cookie.json` para que no tengas que volver a iniciar sesión cada vez.

## Notas útiles

- **Privacidad**: todo corre en tu propia computadora (`127.0.0.1:3000`). Las credenciales nunca se guardan en texto plano; solo se almacena la cookie de sesión en `data/` (ignorado por `.gitignore`).
- **2FA de Amazon**: si usas verificación en dos pasos, asegúrate de usar una app autenticadora (OTP) en lugar de solo correo/SMS, ya que Amazon suele bloquear el flujo antiguo en el proxy local.
- **Puertos**: por defecto usa el puerto `3000` para la app y `3456` para el proxy de inicio de sesión. Puedes cambiarlos con `PORT=3001 PROXY_PORT=3457 npm start`.
