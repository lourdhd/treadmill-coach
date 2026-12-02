# Treadmill Coach FTMS — Add-on Home Assistant OS

Questo add-on esegue **Treadmill Coach FTMS** direttamente dentro Home Assistant OS collegandosi automaticamente al Supervisor (`SUPERVISOR_TOKEN`) senza dover creare token manuali.

## Due modalità di accesso

1. **Barra laterale di Home Assistant (Ingress)**:
   - Clicca su **Treadmill Coach** nella sidebar di Home Assistant.
   - Non richiede ulteriore password ed è ideale per rivedere sessioni, grafici, Coach AI e configurare i sensori della camera da letto.
   - *Nota*: l'iframe Ingress di Home Assistant non espone Web Bluetooth, quindi per collegare fisicamente il tapis roulant usa il punto 2.

2. **Corsa Live con Web Bluetooth (`porta 4173`)**:
   - Punta il tuo reverse proxy HTTPS (es. Nginx Proxy Manager, Caddy, Traefik) verso `http://<IP-HAOS>:4173` con `X-Forwarded-Proto: https`.
   - Imposta **`auth_password`** nella scheda **Configurazione** di questo add-on per proteggere l'accesso esterno sul sottodominio HTTPS (cookie valido 30 giorni).

## Configurazione Camera da letto
1. Apri **Impostazioni** → **Home Assistant (Docker Locale — Camera da letto)**.
2. Premi **Carica entità da HA** per selezionare automaticamente sensori di temperatura/umidità, luce Philips Hue RGB, clima e speaker della camera.
