# PDF Manager

Web app statica per **compilare, firmare, unire, comprimere e convertire PDF** direttamente nel browser.
Il PDF non viene mai caricato su un server: tutto avviene sul tuo dispositivo.

👉 **https://alessandriluca.github.io/pdfManager/**

## Cosa fa

- **Campi modulo**: se il PDF ha campi compilabili (testo, caselle, scelte) li compili direttamente.
- **Testo, spunte ✓, croci ✗ e data di oggi**: scegli lo strumento e clicca sulla pagina. Spunte e croci restano attive per metterne quante vuoi (Esc per finire).
- **Firma con Ctrl+V**: copia l'immagine della firma e premi `Ctrl+V` (`⌘+V` su Mac). Trascinala, ridimensionala col pallino o con due dita.
  - **Trasparente** toglie lo sfondo bianco da foto e scansioni.
  - **★ Salva** la mette in **Le mie firme** (puoi salvarne più di una, restano in questo browser).
  - Oppure **disegnala** (con penna a pressione simulata e tre colori d'inchiostro) o **caricala** da file.
- **Barra contestuale** sopra l'elemento selezionato: colore, dimensione, duplica, **copia su tutte le pagine**, elimina.
- **Annulla / Ripeti** illimitati, **miniature** delle pagine, zoom con `Ctrl`+rotellina, **tema chiaro/scuro**.
- **Scarica PDF**: dal menu accanto scegli il nome del file e se **appiattire** i campi (testo fisso non modificabile).
- Funziona anche da **smartphone**: barra compatta, pulsanti grandi, pinch per ridimensionare.
- Le pagine vengono disegnate solo quando servono: va liscio anche con PDF lunghi.

## Unisci e organizza (`#unisci`)

- Aggiungi **più PDF e foto** (anche dal telefono: l'orientamento delle foto viene corretto).
- Vedi tutte le pagine in griglia: **trascinale** per riordinarle (col dito dalla maniglia ⠿), **ruotale**, **duplicale**, **eliminale**.
- Seleziona pagine (clic, Shift+clic, Ctrl+A) per ruotarle, eliminarle o **estrarle** in un nuovo PDF.
- Scarica un unico PDF, oppure **uno ZIP con ogni pagina separata**, o manda il risultato a Firma / Comprimi.
- Le foto diventano pagine A4 orientate come la foto.

## Comprimi (`#comprimi`)

Tre livelli, tutto sul tuo dispositivo:

| Livello | Cosa fa | Testo |
|---|---|---|
| **Leggera** | riorganizza il file e toglie i metadati | intatto |
| **Consigliata** | ricomprime le immagini in JPEG più leggeri (max 1700 px) | intatto e selezionabile |
| **Forte** | ogni pagina diventa un'immagine a 110 dpi (ideale per scansioni) | diventa immagine |

Se il risultato non è più leggero dell'originale viene tenuto l'originale. Più file insieme si scaricano anche in un unico ZIP.

## Converti (`#converti`)

- **Immagini → PDF**: scegli formato pagina (A4, Lettera o *come la foto*), margine (nessuno, piccolo, grande) e orientamento (automatico, verticale, orizzontale). Le foto si aprono in Unisci per riordinarle e scaricare il PDF; le stesse opzioni sono anche lì, nel pulsante **Pagine foto**.
- **PDF → Immagini**: ogni pagina in **JPG o PNG** a 72, 150 o 300 dpi. Anteprime cliccabili per scaricare una singola pagina, oppure tutte in uno ZIP.
- Le scelte restano salvate nel browser.

## Scorciatoie in Firma

| Tasto | Azione |
|---|---|
| `T` `V` `X` `D` | testo, spunta, croce, data |
| `Ctrl+V` | incolla firma o testo |
| `Ctrl+Z` / `Ctrl+Y` | annulla / ripeti |
| `Ctrl+D` | duplica |
| frecce (`Shift` = ×10) | sposta l'elemento |
| `Canc` | elimina |
| `Ctrl` `+` / `−` / `0` | zoom / adatta |
| `Ctrl+S` | scarica |

> Nota: la firma inserita è un'immagine sul documento (firma "grafica"), non una firma digitale con certificato (PAdES/CAdES).

## Pubblicazione su GitHub Pages

Settings → Pages → *Deploy from a branch* → **main** / **(root)** → Save. Nessuna build: sono file statici.

## Uso in locale

```bash
python3 -m http.server 8000
```

poi apri <http://localhost:8000> (il worker di pdf.js non si carica da `file://`).

## Librerie incluse (`vendor/`)

- [pdf.js](https://github.com/mozilla/pdf.js) 3.11.174 – Apache License 2.0
- [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 – MIT License
