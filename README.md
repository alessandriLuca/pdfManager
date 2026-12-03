# PDF Manager

Web app statica per **compilare e firmare PDF** direttamente nel browser.
Il PDF non viene mai caricato su un server: tutto avviene sul tuo computer.

## Cosa fa

- **Campi modulo**: se il PDF ha campi compilabili (testo, caselle, scelte), compaiono evidenziati in azzurro e li compili direttamente.
- **Testo libero**: premi **T Testo** e clicca dove vuoi scrivere. Colore e dimensione si cambiano dalla barra (A− / A+) o trascinando il pallino blu.
- **Firma con Ctrl+V**: copia l'immagine della tua firma (da un'altra app, da un'immagine aperta, da uno screenshot) e premi `Ctrl+V` (`⌘+V` su Mac). La firma appare sulla pagina: trascinala e ridimensionala col pallino blu.
  - **Sfondo trasparente**: se la firma è una foto o una scansione con sfondo bianco, lo rende trasparente.
  - **★ Salva come mia firma**: la salva nel browser (localStorage), così la volta dopo basta **✍︎ La mia firma**.
  - In alternativa puoi **disegnarla** col mouse o col dito, oppure caricarla da file.
- **Incollare testo**: `Ctrl+V` con del testo negli appunti crea un box di testo.
- **Scarica PDF** (o `Ctrl+S`): genera `nomefile_compilato.pdf`. Con **Appiattisci** i campi diventano testo fisso, non più modificabile.
- Trascina un PDF sulla finestra per aprirlo, o un'immagine per inserirla.
- `Canc` elimina l'elemento selezionato, `Esc` deseleziona.

### Da smartphone

- Firma col dito con **Disegna**, oppure prendi la foto della firma con **Immagine…** (+ **Sfondo trasparente**).
- Sposta la firma con un dito, **ridimensionala con due dita** (pinch) o col pallino blu.
- La barra in alto scorre di lato; **Scarica PDF** è sempre in basso a destra.
- Su telefono `Ctrl+V` non c'è: usa Disegna o Immagine.

> Nota: la firma inserita è un'immagine sul documento (firma "grafica"), non una firma digitale con certificato (PAdES/CAdES).

## Pubblicazione su GitHub Pages

1. Su GitHub apri il repository → **Settings** → **Pages**.
2. In *Build and deployment* scegli **Source: Deploy from a branch**, branch **main**, cartella **/ (root)**, poi **Save**.
3. Dopo un minuto l'app è su `https://<utente>.github.io/pdfManager/`.

Non serve nessuna build: sono file statici.

## Uso in locale

Serve un piccolo server (il worker di pdf.js non si carica da `file://`):

```bash
python3 -m http.server 8000
```

poi apri <http://localhost:8000>.

## Librerie incluse (`vendor/`)

- [pdf.js](https://github.com/mozilla/pdf.js) 3.11.174 – Apache License 2.0
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 – MIT License
