/* =========================================================
   EVER Routing System - Mobilidade page logic
   Picks a client, study, UF and modal, then calculates — in one
   batch — every routed day (Segunda a Sábado, from Roteirização in
   js/routing.js) of either a single sector or every sector matching
   the UF/Modal filter. Each day is shown as a full door-to-door
   itinerary: Casa -> primeira loja, then every leg between consecutive
   stops (from Roteirização), then a última loja -> Casa leg — each one
   its OWN row (never extra side-by-side columns), reusing the same
   Linhas/Valor da passagem/Tempo columns as any other leg. For each
   leg it calls the Google Maps Routes API (transit mode) to find out
   which bus/metro lines and transfers are needed, plus the one-way
   fare for that single trip (a weekly total, opened up per day, never
   collapsed into a monthly estimate), and lets the result be exported
   to Excel with that same row-per-leg shape.

   NOTE ON THE API KEY: this app has no backend, so the key below
   is necessarily shipped to the browser. It MUST be restricted in
   Google Cloud Console (HTTP referrer + "Routes API" only) so it
   can't be reused elsewhere if someone reads this file.
   ========================================================= */

var GOOGLE_ROUTES_API_KEY = "AIzaSyA3YyfKi_OdglD2_7wWN-2ZK5b2xVuUK4c";
var GOOGLE_ROUTES_ENDPOINT = "https://routes.googleapis.com/directions/v2:computeRoutes";
var GOOGLE_ROUTES_TRANSIT_FIELD_MASK =
  "routes.duration,routes.distanceMeters,routes.travelAdvisory.transitFare,routes.legs.steps.transitDetails,routes.legs.steps.travelMode";
var GOOGLE_ROUTES_TWO_WHEELER_FIELD_MASK = "routes.duration,routes.distanceMeters";

var VEHICLE_ICONS = {
  BUS: "🚌",
  INTERCITY_BUS: "🚌",
  TROLLEYBUS: "🚌",
  SHARE_TAXI: "🚕",
  SUBWAY: "🚇",
  METRO_RAIL: "🚇",
  LIGHT_RAIL: "🚊",
  TRAM: "🚊",
  RAIL: "🚆",
  COMMUTER_TRAIN: "🚆",
  HEAVY_RAIL: "🚆",
  HIGH_SPEED_TRAIN: "🚄",
  LONG_DISTANCE_TRAIN: "🚄",
  FERRY: "⛴️",
  CABLE_CAR: "🚡",
  GONDOLA_LIFT: "🚡",
  FUNICULAR: "🚞",
  MONORAIL: "🚝"
};

var allStudies = [];
var currentStudy = null;
var allResults = []; // flat list, one entry per store-per-routed-day, across every sector calculated

document.addEventListener("DOMContentLoaded", function () {
  getAllStudies()
    .then(function (studies) {
      allStudies = studies;
      populateClientPicker();
    })
    .catch(function (error) {
      console.error("Error loading studies:", error);
    });

  document.getElementById("mob-cliente-picker").addEventListener("change", function (event) {
    populateStudyPicker(event.target.value);
    currentStudy = null;
    showScopeEmpty();
    updateEmptyStateMessage();
  });

  document.getElementById("mob-study-picker").addEventListener("change", function (event) {
    var id = Number(event.target.value);
    if (isNaN(id)) {
      currentStudy = null;
      showScopeEmpty();
      updateEmptyStateMessage();
      return;
    }
    loadStudy(id);
  });

  document.getElementById("mob-uf-filter").addEventListener("change", populateSetorScopeSelect);
  document.getElementById("mob-modal-filter").addEventListener("change", populateSetorScopeSelect);
  document.getElementById("mob-setor-scope").addEventListener("change", clearResults);
  document.getElementById("mob-cross-day-filter").addEventListener("change", clearResults);

  document.getElementById("mob-calcular-btn").addEventListener("click", runCalcularMobilidade);
  document.getElementById("mob-view-setor-filter").addEventListener("change", function () {
    renderResultsTable();
    renderStatCards();
  });
  document.getElementById("mob-view-dia-filter").addEventListener("change", function () {
    renderResultsTable();
    renderStatCards();
  });
  document.getElementById("mob-limpar-filtros-btn").addEventListener("click", function () {
    document.getElementById("mob-view-setor-filter").value = "";
    document.getElementById("mob-view-dia-filter").value = "";
    renderResultsTable();
    renderStatCards();
  });

  document.getElementById("mob-exportar-btn").addEventListener("click", runExportarClick);
});

/* ---------- Pickers (Cliente / Estudo) ---------- */

function populateClientPicker() {
  var select = document.getElementById("mob-cliente-picker");
  var seen = {};
  allStudies.forEach(function (study) {
    seen[study.client] = true;
  });
  var clients = Object.keys(seen).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  select.innerHTML =
    '<option value="">Selecione...</option>' +
    clients.map(function (client) {
      return '<option value="' + escapeHtml(client) + '">' + escapeHtml(client) + "</option>";
    }).join("");
}

function populateStudyPicker(client) {
  var select = document.getElementById("mob-study-picker");

  if (!client) {
    select.innerHTML = '<option value="">Selecione um cliente primeiro</option>';
    return;
  }

  var studiesForClient = allStudies.filter(function (study) {
    return study.client === client;
  });

  if (studiesForClient.length === 0) {
    select.innerHTML = '<option value="">Nenhum estudo para esse cliente</option>';
    return;
  }

  select.innerHTML =
    '<option value="">Selecione...</option>' +
    studiesForClient.map(function (study) {
      return '<option value="' + study.id + '">' + escapeHtml(study.studyName + " (" + study.type + ")") + "</option>";
    }).join("");
}

/* ---------- Study load + UF/Modal/Setor scope ---------- */

function loadStudy(id) {
  var listed = allStudies.filter(function (s) { return s.id === id; })[0];
  if (!listed) {
    currentStudy = null;
    showScopeEmpty();
    updateEmptyStateMessage();
    return;
  }

  /* A lista traz só o resumo dos estudos; as lojas e setores vêm do banco sob demanda. */
  getStudyById(id)
    .then(function (study) {
      if (!study) {
        currentStudy = null;
        showScopeEmpty();
        updateEmptyStateMessage();
        return;
      }

      currentStudy = study;
      populateUfFilter();
      populateSetorScopeSelect();
      updateEmptyStateMessage();
    })
    .catch(function (error) {
      console.error("Error loading study:", error);
    });
}

/**
 * `#mob-empty` normally just says "pick a client/study/UF/modal" — but
 * once a study IS selected and still ends up with nothing to calculate
 * (no UF options, "Nenhum setor roteirizado..." in the Setor picker),
 * that generic message is actively misleading: the user DID pick
 * everything, there's just nothing routed+attended to show. Swapped for
 * a concrete diagnostic instead, pointing at the 2 most common causes
 * (every sector failing the minimum-workload check during Setorização,
 * or a blank UF column) and how to tell them apart from the Mapa's own
 * Resumo table, since this screen alone can't distinguish them.
 */
