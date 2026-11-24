# Treadmill Coach FTMS

Web App / PWA 100% client-side per guidare allenamenti a blocchi su tapis roulant Bluetooth **FTMS** (pensata e calibrata su **Adidas T24c**) direttamente da **Chrome su Android (HTTPS)** o desktop.

## Funzionalità principali

* **Connessione Bluetooth FTMS (`0x1826`)**: legge velocità, distanza, tempo, pendenza e frequenza cardiaca (`0x2ACD`), acquisisce il controllo (`0x2AD9`) e invia comandi automatici di **velocità** e **pendenza**, con fallback opzionale per fascia cardio BLE diretta (`0x180D`).
* **Parser Vision AI multi-screenshot**: carica uno o più screenshot dell'allenamento (con deduplicazione automatica dei blocchi sovrapposti ai bordi) usando Google Gemini (`gemini-2.5-flash`) o OpenAI (`gpt-4o-mini`), più un allenamento di esempio precaricato.
* **Blocchi misti**: supporto a fasi sequenziali a **Distanza (km)** o **Tempo (s)** con target a **Ritmo** o **Zona FC (bpm)**.
* **Controllore Cardio PD + Feed-Forward + Pendenza**:
  * **Check ogni 8 s** con step proporzionale allo scostamento e **banda morta di `0.5 bpm`** sui bordi di zona.
  * **Filtro anti-spike a mediana** (ignora picchi spuri della fascia e dropout a `0 bpm`).
  * **Freno sul trend (`dHR/dt`)** per evitare overshoot dovuti alla latenza cardiaca.
  * **Feed-Forward per zona (`Z1–Z5`) + memoria adattiva** con propagazione dell'offset di deriva cardiaca tra zone successive.
  * **Protezione avvio a freddo (`120 s`) e post-pausa (`45 s`)** con **assistenza pendenza FTMS** per raggiungere la zona più velocemente senza eccessi di velocità.
* **Simulatore calibrato & scheda `Simulazione`**: test immediato senza tapis roulant acceso e confronto grafico rispetto alla logica base (`15 s / ±0.2 km/h`).
* **Assistenza in corsa**: avvisi sonori e sintesi vocale in italiano al cambio blocco, override rapido (`±0.2 km/h` e `±0.5%`), stop di sicurezza e **Screen Wake Lock**.

## Sicurezza & API Key

L'app non utilizza alcun server backend. Le eventuali API Key (Google Gemini o OpenAI) inserite nella scheda **Impostazioni** vengono salvate **esclusivamente nel `localStorage` del browser** sul tuo dispositivo e inviate solo direttamente alle API del provider scelto durante l'analisi degli screenshot. Nessuna chiave è presente in questo repository.

## Sviluppo locale

```bash
npm ci
npm run dev
```

Build di produzione:

```bash
npm run build
```

## Deploy su GitHub Pages (HTTPS per Web Bluetooth)

Web Bluetooth su Chrome Android richiede HTTPS. Il workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) compila e pubblica automaticamente `dist/` su GitHub Pages ad ogni push su `main`:

1. Crea un repository pubblico su GitHub (es. `treadmill-coach`) e fai push del branch `main`.
2. Su GitHub apri **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Apri l'URL `https://<utente>.github.io/treadmill-coach/` su Chrome Android.
