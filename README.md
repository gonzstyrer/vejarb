# vejarb2 — Vejarbejde & Busruter

Web-app til at uploade eller indsætte (`Ctrl+V`) en dansk skilteplan (PDF eller billede), aflæse spærringen med Gemini Vision eller M365 Copilot, godkende den røde strækning på kortet og tjekke alle berørte busruter og rutevarianter (inkl. skolebusser og telebusser) via Rejseplanen.

## Funktioner

- **PDF / billede / udklipsholder (`Ctrl+V`):** Renderer PDF'er i høj opløsning, beskærer tomme ydermarginer og laver automatisk nærbillede omkring røde O45-/C21-skilte.
- **Én fælles AI-genkendelse ([shared-ai.js](shared-ai.js)):** Samme enkle, generelle skilte-prompt og Gemini-kald bruges både på GitHub Pages og ved lokal serverkørsel — og fejl i OpenStreetMap-kortfinjusteringen vises tydeligt i brugerfladen.
- **Kortbekræftelse før rutetjek:** Efter AI-aflæsning godkender eller justerer brugeren den røde strækning på kortet i Trin 2, inden rutetjekket køres.
- **Fuld rutekontrol mod Rejseplanen ([shared-routes.js](shared-routes.js)):** Tjekker op til 20 stoppesteder sorteret langs selve spærringen og henter flere rutevarianter pr. linje/retning (inkl. morgen- og eftermiddags-skolebusser).
- **Sikker lokal server ([server.js](server.js)):** Binder kun til `127.0.0.1`, udleverer udelukkende en eksplicit whitelist af frontend-filer (aldrig `.env` eller kildefiler) og escaper al tekst i browseren mod XSS.

## Kør lokalt & test

Kræver Node.js 18+:

```bash
npm start
```

Åbn derefter `http://127.0.0.1:3001`.

### Testsæt

- Hurtige sikkerheds-, prompt- og geometritests (offline):
  ```bash
  npm test
  ```
- Fuld live-verifikation mod Rejseplanen på casene i `tests/cases.json`:
  ```bash
  npm run test:live
  ```