function updateEmptyStateMessage() {
  var el = document.getElementById("mob-empty");
  if (currentStudy && getRoutedAttendedSectors(currentStudy).length === 0) {
    el.textContent =
      "Nenhum setor atendido e roteirizado foi encontrado neste estudo. Abra o Mapa → Resumo e confira: " +
      "(1) o KPI \"Atendidos\" — se mostrar 0 setores, a Frequência/Tempo Visita/Deslocamento das lojas " +
      "pode estar em branco ou zerada, e nenhum setor atinge a carga horária mínima configurada em " +
      "Setorização; (2) se Atendidos for maior que 0, confira a coluna UF da tabela — célula vazia tira o " +
      "setor do filtro de UF aqui; (3) se você já rodou \"Roteirizar\" depois de Setorizar (sem isso, nenhum " +
      "setor aparece aqui mesmo que esteja Atendido).";
  } else {
    el.textContent = "Selecione cliente, estudo, UF e modal para habilitar o cálculo.";
  }
}

function getRoutedAttendedSectors(study) {
  var routedNumbers = {};
  getRoutedSectorNumbers(study).forEach(function (number) {
    routedNumbers[number] = true;
  });

  return (study.sectors || []).filter(function (sector) {
    return sector.attended && routedNumbers[sector.number];
  });
}

function populateUfFilter() {
  var select = document.getElementById("mob-uf-filter");
  var sectors = getRoutedAttendedSectors(currentStudy);

  var seen = {};
  sectors.forEach(function (sector) {
    if (isFilled(sector.uf)) {
      seen[sector.uf] = true;
    }
  });
  var ufs = Object.keys(seen).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  select.innerHTML =
    '<option value="">Todas</option>' +
    ufs.map(function (uf) {
      return '<option value="' + escapeHtml(uf) + '">' + escapeHtml(uf) + "</option>";
    }).join("");
}

/** Sectors matching the current UF/Modal filter (ignores the Setor scope picker itself). */
function getFilteredSectors() {
  if (!currentStudy) {
    return [];
  }

  var ufValue = document.getElementById("mob-uf-filter").value;
  var modalValue = document.getElementById("mob-modal-filter").value;

  return getRoutedAttendedSectors(currentStudy).filter(function (sector) {
    var matchesUf = !ufValue || sector.uf === ufValue;
    var matchesModal = !modalValue || sector.modal === modalValue;
    return matchesUf && matchesModal;
  }).sort(function (a, b) {
    return a.number - b.number;
  });
}

function populateSetorScopeSelect() {
  var select = document.getElementById("mob-setor-scope");

  if (!currentStudy) {
    select.innerHTML = '<option value="">Selecione um estudo primeiro</option>';
    showScopeEmpty();
    return;
  }

  var sectors = getFilteredSectors();

  if (sectors.length === 0) {
    select.innerHTML = '<option value="">Nenhum setor roteirizado para esse filtro</option>';
    showScopeEmpty();
    return;
  }

  select.innerHTML =
    '<option value="">Todos os setores (' + sectors.length + ')</option>' +
    sectors.map(function (sector) {
      return (
        '<option value="' + sector.number + '">' +
        "Setor " + escapeHtml(sector.label) + " · " + escapeHtml(sector.uf || "—") + " · " + escapeHtml(sector.modal || "—") +
        "</option>"
      );
    }).join("");

  showScopePanel();
}

/** Sectors actually targeted by a click on "Calcular": the Setor scope picker narrows getFilteredSectors() to one, if chosen. */
function getTargetSectors() {
  var sectors = getFilteredSectors();
  var setorValue = document.getElementById("mob-setor-scope").value;

  if (!setorValue) {
    return sectors;
  }

  var num = Number(setorValue);
  return sectors.filter(function (sector) {
    return sector.number === num;
  });
}

/* ---------- Scope panel visibility ---------- */

function showScopeEmpty() {
  document.getElementById("mob-empty").hidden = false;
  document.getElementById("mob-scope-panel").hidden = true;
  clearResults();
}

function showScopePanel() {
  document.getElementById("mob-empty").hidden = true;
  document.getElementById("mob-scope-panel").hidden = false;
  hideAlert();
  clearResults();
}

function clearResults() {
  allResults = [];
  document.getElementById("mob-results").hidden = true;
  document.getElementById("mob-route-table").innerHTML = "";
  document.getElementById("mob-stat-grid").innerHTML = "";
}

/* ---------- Google Routes API (transit for VT, drive for Motorizado) ---------- */

function isMotorizado(sector) {
  return sector.modal === "Motorizado";
}

/**
 * Picks TRANSIT (VT) or TWO_WHEELER/moto (Motorizado) depending on the
 * sector's own modal. `departureTime` (an ISO 8601 timestamp, only
 * meaningful for TRANSIT) simulates a realistic time of day for the
 * bus/metro lines and travel time Google Routes returns — buses run on
 * a schedule, so querying "right now" (the default when this argument
 * is omitted) gives inconsistent results depending only on when the
 * button happened to be clicked.
 */
function computeLegForSector(sector, originRow, destRow, departureTime, kmRate) {
  return isMotorizado(sector) ? computeTwoWheelerLeg(originRow, destRow, kmRate) : computeTransitLeg(originRow, destRow, departureTime);
}

/**
 * A leg under 1 km is treated as walking distance: its fare is forced to
 * 0 (`fareSource: "distancia-curta"`), overriding even a real Google-
 * priced fare, and the consolidated-file fallback below is skipped
 * entirely for it — nobody pays a bus fare for a trip that short.
 *
 * Otherwise, Google is tried first for the fare. Whenever it comes back
 * WITHOUT one — whether it found a real bus LINE but no fare for it (common outside
 * major capitals), or couldn't compute a transit route/line at all for
 * that pair of points (just as common once a city's own municipal buses
 * aren't in Google's transit coverage) — Linhas_e_Tarifas_Consolidado.xlsx
 * is consulted as a fallback: first for that exact line in that city, if
 * Google did identify one; then, failing that (including when no line
 * was identified at all), the city's own MODE fare — the value that
 * repeats most often among every line it lists (see
 * js/tarifas-consolidado.js), not the mean, since the most common fare
 * is a more faithful stand-in for "the real fare" than an average a few
 * outlier lines can drag away from what most riders actually pay — a
 * city-level estimate is still better than nothing when there's no line
 * to match against. Either fallback is stamped onto `fareSource`
 * ("linha" / "moda-cidade") so callers can flag it as an estimate rather
 * than a real, Google-priced fare. Matching ignores whether the spreadsheet stored a
 * line number as text or as a number — both are coerced to the same
 * normalized text before comparing (see normalizeTarifaKey). A genuine
 * fetch/network failure (the .catch() below) is left alone — that is a
 * technical failure, not Google "answering" without data, so it is not
 * papered over with an estimate. `originRow`/`destRow` can be a
 * synthetic home coordinate (no UF/CIDADE) on an ida/volta leg —
 * whichever side is an actual store supplies the city to look up.
 */
function computeTransitLeg(originRow, destRow, departureTime) {
  var uf = originRow.UF || destRow.UF;
  var cidade = originRow.CIDADE || destRow.CIDADE;

  /* A memória (js/trechos-memoria.js) guarda só o resultado BRUTO do Google;
     trecho curto e tarifa de reserva são aplicados sempre, depois. */
  return withTrechoMemoria("TRANSIT", originRow, destRow, departureTime, function () {
    return fetchTransitFromGoogle(originRow, destRow, departureTime);
  }).then(function (rawLeg) {
    return finalizeTransitLeg(rawLeg, uf, cidade);
  });
}

