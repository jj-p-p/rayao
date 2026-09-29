# ADR-0004: bloqueo de Defender por acceso controlado a carpetas

Estado: aceptada. Fecha: 2026-09-28.

## Contexto

Con el "Acceso controlado a carpetas" de Microsoft Defender activo (protección
contra ransomware), tanto `RayaoEngine.exe` como el `CUETools.Ripper.Console.exe`
original fallan al abrir la lectora con `Error querying drive: IoctlFailed`. Esa
función bloquea a las aplicaciones no confiables el acceso directo a dispositivos de
disco por IOCTL, que es exactamente lo que necesita el ripeo SCSI. Windows muestra un
aviso: "Se bloquearon los cambios no autorizados".

Durante el desarrollo, Claude Code rechazó ejecutar el comando que autoriza el
ejecutable, por tratarse de un debilitamiento de seguridad. Ese rechazo es correcto:
la aplicación no debe alterar la configuración de seguridad del sistema por su
cuenta.

## Opciones

1. **Guiar al usuario.** Detectar el síntoma y mostrar el comando exacto para que lo
   ejecute en una PowerShell con permisos de administrador:

   ```powershell
   Add-MpPreference -ControlledFolderAccessAllowedApplications "C:\ruta\a\RayaoEngine.exe"
   ```

2. **Que el instalador lo haga**, con una casilla opcional, texto explicativo y
   consentimiento explícito, aprovechando que NSIS ya corre con elevación.
3. **Pedir elevación desde la app** en el primer arranque. Descartada: una app de
   ripeo no debe pedir permisos de administrador.

## Decisión

- **Primer arranque con diagnóstico.** Rayao ejecuta `drives`; si el motor responde
  `IoctlFailed`, muestra una pantalla que explica el bloqueo, ofrece copiar el comando
  con la ruta real del motor y un botón para reintentar.
- **El instalador solo lo ofrece.** Paso opcional, desmarcado por defecto, que
  explica qué hace y por qué. Sin la casilla, no toca Defender.
- La app nunca desactiva el acceso controlado a carpetas; solo autoriza su propio
  ejecutable, y solo con la acción del usuario.

## Consecuencias

- Un usuario con Defender en configuración por defecto (acceso controlado apagado)
  no ve nada de esto.
- Cada actualización que cambie la ruta del motor exige repetir la autorización; por
  eso el motor se instala en una ruta estable dentro de `resources/engine`.
- La ruta mostrada en la guía debe ser la ruta real del ejecutable en ese equipo
  (`engine_info.engine_path`), nunca una fija.
