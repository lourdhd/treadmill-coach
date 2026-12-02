# Treadmill Coach FTMS — Setup Docker Locale + Home Assistant

Eseguendo l'app in Docker sullo stesso PC di **Home Assistant**, il token HA rimane chiuso nella tua rete locale (zero esposizione verso internet) e il tuo telefono continua a collegarsi via Bluetooth direttamente all'Adidas T24c in camera da letto.

---

## 1. Crea il Token su Home Assistant
1. Apri Home Assistant → clicca sul tuo **Profilo** (in basso a sinistra).
2. Vai su **Sicurezza** → **Token di accesso a lungo termine** → **Crea token** (es. `Treadmill Coach`).
3. Copia il token generato.

## 2. Configura `.env.docker`
Copia il file di esempio:
```bash
cp .env.docker.example .env.docker
```
Modifica `.env.docker` inserendo:
- `HA_URL`: `http://host.docker.internal:8123` (oppure l'IP LAN di HA, es. `http://192.168.1.50:8123`).
- `HA_TOKEN`: il token copiato al punto 1.
- `AUTH_PASSWORD`: la tua password personale per accedere all'app dal reverse proxy HTTPS.
- `AUTH_SECRET`: una stringa casuale lunga.

*(Il file `.env.docker` è ignorato da Git e Docker build, quindi non finirà mai nei commit.)*

## 3. Avvia il container
```bash
docker compose up -d --build
```
Verifica che il container risponda:
```bash
curl http://localhost:4173/api/health
```

## 4. Collega il tuo Reverse Proxy HTTPS
Punta un sottodominio HTTPS del tuo reverse proxy (es. Nginx Proxy Manager, Caddy, Traefik) verso `http://<IP-DEL-PC-DOCKER>:4173`.
- **Importante**: assicurati che il reverse proxy invii l'header `X-Forwarded-Proto: https` (è attivo di default in NPM, Caddy e Traefik), così il cookie di sessione 30 giorni viene impostato come `Secure` e **Web Bluetooth** funziona su Chrome Android.

## 5. Configura la Camera da letto nell'App
1. Apri il sito HTTPS dal telefono/PC → accedi → vai in **Impostazioni**.
2. Nella card **Home Assistant (Docker Locale — Camera da letto)** clicca **Carica entità da HA**:
   - L'app seleziona automaticamente temperatura, umidità, clima e speaker della *Camera da letto* e la tua lampada *Hue color*.
3. Attiva **Sincronizza Hue con Zona FC** e premi **Testa luce (Verde)**!