/** Chamada paga ao Google Routes (TRANSIT). Devolve o trecho "cru"; nunca rejeita (falhas viram `error`). */
function fetchTransitFromGoogle(originRow, destRow, departureTime) {
  var body = {
    origin: { location: { latLng: { latitude: originRow.LATITUDE, longitude: originRow.LONGITUDE } } },
    destination: { location: { latLng: { latitude: destRow.LATITUDE, longitude: destRow.LONGITUDE } } },
    travelMode: "TRANSIT",
    languageCode: "pt-BR",
    units: "METRIC"
  };
  if (departureTime) {
    body.departureTime = departureTime;
  }

  return fetch(GOOGLE_ROUTES_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_ROUTES_API_KEY,
      "X-Goog-FieldMask": GOOGLE_ROUTES_TRANSIT_FIELD_MASK
    },
    body: JSON.stringify(body)
  })
    .then(function (response) {
      return response.json().then(function (data) {
        return { ok: response.ok, data: data };
      });
    })
    .then(function (result) {
      if (!result.ok || !result.data.routes || result.data.routes.length === 0) {
        var message =
          (result.data && result.data.error && result.data.error.message) ||
          "Nenhuma rota de transporte público encontrada.";
        if (!result.ok) {
          noteGoogleRefusal(message);
        }
        return { mode: "TRANSIT", lines: [], fareValue: null, fareCurrency: null, fareSource: null, durationMin: null, distanceKm: null, error: message };
      }

      var route = result.data.routes[0];
      var fare = extractFare(route);

      return {
        mode: "TRANSIT",
        lines: extractTransitLines(route),
        fareValue: fare ? fare.value : null,
        fareCurrency: fare ? fare.currency : null,
        fareSource: fare ? "google" : null,
        durationMin: isFilled(route.duration) ? Math.round(parseInt(route.duration, 10) / 60) : null,
        distanceKm: isFilled(route.distanceMeters) ? Math.round(route.distanceMeters / 100) / 10 : null,
        error: null
      };
    })
    .catch(function (error) {
      console.error("Google Routes API error (TRANSIT):", error);
      return {
        mode: "TRANSIT",
        lines: [],
        fareValue: null,
        fareCurrency: null,
        fareSource: null,
        durationMin: null,
        distanceKm: null,
        error: "Falha ao consultar a API do Google Routes."
      };
    });
}

/** Regras locais sobre o trecho cru: trecho curto sem tarifa e tarifa de reserva (planilha consolidada). */
function finalizeTransitLeg(rawLeg, uf, cidade) {
  var leg = Object.assign({}, rawLeg);

  // A leg under 1 km is walking distance — no fare applies, regardless
  // of what Google (or the consolidated fallback below) would
  // otherwise say, and overrides even a real Google-priced fare.
  if (leg.distanceKm !== null && leg.distanceKm < 1) {
    leg.fareValue = 0;
    leg.fareCurrency = "BRL";
    leg.fareSource = "distancia-curta";
    leg.error = null;
  }

  if (leg.fareValue !== null) {
    return Promise.resolve(leg);
  }

  return loadTarifasConsolidadas().then(function (tarifasIndex) {
    var fallback = lookupTarifaFallback(tarifasIndex, uf, cidade, leg.lines);
    if (fallback) {
      leg.fareValue = fallback.value;
      leg.fareCurrency = "BRL";
      leg.fareSource = fallback.source;
      // A fallback fare means this leg isn't "failed" any more — it
      // has a usable (flagged) value, just not one Google itself
      // priced. Clearing `error` keeps finishCalculo's failedLegs
      // count (and its "ficam sem linhas/custo" alert) honest: that
      // message is for legs with NO usable fare at all.
      leg.error = null;
    }
    return leg;
  });
}

/** Motorizado (KM) sectors: no transit lines/fare, just motorcycle distance and time between the two points. */
/**
 * `kmRate` (R$ por km, from the "R$ por KM (Motorizado)" field) is the
 * estimated reimbursement cost for a Motorizado leg (own vehicle, "Hunter"
 * profile) — the one thing this leg never computed before, since it's
 * Google's distance alone that decides it, no fare API involved. Left
 * `null` (same "no value" meaning VT already uses) whenever the rate isn't
 * informed or the distance itself couldn't be resolved — never guessed.
 */
function computeTwoWheelerLeg(originRow, destRow, kmRate) {
  /* A memória guarda só tempo e distância; o R$/km é aplicado sempre, depois. */
  return withTrechoMemoria("TWO_WHEELER", originRow, destRow, null, function () {
    return fetchTwoWheelerFromGoogle(originRow, destRow);
  }).then(function (rawLeg) {
    return finalizeTwoWheelerLeg(rawLeg, kmRate);
  });
}

/** Chamada paga ao Google Routes (TWO_WHEELER). Devolve tempo e distância; nunca rejeita (falhas viram `error`). */
function fetchTwoWheelerFromGoogle(originRow, destRow) {
  var body = {
    origin: { location: { latLng: { latitude: originRow.LATITUDE, longitude: originRow.LONGITUDE } } },
    destination: { location: { latLng: { latitude: destRow.LATITUDE, longitude: destRow.LONGITUDE } } },
    travelMode: "TWO_WHEELER",
    languageCode: "pt-BR",
    units: "METRIC"
  };

  return fetch(GOOGLE_ROUTES_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_ROUTES_API_KEY,
      "X-Goog-FieldMask": GOOGLE_ROUTES_TWO_WHEELER_FIELD_MASK
    },
    body: JSON.stringify(body)
  })
    .then(function (response) {
      return response.json().then(function (data) {
        return { ok: response.ok, data: data };
      });
    })
    .then(function (result) {
      if (!result.ok || !result.data.routes || result.data.routes.length === 0) {
        var message =
          (result.data && result.data.error && result.data.error.message) ||
          "Nenhuma rota de moto encontrada.";
        if (!result.ok) {
          noteGoogleRefusal(message);
        }
        return { mode: "TWO_WHEELER", lines: [], durationMin: null, distanceKm: null, error: message };
      }

      var route = result.data.routes[0];
      return {
        mode: "TWO_WHEELER",
        lines: [],
        durationMin: isFilled(route.duration) ? Math.round(parseInt(route.duration, 10) / 60) : null,
        distanceKm: isFilled(route.distanceMeters) ? Math.round(route.distanceMeters / 100) / 10 : null,
        error: null
      };
    })
    .catch(function (error) {
      console.error("Google Routes API error (TWO_WHEELER):", error);
      return { mode: "TWO_WHEELER", lines: [], durationMin: null, distanceKm: null, error: "Falha ao consultar a API do Google Routes." };
    });
}

/** Custo estimado = distância × R$/km; fica `null` quando não há taxa ou distância (nunca é chutado). */
function finalizeTwoWheelerLeg(rawLeg, kmRate) {
  var distanceKm = rawLeg.distanceKm;
  var hasRate = isFilled(kmRate) && kmRate > 0;
  var fareValue = !rawLeg.error && hasRate && distanceKm !== null ? Math.round(distanceKm * kmRate * 100) / 100 : null;

  return {
    mode: "TWO_WHEELER",
    lines: [],
    fareValue: fareValue,
    fareCurrency: fareValue !== null ? "BRL" : null,
    fareSource: fareValue !== null ? "km-motorizado" : null,
    durationMin: rawLeg.durationMin,
    distanceKm: distanceKm,
    error: rawLeg.error
  };
}

function extractTransitLines(route) {
  var lines = [];
  var seen = {};

  (route.legs || []).forEach(function (leg) {
    (leg.steps || []).forEach(function (step) {
      if (step.travelMode !== "TRANSIT" || !step.transitDetails) {
        return;
      }
      var transitLine = step.transitDetails.transitLine || {};
      var vehicleType = (transitLine.vehicle && transitLine.vehicle.type) || "TRANSIT";
      var label = transitLine.nameShort || transitLine.name || vehicleType;
      var key = vehicleType + "|" + label;

      if (!seen[key]) {
        seen[key] = true;
        lines.push({ label: label, vehicle: vehicleType });
      }
    });
  });

  return lines;
}

