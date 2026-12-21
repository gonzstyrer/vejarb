# vejarb — Vejarbejde & Busruter

Web-app til at trække en skilteplan (PDF eller billede) ind og automatisk tjekke, hvilke busruter (inkl. skolebusser og lokal-/telebusser) der påvirkes af vejarbejdet via Rejseplanen.

## Funktioner

- **Drag & drop af skilteplan (PDF / billede):** Renderer PDF i browseren og udtrækker automatisk indlejrede GPS-koordinater (fx fra `skilteplanen.dk`).
- **Valgfri AI-aflæsning (Gemini Vision):** Indtast en Gemini API-nøgle i **Indstillinger** (eller i `.env` som `GEMINI_API_KEY`) for automatisk at aflæse spærret vej, strækning og omkørsel fra billeder/PDF.
- **Dansk adressesøgning & interaktivt kort:** Søg adresser via DAWA og tegn den præcise spærrede strækning (rød) og evt. omkørsel (gul) direkte på Leaflet-kortet.
- **Fuld rutekontrol mod Rejseplanen (HAFAS):**
  - Finder stoppesteder i nærheden (`LocGeoPos`)
  - Henter afgange for både skoledage og weekend (`StationBoard`)
  - Henter den faktiske rutegeometri (`JourneyDetails` med polylinjer) og klassificerer ruter i **Direkte berørt**, **Indirekte / nærhed** og **Ikke berørt**.
- **Virker både lokalt og på GitHub Pages.**

## Kør lokalt

Kræver kun Node.js 18+:

```bash
npm start
```

Åbn derefter `http://localhost:3001`.
