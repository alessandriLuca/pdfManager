# PDF Manager

Web app statica per **compilare e firmare PDF** direttamente nel browser.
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

### Scorciatoie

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