function extractFare(route) {
  var fare = route.travelAdvisory && route.travelAdvisory.transitFare;
  if (!fare || (!isFilled(fare.units) && !isFilled(fare.nanos))) {
    return null;
  }
  var units = Number(fare.units || 0);
  var nanos = Number(fare.nanos || 0);
  return { value: units + nanos / 1e9, currency: fare.currencyCode || "BRL" };
}

/* ---------- Batch run: every routed day of every targeted sector ---------- */

/**
 * Finds the collaborator allocated (via Alocação de equipe, in
 * js/alocacao.js) to `sector`. Falls back to the study's geographically
 * closest collaborator with usable coordinates (distance from the
 * sector's store centroid) when the sector has no allocation yet, so
 * the ida/volta legs below still have a reasonable stand-in home
 * address to compute against. Returns null if the study has no
 * collaborators with coordinates, or the sector has no geolocated
 * stores to anchor the comparison.
 */
function findNearestColaborador(sector) {
  var employees = (currentStudy.employees || []).filter(function (employee) {
    return isFilled(employee.LATITUDE) && isFilled(employee.LONGITUDE);
  });
  if (employees.length === 0) {
    return null;
  }

  if (isFilled(sector.colaboradorId)) {
    var assigned = employees.filter(function (employee) { return employee.CODIGO === sector.colaboradorId; })[0];
    if (assigned) {
      return assigned;
    }
  }

  var sectorRows = currentStudy.rows.filter(function (row) {
    return row["SETOR SISTEMA"] === sector.number && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
  });
  if (sectorRows.length === 0) {
    return null;
  }

  var centroidLat = sectorRows.reduce(function (sum, row) { return sum + row.LATITUDE; }, 0) / sectorRows.length;
  var centroidLon = sectorRows.reduce(function (sum, row) { return sum + row.LONGITUDE; }, 0) / sectorRows.length;

  var nearest = null;
  var nearestDistance = Infinity;
  employees.forEach(function (employee) {
    var distance = haversineDistanceKm(centroidLat, centroidLon, employee.LATITUDE, employee.LONGITUDE);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = employee;
    }
  });

  return nearest;
}

/** Index of the FIRST row belonging to each day, within a (possibly multi-day) rowDays sequence. */
function computeFirstOfDayIndices(rowDays) {
  var indices = [];
  for (var i = 0; i < rowDays.length; i++) {
    if (i === 0 || rowDays[i] !== rowDays[i - 1]) {
      indices.push(i);
    }
  }
  return indices;
}

