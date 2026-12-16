/* =========================================================
   EVER Routing System - Base de tarifas consolidada
   Fallback for the Mobilidade screen: when the Google Routes API
   finds a bus LINE for a leg but no fare for it (common outside
   major capitals), this looks the fare up in a support spreadsheet
   mapping ~400 Brazilian cities to their own bus lines and fares
   (Linhas_e_Tarifas_Consolidado.xlsx).

   The spreadsheet itself is NOT parsed here, or anywhere in the
   browser: js/tarifas-consolidado-data.js (loaded as a plain
   <script>, just like this file) ships three lookup tables already
   pre-computed from it — TARIFAS_CONSOLIDADO_BY_LINE,
   TARIFAS_CONSOLIDADO_CITY_MODE and TARIFAS_CONSOLIDADO_CITY_FREE,
   built by scripts/build-tarifas-consolidado.py. Reading the
   spreadsheet via fetch() at runtime was tried first and dropped:
   Chromium browsers block fetch() of a local file from a local
   (file://) page with a CORS error, so it silently never found
   anything whenever the app was opened that way instead of through
   a web server. A <script> tag has no such restriction.

   Lookup order, by UF + Cidade:
   1. Is the WHOLE city flagged fare-free (TARIFAS_CONSOLIDADO_CITY_FREE
      — every fare the spreadsheet records for it is 0, genuinely, not
      a blank cell)? If so, the fare is 0, full stop — reported as
      "gratuidade-cidade" so it reads as a known free fare, not a
      missing value.
   2. Otherwise, the exact Linha (route number/code) Google returned,
      matched against the spreadsheet's own "Linha" column for that
      city.
   3. If that line isn't in the spreadsheet (or Google returned no
      recognizable line), the city's own MODE fare — the value that
      repeats most often among every PAID line the spreadsheet lists
      for it (an isolated 0 among otherwise-paid lines is treated as a
      blank cell, not a real fare, and excluded — see
      build-tarifas-consolidado.py), not the mean. A handful of
      outlier lines (an express or intercity route charging well
      above the norm) used to drag an average away from what most
      riders actually pay; the fare most lines agree on is a more
      faithful stand-in for "the real fare" than an average that can
      land on a number no single line actually charges. Still an
      estimate, which is why callers must flag it rather than present
      it as a real, queried fare (see fareSource in js/mobilidade.js).
   ========================================================= */

/** Strips accents and normalizes case/spacing so "São Paulo" / "Sao Paulo" and similar variations key the same. */
function normalizeTarifaKey(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function buildTarifaCityKey(uf, cidade) {
  return normalizeTarifaKey(uf) + "|" + normalizeTarifaKey(cidade);
}

/**
 * The pre-built tables (js/tarifas-consolidado-data.js) are already in
 * memory the moment this file runs — there is nothing to fetch or parse
 * — but this stays a function returning a Promise so call sites (and
 * the batch-calculation flow in js/mobilidade.js) don't need to care
 * whether loading is sync or async.
 */
function loadTarifasConsolidadas() {
  var hasData = typeof TARIFAS_CONSOLIDADO_BY_LINE !== "undefined" && typeof TARIFAS_CONSOLIDADO_CITY_MODE !== "undefined";
  return Promise.resolve({
    byLineKey: hasData ? TARIFAS_CONSOLIDADO_BY_LINE : {},
    cityMode: hasData ? TARIFAS_CONSOLIDADO_CITY_MODE : {},
    cityFree: hasData && typeof TARIFAS_CONSOLIDADO_CITY_FREE !== "undefined" ? TARIFAS_CONSOLIDADO_CITY_FREE : {},
    loaded: hasData
  });
}

/**
 * Looks up a fallback fare for a leg Google priced as unavailable. A leg
 * can involve more than one transport (e.g. a bus, then a transfer to a
 * second bus) — `lines` carries one entry per DISTINCT transport Google's
 * own route actually used (see extractTransitLines), and the fallback
 * fare has to reflect ALL of them added together, not just one: 2 buses
 * means 2 fares charged, not 1. So every entry in `lines` is looked up
 * and summed on its own — its own fare from the spreadsheet's per-city
 * line table when that exact line is listed there, or the city's MODE
 * fare (the most common fare value among every line the spreadsheet
 * lists for it) for whichever ones aren't. `lines` being empty (no line
 * identified at all) falls back to a single city-mode fare, same as
 * before — there's no transport count to go by, so 1 is the only
 * reasonable assumption.
 *
 * `source` reports "linha" only when EVERY transport resolved to its own
 * listed line fare; if even one of them had to fall back to the city
 * mode, the whole total is flagged "moda-cidade" — it's no longer a
 * fully precise, line-by-line figure once any part of it is an estimate.
 * A city flagged entirely fare-free (TARIFAS_CONSOLIDADO_CITY_FREE) short-
 * circuits all of this: the fare is 0 regardless of how many transports
 * are involved, reported as "gratuidade-cidade" so it reads as a known
 * free fare rather than a missing or zeroed-out value.
 *
 * Returns null when the tables failed to load, the leg has no UF/Cidade
 * to key on, or the city isn't in the spreadsheet at all (no per-line
 * fare AND no city mode to fall back on for any transport) — never a
 * guess outside what the data actually covers.
 */
function lookupTarifaFallback(tarifasIndex, uf, cidade, lines) {
  if (!tarifasIndex || !tarifasIndex.loaded || !isFilled(uf) || !isFilled(cidade)) {
    return null;
  }

  var cityKey = buildTarifaCityKey(uf, cidade);

  if (tarifasIndex.cityFree && tarifasIndex.cityFree[cityKey]) {
    return { value: 0, source: "gratuidade-cidade" };
  }

  var cityMode = tarifasIndex.cityMode[cityKey];

  if (lines.length === 0) {
    return isFilled(cityMode) ? { value: cityMode, source: "moda-cidade" } : null;
  }

  var total = 0;
  var matchedAny = false;
  var usedMode = false;

  for (var i = 0; i < lines.length; i++) {
    var lineKey = cityKey + "|" + normalizeTarifaKey(lines[i].label);
    var lineValue = tarifasIndex.byLineKey[lineKey];

    if (isFilled(lineValue)) {
      total += lineValue;
      matchedAny = true;
    } else if (isFilled(cityMode)) {
      total += cityMode;
      usedMode = true;
      matchedAny = true;
    }
    // Neither this line's own fare nor a city mode exists: this one
    // transport contributes nothing, since there's nothing to go by —
    // not even a guess, per this function's own rule.
  }

  if (!matchedAny) {
    return null;
  }

  return { value: total, source: usedMode ? "moda-cidade" : "linha" };
}