/** Index of the LAST row belonging to each day, within a (possibly multi-day) rowDays sequence. */
function computeLastOfDayIndices(rowDays) {
  var indices = [];
  for (var i = 0; i < rowDays.length; i++) {
    if (i === rowDays.length - 1 || rowDays[i] !== rowDays[i + 1]) {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * One job per sector (when considerCrossDay) or per (sector, routed
 * day) (when not) — the same store sequence "Ver rota no mapa" draws.
 * When considerCrossDay is true, every routed day's stores are
 * concatenated in day order into a single sequence, so the leg
 * between one day's last store and the next day's first store gets
 * computed too (rowDays keeps track of which day each position
 * actually belongs to, for display/order purposes). Either way, each
 * day's own first store is additionally queued for a "start" leg from
 * home, and its last store for a "home" leg back, to the sector's
 * allocated (or nearest) collaborator, if one was found.
 */
function buildJobPlan(sectors, considerCrossDay) {
  var jobs = [];

  sectors.forEach(function (sector) {
    var days = getRoutedDaysForSector(currentStudy, sector.number);
    var colaborador = findNearestColaborador(sector);

    if (considerCrossDay) {
      var weekRows = [];
      var rowDays = [];
      days.forEach(function (day) {
        getSectorDayRows(currentStudy, sector.number, day).forEach(function (row) {
          weekRows.push(row);
          rowDays.push(day);
        });
      });

      jobs.push({
        sector: sector,
        dayRows: weekRows,
        rowDays: rowDays,
        legs: new Array(Math.max(0, weekRows.length - 1)),
        colaborador: colaborador,
        startLegIndices: computeFirstOfDayIndices(rowDays),
        startLegs: {},
        homeLegIndices: computeLastOfDayIndices(rowDays),
        homeLegs: {}
      });
    } else {
      days.forEach(function (day) {
        var dayRows = getSectorDayRows(currentStudy, sector.number, day);
        var rowDays = dayRows.map(function () { return day; });

        jobs.push({
          sector: sector,
          dayRows: dayRows,
          rowDays: rowDays,
          legs: new Array(Math.max(0, dayRows.length - 1)),
          colaborador: colaborador,
          startLegIndices: computeFirstOfDayIndices(rowDays),
          startLegs: {},
          homeLegIndices: computeLastOfDayIndices(rowDays),
          homeLegs: {}
        });
      });
    }
  });

  return jobs;
}

/* ---------- Time-of-day simulation (VT legs only — a bus schedule depends on it, a motorcycle doesn't) ---------- */

var WORKDAY_START_HOUR = 6;
/* Used only to keep the simulated clock moving when Google Routes fails
   to return a duration for some leg — never shown to the user (the
   cell itself still displays "Indisponível" either way). */
var FALLBACK_LEG_MINUTES = 20;

var WEEKDAY_OFFSETS = { "Segunda": 0, "Terça": 1, "Quarta": 2, "Quinta": 3, "Sexta": 4, "Sábado": 5 };

/** The next upcoming Monday (00:00 local time) — the anchor a whole simulated work week is built from. */
function getNextMonday() {
  var now = new Date();
  var daysUntilMonday = (8 - now.getDay()) % 7 || 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilMonday);
}

/** 06:00 of the next upcoming occurrence of the given weekday — the simulated start of that day's route. */
function getWorkdayStart(dayName) {
  var monday = getNextMonday();
  var offset = WEEKDAY_OFFSETS[dayName] || 0;
  return new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset, WORKDAY_START_HOUR, 0, 0);
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

/** A store's own estimated attendance time (TEMPO VISITA, in hours), converted to minutes. */
function getVisitMinutes(row) {
  return (row["TEMPO VISITA"] || 0) * 60;
}

function legDurationOrFallback(leg) {
  return leg && leg.durationMin !== null ? leg.durationMin : FALLBACK_LEG_MINUTES;
}

function toIndexSet(indices) {
  var set = {};
  indices.forEach(function (index) {
    set[index] = true;
  });
  return set;
}

function runCalcularMobilidade() {
  if (!currentStudy) {
    return;
  }

  var sectors = getTargetSectors();
  if (sectors.length === 0) {
    showAlert("Nenhum setor roteirizado corresponde a esse filtro.", "error");
    return;
  }

  var considerCrossDay = document.getElementById("mob-cross-day-filter").value === "sim";
  var kmRate = parseFloat(String(document.getElementById("mob-km-rate").value || "").replace(",", ".")) || 0;
  var jobs = buildJobPlan(sectors, considerCrossDay);

  var totalLegs = jobs.reduce(function (sum, job) {
    var homeTripLegs = job.colaborador ? job.startLegIndices.length + job.homeLegIndices.length : 0;
    return sum + job.legs.length + homeTripLegs;
  }, 0);

  if (totalLegs === 0) {
    showAlert("Nenhum trecho para calcular: os setores selecionados não têm ao menos 2 lojas roteirizadas no mesmo dia, nem colaborador cadastrado para o trecho até a casa.", "error");
    return;
  }

  /* Antes de confirmar, consulta a memória para dizer quantas chamadas serão realmente pagas. */
  memResetStats();
  googleRefusals = { total: 0, message: "" };
  var calcButton = document.getElementById("mob-calcular-btn");
  calcButton.disabled = true;

  preloadMemoria(jobs).then(function (info) {
    calcButton.disabled = false;

    var confirmMessage = totalLegs + " trecho(s) de rota em " + sectors.length + " setor(es).\n\n";
    if (info.naMemoria === null) {
      confirmMessage += "Cada trecho que não estiver na memória é uma chamada faturável à API do Google Routes.";
    } else {
      confirmMessage +=
        info.distintos + " trecho(s) distintos:\n" +
        "• " + info.naMemoria + " já estão no banco (sem custo)\n" +
        "• " + info.aConsultar + " serão consultados na API paga do Google Routes";
    }
    if (!window.confirm(confirmMessage + "\n\nDeseja continuar?")) {
      return;
    }

  var btn = document.getElementById("mob-calcular-btn");
  var progress = document.getElementById("mob-progress");

  btn.disabled = true;
  progress.hidden = false;
  hideAlert();
  clearResults();

  var completed = 0;
  var startSets = jobs.map(function (job) { return toIndexSet(job.startLegIndices); });
  var homeSets = jobs.map(function (job) { return toIndexSet(job.homeLegIndices); });

  function processJob(jobIndex) {
    if (jobIndex >= jobs.length) {
      finishCalculo(jobs, totalLegs);
      showMemoriaSummary();
      btn.disabled = false;
      progress.hidden = true;
      return;
    }

    processIndex(jobIndex, 0, function () {
      processJob(jobIndex + 1);
    });
  }

  /**
   * Walks one job's stops in visiting order, threading a simulated
   * clock through them: a VT (TRANSIT) day starts at 06:00 — leaving
   * home if a collaborator was found for that leg, or assumed already
   * at the first stop otherwise — and every later departure is the
   * previous arrival plus that stop's own TEMPO VISITA, so each Google
   * Routes request reflects a real time of day instead of "right now"
   * (whenever the button happened to be clicked). Motorizado sectors
   * skip the clock entirely — time of day doesn't change a motorcycle
   * leg the way it changes bus schedules.
   */
  function processIndex(jobIndex, i, onJobDone) {
    var job = jobs[jobIndex];

    if (i >= job.dayRows.length) {
      onJobDone();
      return;
    }

    var isVT = !isMotorizado(job.sector);

    ensureClockForIndex(function () {
      var departFromI = job.clock;

      computeHomeLegIfNeeded(departFromI, function () {
        computeBetweenLegIfNeeded(departFromI, function () {
          processIndex(jobIndex, i + 1, onJobDone);
        });
      });
    });

    function ensureClockForIndex(done) {
      if (!startSets[jobIndex][i]) {
        done();
        return;
      }

      if (job.colaborador) {
        var departTime = isVT ? getWorkdayStart(job.rowDays[i]) : null;
        completed++;
        updateProgress("saída de casa");

        var homeOrigin = { LATITUDE: job.colaborador.LATITUDE, LONGITUDE: job.colaborador.LONGITUDE };
        computeLegForSector(job.sector, homeOrigin, job.dayRows[i], departTime ? departTime.toISOString() : undefined, kmRate).then(function (leg) {
          job.startLegs[i] = leg;
          if (isVT) {
            var arrival = addMinutes(departTime, legDurationOrFallback(leg));
            job.clock = addMinutes(arrival, getVisitMinutes(job.dayRows[i]));
          }
          done();
        });
      } else {
        if (isVT) {
          job.clock = addMinutes(getWorkdayStart(job.rowDays[i]), getVisitMinutes(job.dayRows[i]));
        }
        done();
      }
    }

    function computeHomeLegIfNeeded(departFromI, done) {
      if (!homeSets[jobIndex][i] || !job.colaborador) {
        done();
        return;
      }

      completed++;
      updateProgress("volta para casa");

      var homeDestination = { LATITUDE: job.colaborador.LATITUDE, LONGITUDE: job.colaborador.LONGITUDE };
      computeLegForSector(job.sector, job.dayRows[i], homeDestination, departFromI ? departFromI.toISOString() : undefined, kmRate).then(function (leg) {
        job.homeLegs[i] = leg;
        done();
      });
    }

    function computeBetweenLegIfNeeded(departFromI, done) {
      if (i >= job.legs.length) {
        done();
        return;
      }

      completed++;
      updateProgress(job.rowDays[i]);

      computeLegForSector(job.sector, job.dayRows[i], job.dayRows[i + 1], departFromI ? departFromI.toISOString() : undefined, kmRate).then(function (leg) {
        job.legs[i] = leg;
        if (isVT) {
          var arrival = addMinutes(departFromI, legDurationOrFallback(leg));
          job.clock = addMinutes(arrival, getVisitMinutes(job.dayRows[i + 1]));
        }
        done();
      });
    }

    function updateProgress(label) {
      progress.textContent =
        "Calculando trecho " + completed + " de " + totalLegs +
        " (Setor " + job.sector.label + " · " + label + ")...";
    }
  }

  processJob(0);
  }).catch(function (error) {
    calcButton.disabled = false;
    console.error("Erro ao calcular mobilidade:", error);
    showAlert("Não foi possível iniciar o cálculo: " + error.message, "error");
  });
}

/* Recusas do Google (chave, faturamento, cota...) não podem ficar escondidas atrás da tarifa estimada. */
var googleRefusals = { total: 0, message: "" };

function noteGoogleRefusal(message) {
  googleRefusals.total += 1;
  googleRefusals.message = message;
}

/** Mostra quantos trechos vieram do banco e quantos foram pagos ao Google. */
function showMemoriaSummary() {
  var box = document.getElementById("mob-mem-resumo");
  box.textContent = memSummaryText();
  box.hidden = false;

  if (googleRefusals.total > 0) {
    showAlert(
      "O Google recusou " + googleRefusals.total + " consulta(s): \"" + googleRefusals.message + "\". " +
      "Por isso não há linhas de ônibus nesses trechos, os valores são só estimativas da planilha de tarifas " +
      "e nada foi salvo na memória. Verifique a chave no Google Cloud Console.",
      "error"
    );
  }
}

function finishCalculo(jobs, legCount) {
  var results = [];
  var failedLegs = 0;
  var errorMessages = [];

  function collectErrors(legList) {
    legList.forEach(function (leg) {
      if (leg && leg.error) {
        failedLegs++;
        if (errorMessages.indexOf(leg.error) === -1) {
          errorMessages.push(leg.error);
        }
      }
    });
  }

  jobs.forEach(function (job) {
    collectErrors(job.legs);
    collectErrors(Object.keys(job.startLegs).map(function (key) { return job.startLegs[key]; }));
    collectErrors(Object.keys(job.homeLegs).map(function (key) { return job.homeLegs[key]; }));

    var storeResults = buildStoreResults(job.sector, job.dayRows, job.legs);
    var startIndexSet = {};
    job.startLegIndices.forEach(function (i) { startIndexSet[i] = true; });
    var homeIndexSet = {};
    job.homeLegIndices.forEach(function (i) { homeIndexSet[i] = true; });

    var orderCounters = {};

    storeResults.forEach(function (result, index) {
      var day = job.rowDays[index];

      if (job.colaborador && startIndexSet[index]) {
        results.push(buildHomeTripResult(job, index, day, "ida"));
      }

      orderCounters[day] = (orderCounters[day] || 0) + 1;
      results.push({
        row: result.row,
        setorNumber: job.sector.number,
        setorLabel: job.sector.label,
        setorModal: job.sector.modal,
        day: day,
        order: orderCounters[day],
        legLabel: null,
        mode: result.mode,
        lines: result.lines,
        fareValue: result.fareValue,
        fareSource: result.fareSource,
        vtDurationMin: result.vtDurationMin,
        distanceKm: result.distanceKm,
        durationMin: result.durationMin,
        hasAdjacentLeg: result.hasAdjacentLeg,
        colaboradorNome: job.colaborador ? job.colaborador["NOME COLABORADOR"] : null
      });

      if (job.colaborador && homeIndexSet[index]) {
        results.push(buildHomeTripResult(job, index, day, "volta"));
      }
    });
  });

  allResults = results;
  populateViewFilters();
  document.getElementById("mob-results").hidden = false;
  renderResultsTable();
  renderStatCards();

  if (failedLegs > 0) {
    // RESOURCE_EXHAUSTED/RATE_LIMIT_EXCEEDED means the Google Cloud
    // project's own daily quota for Routes API ran out — it recurs until
    // the quota is raised or the day rolls over, so it gets its own
    // specific, actionable message instead of the generic one below.
    var quotaExceeded = errorMessages.some(function (message) {
      return /quota|RESOURCE_EXHAUSTED|RATE_LIMIT/i.test(message);
    });

    if (quotaExceeded) {
      showAlert(
        "Cota diária da API do Google Routes esgotada: " + failedLegs + " de " + legCount + " trecho(s) não puderam ser calculados " +
        "(nem pelo Google, nem pela base de tarifas consolidada — a cidade desses trechos não está cadastrada nela). " +
        "A cota se renova automaticamente (normalmente em até 24h); para um limite maior, acesse o Google Cloud Console > APIs e Serviços > Routes API > Cotas e solicite um aumento.",
        "error"
      );
    } else {
      showAlert(
        failedLegs + " de " + legCount + " trecho(s) não puderam ser calculados pela API do Google Routes" +
        (errorMessages.length > 0 ? " (" + errorMessages[0] + ")" : "") + ". " +
        "As lojas afetadas ficam sem linhas/custo para o trecho correspondente.",
        "error"
      );
    }
  }
}

/**
 * Builds the "Saída de casa" (ida) or "Volta para casa" (volta) row for
 * one day, inserted right before the day's first store row or right
 * after its last one — a leg row like any other, reusing the exact
 * same Linhas/Valor da passagem/Tempo columns instead of a side column.
 */
function buildHomeTripResult(job, storeIndex, day, direction) {
  var isTwoWheeler = isMotorizado(job.sector);
  var leg = (direction === "ida" ? job.startLegs : job.homeLegs)[storeIndex];
  var store = job.dayRows[storeIndex];
  var storeName = store["NOME PDV"] || "Loja";
  var fields = buildLegResultFields(leg, isTwoWheeler);

  return {
    row: store,
    setorNumber: job.sector.number,
    setorLabel: job.sector.label,
    setorModal: job.sector.modal,
    day: day,
    order: direction === "ida" ? "Ida" : "Volta",
    legLabel: direction === "ida" ? "🏠 Casa → " + storeName : storeName + " → 🏠 Casa",
    mode: isTwoWheeler ? "TWO_WHEELER" : "TRANSIT",
    lines: fields.lines,
    fareValue: fields.fareValue,
    fareSource: fields.fareSource,
    vtDurationMin: fields.vtDurationMin,
    distanceKm: fields.distanceKm,
    durationMin: fields.durationMin,
    hasAdjacentLeg: Boolean(leg),
    colaboradorNome: job.colaborador["NOME COLABORADOR"]
  };
}

/* ---------- Per-store aggregation (within one sector+day sequence) ---------- */

function buildStoreResults(sector, dayRows, legs) {
  if (isMotorizado(sector)) {
    return buildTwoWheelerStoreResults(dayRows, legs);
  }
  return buildTransitStoreResults(dayRows, legs);
}

/**
 * Extracts the display fields (lines/fare/duration/distance) from a
 * raw Google Routes leg result — shared by every leg row, whether it's
 * between two stores or a casa <-> loja (ida/volta) leg. The fare is
 * always the single one-way value for that one trip on that one day
 * (never multiplied into a monthly estimate) — summed across a
 * week's rows, it's already the weekly total, opened up per day.
 */
function buildLegResultFields(leg, isTwoWheeler) {
  if (!leg) {
    return { lines: [], fareValue: null, fareSource: null, vtDurationMin: null, distanceKm: null, durationMin: null };
  }

  if (isTwoWheeler) {
    var dataUnavailable = leg.distanceKm === null;
    return {
      lines: [],
      fareValue: null,
      fareSource: null,
      vtDurationMin: null,
      distanceKm: !dataUnavailable ? leg.distanceKm : null,
      durationMin: !dataUnavailable ? leg.durationMin : null
    };
  }

  return {
    lines: leg.lines || [],
    fareValue: leg.fareValue !== null ? leg.fareValue : null,
    fareSource: leg.fareSource || null,
    vtDurationMin: leg.durationMin !== null ? leg.durationMin : null,
    distanceKm: null,
    durationMin: null
  };
}

/**
 * VT: which lines are needed to LEAVE this store toward the next one
 * and its travel time. Each leg is attributed to exactly the store it
 * departs FROM (never also to the store it arrives at) — a store's row
 * describes "what happens after this visit", not a round trip around
 * it. That's what makes the LAST store of a sequence come out empty:
 * the journey (within this dayRows sequence) is over — the casa/volta
 * legs, when there's a collaborator, are separate rows (see
 * buildHomeTripResult), not part of this store's own leg.
 */
function buildTransitStoreResults(dayRows, legs) {
  return dayRows.map(function (row, index) {
    var outgoing = index < legs.length ? legs[index] : null;
    var fields = buildLegResultFields(outgoing, false);

    return {
      row: row,
      mode: "TRANSIT",
      lines: fields.lines,
      fareValue: fields.fareValue,
      fareSource: fields.fareSource,
      vtDurationMin: fields.vtDurationMin,
      distanceKm: null,
      durationMin: null,
      hasAdjacentLeg: Boolean(outgoing)
    };
  });
}

/** Motorizado (KM): no lines/fare — just the motorcycle distance and time to LEAVE this store toward the next one (same "one leg, one store" attribution as VT above). */
function buildTwoWheelerStoreResults(dayRows, legs) {
  return dayRows.map(function (row, index) {
    var outgoing = index < legs.length ? legs[index] : null;
    var fields = buildLegResultFields(outgoing, true);

    return {
      row: row,
      mode: "TWO_WHEELER",
      lines: [],
      fareValue: null,
      vtDurationMin: null,
      distanceKm: fields.distanceKm,
      durationMin: fields.durationMin,
      hasAdjacentLeg: Boolean(outgoing)
    };
  });
}

/* ---------- View filters (Setor / Dia) over already-calculated results ---------- */

function populateViewFilters() {
  var setorSelect = document.getElementById("mob-view-setor-filter");
  var diaSelect = document.getElementById("mob-view-dia-filter");

  var setorLabels = {};
  allResults.forEach(function (r) {
    setorLabels[r.setorNumber] = r.setorLabel;
  });
  var setorNumbers = Object.keys(setorLabels).map(Number).sort(function (a, b) { return a - b; });

  setorSelect.innerHTML =
    '<option value="">Todos os setores</option>' +
    setorNumbers.map(function (number) {
      return '<option value="' + number + '">Setor ' + escapeHtml(setorLabels[number]) + "</option>";
    }).join("");

  var daysPresent = ALL_WEEK_DAYS.filter(function (day) {
    return allResults.some(function (r) { return r.day === day; });
  });

  diaSelect.innerHTML =
    '<option value="">Todos os dias</option>' +
    daysPresent.map(function (day) {
      return '<option value="' + day + '">' + day + "</option>";
    }).join("");
}

function getFilteredResults() {
  var setorFilter = document.getElementById("mob-view-setor-filter").value;
  var diaFilter = document.getElementById("mob-view-dia-filter").value;

  return allResults.filter(function (r) {
    var matchesSetor = !setorFilter || String(r.setorNumber) === setorFilter;
    var matchesDia = !diaFilter || r.day === diaFilter;
    return matchesSetor && matchesDia;
  });
}

/* ---------- Rendering ---------- */

function renderResultsTable() {
  var filtered = getFilteredResults();
  var table = document.getElementById("mob-route-table");

  document.getElementById("mob-filter-summary").textContent =
    filtered.length === allResults.length
      ? filtered.length + " registro(s)"
      : "Mostrando " + filtered.length + " de " + allResults.length + " registro(s)";

  if (filtered.length === 0) {
    table.innerHTML = '<tbody><tr><td class="empty-state">Nenhum resultado para esse filtro.</td></tr></tbody>';
    return;
  }

  var theadHtml =
    "<thead><tr>" +
    '<th style="width:4%">UF</th>' +
    '<th style="width:8%">Cidade</th>' +
    '<th style="width:6%">Setor</th>' +
    '<th style="width:6%">Modal</th>' +
    '<th style="width:17%">Trecho</th>' +
    '<th style="width:5%">Dia</th>' +
    '<th style="width:5%">Ordem</th>' +
    '<th style="width:13%">Linhas de transporte</th>' +
    '<th style="width:9%">Valor estimado (R$)</th>' +
    '<th style="width:8%">Tempo médio VT</th>' +
    '<th style="width:8%">Distância (Motorizado)</th>' +
    '<th style="width:7%">Tempo (Motorizado)</th>' +
    "</tr></thead>";

  var rowsHtml = filtered.map(function (r) {
    var isTwoWheeler = r.mode === "TWO_WHEELER";
    var isHomeTrip = Boolean(r.legLabel);

    var linesHtml = isTwoWheeler
      ? "—"
      : (r.lines.length > 0
          ? r.lines.map(buildLineBadgeHtml).join(" ")
          : (r.hasAdjacentLeg ? '<span class="field-hint">' + (isHomeTrip ? "Sem linha (a pé)" : "Sem informação de linhas") + "</span>" : "—"));

    // Motorizado sem fareValue nunca é tratado como "falha" aqui — pode
    // simplesmente não ter R$/km informado (campo em branco é uma escolha
    // válida, não um erro); a Distância/Tempo (Motorizado) abaixo já
    // mostram "Indisponível" se o trecho em si falhou.
    var costHtml = r.fareValue !== null
      ? formatCurrency(r.fareValue) + buildFareEstimateBadgeHtml(r.fareSource)
      : (!isTwoWheeler && r.hasAdjacentLeg ? '<span class="badge badge-comercial">Indisponível</span>' : "—");

    var vtDurationHtml = isTwoWheeler
      ? "—"
      : (r.vtDurationMin !== null ? formatDuration(r.vtDurationMin) : (r.hasAdjacentLeg ? '<span class="badge badge-comercial">Indisponível</span>' : "—"));

    var distanceHtml = !isTwoWheeler
      ? "—"
      : (r.distanceKm !== null ? formatDistance(r.distanceKm) : (r.hasAdjacentLeg ? '<span class="badge badge-comercial">Indisponível</span>' : "—"));

    var durationHtml = !isTwoWheeler
      ? "—"
      : (r.durationMin !== null ? formatDuration(r.durationMin) : (r.hasAdjacentLeg ? '<span class="badge badge-comercial">Indisponível</span>' : "—"));

    var trechoLabel = r.legLabel || (r.row["NOME PDV"] || "—");

    return (
      "<tr" + (isHomeTrip ? ' class="mob-home-trip-row"' : "") + ">" +
      "<td>" + escapeHtml(String(r.row.UF || "—")) + "</td>" +
      "<td>" + escapeHtml(String(r.row.CIDADE || "—")) + "</td>" +
      "<td>Setor " + escapeHtml(String(r.setorLabel)) + "</td>" +
      "<td>" + escapeHtml(String(r.setorModal || "—")) + "</td>" +
      "<td>" + escapeHtml(String(trechoLabel)) + "</td>" +
      "<td>" + escapeHtml(r.day) + "</td>" +
      "<td>" + escapeHtml(String(r.order)) + "</td>" +
      "<td>" + linesHtml + "</td>" +
      "<td>" + costHtml + "</td>" +
      "<td>" + vtDurationHtml + "</td>" +
      "<td>" + distanceHtml + "</td>" +
      "<td>" + durationHtml + "</td>" +
      "</tr>"
    );
  }).join("");

  table.innerHTML = theadHtml + "<tbody>" + rowsHtml + "</tbody>";
}

function buildLineBadgeHtml(line) {
  var icon = VEHICLE_ICONS[line.vehicle] || "🚏";
  return '<span class="badge badge-operacional">' + icon + " " + escapeHtml(line.label) + "</span>";
}

/**
 * Small marker appended after a fare value that didn't come straight
 * from the Google Routes quote — signals that it was filled in from
 * Linhas_e_Tarifas_Consolidado.xlsx instead (see lookupTarifaFallback
 * in js/tarifas-consolidado.js): that exact line's own listed fare
 * ("linha"), the city's MODE fare — the value that repeats most often
 * among every PAID line it lists ("moda-cidade", a rougher estimate) —
 * or, for a city where every recorded fare is genuinely 0
 * ("gratuidade-cidade"), a plain free-fare flag rather than an estimate
 * badge, since that 0 is known, not guessed. Each flagged distinctly so
 * none of them is ever mistaken for a real, queried value.
 */
function buildFareEstimateBadgeHtml(fareSource) {
  if (fareSource === "linha") {
    return (
      '<span class="fare-estimate-flag" title="Tarifa não retornada pelo Google: valor dessa linha na base de tarifas consolidada (Linhas_e_Tarifas_Consolidado.xlsx).">📋</span>'
    );
  }
  if (fareSource === "moda-cidade") {
    return (
      '<span class="fare-estimate-flag" title="Linha não encontrada na base consolidada: valor mais frequente (moda) entre as linhas pagas da cidade (Linhas_e_Tarifas_Consolidado.xlsx).">≈</span>'
    );
  }
  if (fareSource === "gratuidade-cidade") {
    return (
      '<span class="fare-estimate-flag" title="Tarifa gratuita: todas as linhas registradas para esta cidade são sem cobrança (Linhas_e_Tarifas_Consolidado.xlsx).">🆓</span>'
    );
  }
  if (fareSource === "distancia-curta") {
    return (
      '<span class="fare-estimate-flag" title="Sem cobrança: distância menor que 1 km, tratada como percurso a pé.">🚶</span>'
    );
  }
  if (fareSource === "km-motorizado") {
    return (
      '<span class="fare-estimate-flag" title="Estimativa por R$/km informado (perfil Hunter, veículo próprio) — não é uma tarifa do Google Routes.">🏍️</span>'
    );
  }
  return "";
}

function renderStatCards() {
  var filtered = getFilteredResults();
  var grid = document.getElementById("mob-stat-grid");

  var setoresEnvolvidos = {};
  filtered.forEach(function (r) { setoresEnvolvidos[r.setorNumber] = true; });

  var transitRows = filtered.filter(function (r) { return r.mode !== "TWO_WHEELER"; });
  var motoRows = filtered.filter(function (r) { return r.mode === "TWO_WHEELER"; });

  var comCusto = transitRows.filter(function (r) { return r.fareValue !== null; });
  var indisponiveis = transitRows.filter(function (r) { return r.hasAdjacentLeg && r.fareValue === null; }).length;
  var totalSemanal = comCusto.reduce(function (sum, r) { return sum + r.fareValue; }, 0);
  var totalSemanalDisplay = comCusto.length > 0 ? formatCurrency(totalSemanal) : "—";
  var tarifasEstimadas = transitRows.filter(function (r) {
    return r.fareSource === "linha" || r.fareSource === "moda-cidade";
  }).length;

  var comTempoVt = transitRows.filter(function (r) { return r.vtDurationMin !== null && !r.legLabel; });
  var tempoMedioVt = comTempoVt.length > 0
    ? Math.round(comTempoVt.reduce(function (sum, r) { return sum + r.vtDurationMin; }, 0) / comTempoVt.length)
    : null;
  var tempoMedioVtDisplay = tempoMedioVt !== null ? formatDuration(tempoMedioVt) : "—";

  var linhasSet = {};
  transitRows.forEach(function (r) {
    r.lines.forEach(function (line) {
      linhasSet[line.vehicle + "|" + line.label] = true;
    });
  });

  var comDistancia = motoRows.filter(function (r) { return r.distanceKm !== null; });
  var totalDistancia = comDistancia.reduce(function (sum, r) { return sum + r.distanceKm; }, 0);
  var totalTempo = comDistancia.reduce(function (sum, r) { return sum + r.durationMin; }, 0);
  var totalDistanciaDisplay = comDistancia.length > 0 ? formatDistance(Math.round(totalDistancia * 10) / 10) : "—";
  var totalTempoDisplay = comDistancia.length > 0 ? formatDuration(totalTempo) : "—";

  var comCustoMoto = motoRows.filter(function (r) { return r.fareValue !== null; });
  var totalCustoMoto = comCustoMoto.reduce(function (sum, r) { return sum + r.fareValue; }, 0);
  var totalCustoMotoDisplay = comCustoMoto.length > 0 ? formatCurrency(totalCustoMoto) : "—";

  var storeVisitCount = filtered.filter(function (r) { return !r.legLabel; }).length;

  var cards =
    buildStatCard("Setores no resultado", Object.keys(setoresEnvolvidos).length) +
    buildStatCard("Visitas (loja × dia)", storeVisitCount);

  if (transitRows.length > 0) {
    cards +=
      buildStatCard("Custo semanal total estimado (VT)", totalSemanalDisplay) +
      buildStatCard("Tempo médio de deslocamento (VT)", tempoMedioVtDisplay) +
      buildStatCard("Trechos VT com custo indisponível", indisponiveis) +
      buildStatCard("Linhas distintas utilizadas", Object.keys(linhasSet).length);

    if (tarifasEstimadas > 0) {
      cards += buildStatCard("Tarifas da base consolidada (📋/≈)", tarifasEstimadas);
    }
  }

  if (motoRows.length > 0) {
    cards +=
      buildStatCard("Distância total (Motorizado)", totalDistanciaDisplay) +
      buildStatCard("Tempo total (Motorizado)", totalTempoDisplay);

    if (comCustoMoto.length > 0) {
      cards += buildStatCard("Custo total estimado (Motorizado)", totalCustoMotoDisplay);
    }
  }

  var homeTripRows = filtered.filter(function (r) { return r.legLabel; });
  var homeTripsCalculados = homeTripRows.filter(function (r) { return r.hasAdjacentLeg; }).length;
  if (homeTripRows.length > 0) {
    cards += buildStatCard("Trechos casa ↔ loja calculados", homeTripsCalculados + " de " + homeTripRows.length);
  }

  grid.innerHTML = cards;
}

function buildStatCard(title, value) {
  return (
    '<div class="stat-card">' +
    '<div class="stat-card-title">' + escapeHtml(title) + "</div>" +
    '<div class="stat-card-value">' + value + "</div>" +
    "</div>"
  );
}

function formatCurrency(value) {
  return "R$ " + value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDistance(km) {
  return km.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " km";
}

function formatDuration(min) {
  return min + " min";
}

/** Plain-text equivalent of buildFareEstimateBadgeHtml, for the Excel export's own "Origem da Tarifa" column. */
function formatFareSourceLabel(fareValue, fareSource) {
  if (fareValue === null) {
    return "";
  }
  if (fareSource === "linha") {
    return "Base consolidada (linha)";
  }
  if (fareSource === "moda-cidade") {
    return "Base consolidada (moda da cidade)";
  }
  if (fareSource === "gratuidade-cidade") {
    return "Base consolidada (tarifa gratuita)";
  }
  if (fareSource === "distancia-curta") {
    return "Sem cobrança (< 1 km, a pé)";
  }
  if (fareSource === "km-motorizado") {
    return "Estimativa por R$/km informado (Motorizado)";
  }
  return "Google Routes";
}

/* ---------- Excel export ---------- */

function runExportarClick() {
  var filtered = getFilteredResults();

  if (filtered.length === 0) {
    window.alert("Não há resultados calculados para exportar.");
    return;
  }

  var aoa = [
    [
      "UF", "Cidade", "Setor", "Modal", "Trecho", "Dia da Semana", "Ordem",
      "Linha de Ônibus", "Valor Estimado (R$)", "Origem do Valor", "Tempo Médio VT (min)",
      "Distância Motorizado (km)", "Tempo Motorizado (min)"
    ]
  ];

  filtered.forEach(function (r) {
    aoa.push([
      r.row.UF || "",
      r.row.CIDADE || "",
      r.setorLabel,
      r.setorModal || "",
      r.legLabel || r.row["NOME PDV"] || "",
      r.day,
      r.order,
      r.lines.map(function (line) { return line.label; }).join("; "),
      r.fareValue !== null ? Math.round(r.fareValue * 100) / 100 : "",
      formatFareSourceLabel(r.fareValue, r.fareSource),
      r.vtDurationMin !== null ? r.vtDurationMin : "",
      r.distanceKm !== null ? r.distanceKm : "",
      r.durationMin !== null ? r.durationMin : ""
    ]);
  });

  var worksheet = XLSX.utils.aoa_to_sheet(aoa);
  var workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Mobilidade");

  var safeName = String((currentStudy && currentStudy.studyName) || "estudo").replace(/[\\/:*?"<>|]/g, "-");
  XLSX.writeFile(workbook, "EVER - Mobilidade - " + safeName + ".xlsx");
}

/* ---------- Alerts ---------- */

function showAlert(text, type) {
  var box = document.getElementById("mob-alert");
  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

function hideAlert() {
  var box = document.getElementById("mob-alert");
  box.hidden = true;
  box.textContent = "";
}

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
