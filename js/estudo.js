/* =========================================================
   EVER Routing System - Study detail page logic
   Loads one study (a spreadsheet import) and renders it as an
   editable table: every cell has a pencil to edit its value,
   and every row has a map button that geocodes the address
   (fills Latitude/Longitude) when they are blank.
   ========================================================= */

var ALL_COLUMNS = STORE_COLUMNS.concat(SYSTEM_COLUMNS);
var currentStudy = null;

/* Keyed by row index (position in currentStudy.rows at render time) — a
   Set-like map of which rows are currently checked for deletion. Reset
   to {} right after a successful delete, since indices shift once rows
   are removed. */
var selectedRowIndices = {};

/* Small, self-contained copy of the same palette js/sectorization.js's
   SECTOR_COLORS uses — this page never loads that file (estudo.html only
   loads db.js/schema.js/estudo.js, and that file's own DOMContentLoaded
   handler assumes mapa.html's own element ids, so it can't just be
   included here), so "Replicar Setor" gets its own small subset instead
   of pulling in the whole sectorization engine for one color array. */
var REPLICAR_SETOR_COLORS = [
  "#FF2400", "#4169E1", "#FFA500", "#50C878", "#FFD700", "#8F00FF", "#7B3F00", "#FF1493",
  "#960018", "#0288D1", "#CC5500", "#32CD32", "#E1AD01", "#6A1B9A", "#4B3621", "#AD1457"
];

document.addEventListener("DOMContentLoaded", function () {
  var studyId = getStudyIdFromUrl();

  if (!studyId) {
    showNotFound();
    return;
  }

  getStudyById(studyId)
    .then(function (study) {
      if (!study) {
        showNotFound();
        return;
      }
      currentStudy = study;
      renderHeader(study);
      renderTable(study);
      initTableEvents();
      document.getElementById("filter-clear").addEventListener("click", clearFilters);
    })
    .catch(function (error) {
      console.error("Error loading study:", error);
      showNotFound();
    });
});

var regiaoFiltro = null;

function getStudyIdFromUrl() {
  var params = new URLSearchParams(window.location.search);
  var id = Number(params.get("id"));
  return isNaN(id) ? null : id;
}

function showNotFound() {
  document.getElementById("study-empty").hidden = false;
  document.querySelector(".table-wrap").hidden = true;
}

function renderHeader(study) {
  document.title = "EVER | " + study.studyName;
  document.getElementById("study-title").textContent = study.studyName;
  document.getElementById("study-subtitle").textContent =
    study.client + " · " + study.type + " · " + study.rows.length + " loja(s)";
  document.getElementById("open-mapa-link").href = "mapa.html?id=" + study.id;
  document.getElementById("open-colaboradores-link").href = "colaboradores.html?id=" + study.id;
}

/* ---------- Table rendering ---------- */

function renderTable(study) {
  ensureTableHead();
  refreshTableBody(study);
}

/* Builds the <thead> (column labels + one filter field per column) only
   once. Rebuilding the whole table on every keystroke would destroy the
   filter <input>/<select> elements and the user would lose focus while
   typing, so only the <tbody> is replaced afterwards. */
function ensureTableHead() {
  var table = document.getElementById("study-table");
  if (table.dataset.headReady === "true") {
    return;
  }

  table.innerHTML = buildTheadHtml() + "<tbody></tbody>";
  table.dataset.headReady = "true";

  ALL_COLUMNS.forEach(function (column) {
    populateSelectOptions(column, currentStudy.rows);
  });

  bindFilterEvents();

  regiaoFiltro = criarFiltroRegiao({
    container: document.getElementById("regiao-filtro"),
    campos: ["meso", "micro"],
    botaoLimpar: false,
    itens: function () {
      var uf = document.getElementById(filterFieldId({ key: "UF" })).value;
      return currentStudy.rows
        .filter(function (row) { return !uf || row.UF === uf; })
        .map(function (row) { return { uf: row.UF, cidade: row.CIDADE }; });
    },
    aoMudar: function () {
      refreshTableBody(currentStudy);
    }
  });

  document.getElementById("select-all-rows").addEventListener("change", function (event) {
    var checked = event.target.checked;
    getFilteredRows().forEach(function (item) {
      selectedRowIndices[item.index] = checked;
    });
    refreshTableBody(currentStudy);
    updateSelectionSummary();
  });
}

function buildTheadHtml() {
  var labelRow =
    '<tr><th><input type="checkbox" id="select-all-rows" title="Selecionar todas as lojas visíveis" /></th><th>Mapa</th>' +
    ALL_COLUMNS.map(function (column) {
      return "<th>" + escapeHtml(column.label) + "</th>";
    }).join("") +
    "<th>Atualizar</th></tr>";

  var filterRow =
    '<tr class="filter-row"><th></th><th></th>' +
    ALL_COLUMNS.map(function (column) {
      var fieldId = filterFieldId(column);
      var control =
        column.filterType === "select"
          ? '<select id="' + fieldId + '" class="filter-select" data-col="' + column.key + '"></select>'
          : '<input type="text" id="' + fieldId + '" class="filter-input" data-col="' + column.key + '" placeholder="Buscar" />';
      return "<th>" + control + "</th>";
    }).join("") +
    "<th></th></tr>";

  return "<thead>" + labelRow + filterRow + "</thead>";
}

function refreshTableBody(study) {
  var table = document.getElementById("study-table");
  var tbody = table.querySelector("tbody");
  var filteredItems = getFilteredRows();

  tbody.innerHTML =
    filteredItems.length === 0
      ? '<tr><td colspan="' + (ALL_COLUMNS.length + 3) + '" class="empty-state">Nenhuma loja encontrada com esse filtro.</td></tr>'
      : filteredItems.map(function (item) {
          return buildRowHtml(item.row, item.index);
        }).join("");

  updateFilterSummary(filteredItems.length, study.rows.length);
}

/* ---------- Filters (one field per column: UF, Cidade, Setor, CNPJ... ) ---------- */

function filterFieldId(column) {
  return "filter-" + slugifyColumnKey(column.key);
}

function bindFilterEvents() {
  ALL_COLUMNS.forEach(function (column) {
    var el = document.getElementById(filterFieldId(column));
    var eventName = column.filterType === "select" ? "change" : "input";

    el.addEventListener(eventName, function () {
      if (column.key === "UF") {
        refreshCidadeOptions();
        regiaoFiltro.atualizar();
      }
      refreshTableBody(currentStudy);
    });
  });
}

function clearFilters() {
  ALL_COLUMNS.forEach(function (column) {
    document.getElementById(filterFieldId(column)).value = "";
  });
  refreshCidadeOptions();
  regiaoFiltro.limpar();
  refreshTableBody(currentStudy);
}

/* UF and Cidade are the only two fields that depend on each other:
   picking a UF narrows the Cidade dropdown to that UF's cities. */
function refreshCidadeOptions() {
  var cidadeColumn = ALL_COLUMNS.filter(function (c) { return c.key === "CIDADE"; })[0];
  var ufValue = document.getElementById(filterFieldId({ key: "UF" })).value;
  var rows = ufValue
    ? currentStudy.rows.filter(function (row) { return row.UF === ufValue; })
    : currentStudy.rows;
  populateSelectOptions(cidadeColumn, rows);
}

function populateSelectOptions(column, rows) {
  if (column.filterType !== "select") {
    return;
  }

  var select = document.getElementById(filterFieldId(column));
  var previousValue = select.value;
  var values = getDistinctValues(rows, column.key);

  select.innerHTML =
    '<option value="">Todas</option>' +
    values.map(function (value) {
      return '<option value="' + escapeHtml(value) + '">' + escapeHtml(value) + "</option>";
    }).join("");

  if (values.indexOf(previousValue) !== -1) {
    select.value = previousValue;
  }
}

/* Repopulates the dropdown(s) affected by an edited column, keeping
   filter options in sync with values typed directly into the table. */
function refreshFilterOptionsForColumn(columnKey) {
  var column = ALL_COLUMNS.filter(function (c) { return c.key === columnKey; })[0];
  if (!column) {
    return;
  }
  if (column.filterType === "select") {
    populateSelectOptions(column, currentStudy.rows);
  }
  if (columnKey === "UF") {
    refreshCidadeOptions();
  }
}

function getDistinctValues(rows, columnKey) {
  var seen = {};
  rows.forEach(function (row) {
    var value = row[columnKey];
    if (isFilled(value)) {
      seen[value] = true;
    }
  });
  return Object.keys(seen).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });
}

function getFilteredRows() {
  var activeFilters = ALL_COLUMNS
    .map(function (column) {
      var el = document.getElementById(filterFieldId(column));
      return { column: column, value: el.value.trim() };
    })
    .filter(function (filter) {
      return filter.value !== "";
    });

  return currentStudy.rows
    .map(function (row, index) {
      return { row: row, index: index };
    })
    .filter(function (item) {
      if (regiaoFiltro && !regiaoFiltro.visivel(item.row.UF, item.row.CIDADE)) {
        return false;
      }
      return activeFilters.every(function (filter) {
        var cellValue = item.row[filter.column.key];
        var text = isFilled(cellValue) ? String(cellValue) : "";

        if (filter.column.filterType === "select") {
          return text === filter.value;
        }
        return text.toLowerCase().indexOf(filter.value.toLowerCase()) !== -1;
      });
    });
}

function updateFilterSummary(visibleCount, totalCount) {
  var summary = document.getElementById("filter-summary");
  summary.textContent =
    visibleCount === totalCount
      ? totalCount + " loja(s)"
      : "Mostrando " + visibleCount + " de " + totalCount + " loja(s)";
}

function buildRowHtml(row, rowIndex) {
  var selectCell =
    '<td><input type="checkbox" class="row-select" data-row="' + rowIndex + '"' +
    (selectedRowIndices[rowIndex] ? " checked" : "") + " /></td>";

  var hasCoordinates = isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
  var mapButton =
    '<td><button class="icon-btn map-btn" data-row="' + rowIndex + '"' +
    (hasCoordinates ? " disabled title=\"Latitude/Longitude já preenchidas\"" : " title=\"Buscar coordenadas\"") +
    ">🗺️</button></td>";

  var cells = ALL_COLUMNS.map(function (column) {
    return buildCellHtml(row, rowIndex, column);
  }).join("");

  var updateButton =
    '<td><button class="icon-btn update-btn" data-row="' + rowIndex + '" title="Buscar e atualizar coordenadas por este endereço">🗺️</button></td>';

  return "<tr>" + selectCell + mapButton + cells + updateButton + "</tr>";
}

function buildCellHtml(row, rowIndex, column) {
  var value = row[column.key];
  var displayValue = isFilled(value) ? String(value) : "—";

  return (
    '<td data-row="' + rowIndex + '" data-col="' + column.key + '" data-type="' + column.type + '">' +
    '<span class="cell-value">' + escapeHtml(displayValue) + "</span>" +
    '<button class="cell-edit" title="Editar">✏️</button>' +
    "</td>"
  );
}

function isFilled(value) {
  return value !== null && value !== undefined && value !== "";
}

/* ---------- Inline cell editing ---------- */

function initTableEvents() {
  var table = document.getElementById("study-table");

  table.addEventListener("click", function (event) {
    var editButton = event.target.closest(".cell-edit");
    if (editButton) {
      startCellEdit(editButton.closest("td"));
      return;
    }

    var mapButton = event.target.closest(".map-btn");
    if (mapButton && !mapButton.disabled) {
      geocodeRow(Number(mapButton.dataset.row));
      return;
    }

    var updateButton = event.target.closest(".update-btn");
    if (updateButton) {
      geocodeRow(Number(updateButton.dataset.row));
    }
  });

  table.addEventListener("change", function (event) {
    var checkbox = event.target.closest(".row-select");
    if (!checkbox) {
      return;
    }
    selectedRowIndices[Number(checkbox.dataset.row)] = checkbox.checked;
    updateSelectionSummary();
  });

  document.getElementById("btn-excluir-lojas").addEventListener("click", runExcluirLojasClick);
  document.getElementById("btn-replicar-setor").addEventListener("click", runReplicarSetorClick);
}

function getSelectedRowIndices() {
  return Object.keys(selectedRowIndices)
    .map(Number)
    .filter(function (index) { return selectedRowIndices[index]; });
}

function updateSelectionSummary() {
  var el = document.getElementById("selection-summary");
  var count = getSelectedRowIndices().length;
  if (count === 0) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = count + " loja(s) selecionada(s)";
}

/**
 * Permanently removes every checked row from the study. Confirms first
 * (no undo), then drops the rows, clears the selection (row indices would
 * otherwise go stale — everything after a removed row shifts down one),
 * re-syncs the filter dropdowns (a deleted row's value might have been the
 * last one of its kind) and persists.
 */
function runExcluirLojasClick() {
  var indices = getSelectedRowIndices();
  if (indices.length === 0) {
    window.alert("Marque a caixa de seleção de ao menos 1 loja antes de excluir.");
    return;
  }

  var confirmMessage = "Excluir " + indices.length + " loja(s) selecionada(s) do estudo? Essa ação não pode ser desfeita.";
  if (!window.confirm(confirmMessage)) {
    return;
  }

  var toDelete = {};
  indices.forEach(function (index) { toDelete[index] = true; });

  currentStudy.rows = currentStudy.rows.filter(function (row, index) {
    return !toDelete[index];
  });

  selectedRowIndices = {};

  ALL_COLUMNS.forEach(function (column) {
    populateSelectOptions(column, currentStudy.rows);
  });
  refreshCidadeOptions();
  renderTable(currentStudy);
  updateSelectionSummary();
  persistCurrentStudy();

  window.alert(indices.length + " loja(s) excluída(s) do estudo.");
}

/**
 * "Replicar Setor da planilha": groups every row whose "Setor" column is
 * filled into a fresh sector per distinct value — labeled and grouped
 * exactly as the spreadsheet says, no geography/HC/workload recalculated
 * — same idea as the equivalent button in Roteirização Vendas. Discards
 * whatever sector those specific rows currently sit in (even a manual
 * `SETOR SISTEMA` edit made since), without touching any OTHER sector. A
 * non-manual row that had been manually placed into a sector that gets
 * rebuilt here loses that placement (SETOR SISTEMA reset to blank) since
 * there is nothing authoritative to restore it to.
 */
function runReplicarSetorClick() {
  var manualRows = currentStudy.rows.filter(function (row) {
    return isFilled(row.SETOR);
  });
  if (manualRows.length === 0) {
    window.alert('Nenhuma loja com a coluna "Setor" preenchida na planilha.');
    return;
  }

  var oldReplicatedNumbers = {};
  currentStudy.sectors = (currentStudy.sectors || []).filter(function (sector) {
    if (sector.setorReplicado) {
      oldReplicatedNumbers[sector.number] = true;
      return false;
    }
    return true;
  });

  var orphanedCount = 0;
  currentStudy.rows.forEach(function (row) {
    if (oldReplicatedNumbers[row["SETOR SISTEMA"]] && !isFilled(row.SETOR)) {
      row["SETOR SISTEMA"] = null;
      orphanedCount++;
    }
  });

  var groups = {};
  var order = [];
  manualRows.forEach(function (row) {
    var key = String(row.SETOR);
    if (!groups[key]) {
      groups[key] = [];
      order.push(key);
    }
    groups[key].push(row);
  });

  var nextNumber = currentStudy.sectors.reduce(function (max, sector) {
    return Math.max(max, sector.number);
  }, 0) + 1;
  var colorIndex = currentStudy.sectors.filter(function (sector) { return sector.attended; }).length;

  order.forEach(function (key) {
    var groupRows = groups[key];
    groupRows.forEach(function (row) { row["SETOR SISTEMA"] = nextNumber; });

    var hoursTotal = 0;
    var hoursVisit = 0;
    groupRows.forEach(function (row) {
      hoursTotal += computeWeeklyHoursForReplicar(row);
      hoursVisit += computeVisitHoursForReplicar(row);
    });

    currentStudy.sectors.push({
      number: nextNumber,
      label: key,
      uf: mostCommonUfForReplicar(groupRows),
      modal: "",
      contrato: "",
      color: REPLICAR_SETOR_COLORS[colorIndex % REPLICAR_SETOR_COLORS.length],
      hoursTotal: Math.round(hoursTotal * 10) / 10,
      hoursVisit: Math.round(hoursVisit * 10) / 10,
      storeCount: groupRows.length,
      radiusKm: computeGroupRadiusKmForReplicar(groupRows),
      attended: true,
      setorReplicado: true
    });

    colorIndex++;
    nextNumber++;
  });

  ALL_COLUMNS.forEach(function (column) {
    populateSelectOptions(column, currentStudy.rows);
  });
  refreshCidadeOptions();
  renderTable(currentStudy);
  persistCurrentStudy();

  var message = manualRows.length + " loja(s) com Setor preenchido foram reagrupadas conforme a planilha.";
  if (orphanedCount > 0) {
    message += " " + orphanedCount + " loja(s) que estavam atribuídas manualmente a esses setores ficaram sem setor.";
  }
  message += " Rode Roteirizar novamente no Mapa.";
  window.alert(message);
}

/* Same formulas as computeWeeklyHours/computeVisitHours in
   js/sectorization.js — duplicated locally since this page doesn't load
   that file (see REPLICAR_SETOR_COLORS for why). */
function computeWeeklyHoursForReplicar(row) {
  var frequencia = row.FREQUENCIA || 0;
  var tempoVisita = row["TEMPO VISITA"] || 0;
  var deslocamento = row.DESLOCAMENTO || 0;
  return frequencia * (tempoVisita + deslocamento);
}

function computeVisitHoursForReplicar(row) {
  var frequencia = row.FREQUENCIA || 0;
  var tempoVisita = row["TEMPO VISITA"] || 0;
  return frequencia * tempoVisita;
}

function mostCommonUfForReplicar(rows) {
  var counts = {};
  rows.forEach(function (row) {
    if (isFilled(row.UF)) {
      counts[row.UF] = (counts[row.UF] || 0) + 1;
    }
  });
  var ufs = Object.keys(counts);
  if (ufs.length === 0) {
    return "";
  }
  return ufs.sort(function (a, b) { return counts[b] - counts[a]; })[0];
}

/** Max distance from the group's own centroid to any of its (geo-located)
    members, in km — same idea as computeGroupRadiusKm in js/mapa.js. */
function computeGroupRadiusKmForReplicar(rows) {
  var geoRows = rows.filter(function (row) { return isFilled(row.LATITUDE) && isFilled(row.LONGITUDE); });
  if (geoRows.length === 0) {
    return 0;
  }

  var centroidLat = geoRows.reduce(function (sum, row) { return sum + row.LATITUDE; }, 0) / geoRows.length;
  var centroidLon = geoRows.reduce(function (sum, row) { return sum + row.LONGITUDE; }, 0) / geoRows.length;

  var maxDistance = 0;
  geoRows.forEach(function (row) {
    var distance = haversineDistanceKmForReplicar(centroidLat, centroidLon, row.LATITUDE, row.LONGITUDE);
    if (distance > maxDistance) {
      maxDistance = distance;
    }
  });

  return Math.round(maxDistance * 10) / 10;
}

function haversineDistanceKmForReplicar(lat1, lon1, lat2, lon2) {
  var earthRadiusKm = 6371;
  var toRadians = function (degrees) { return (degrees * Math.PI) / 180; };
  var dLat = toRadians(lat2 - lat1);
  var dLon = toRadians(lon2 - lon1);
  var a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

function startCellEdit(cell) {
  var rowIndex = Number(cell.dataset.row);
  var columnKey = cell.dataset.col;
  var columnType = cell.dataset.type;
  var currentValue = currentStudy.rows[rowIndex][columnKey];
  var rawValue = isFilled(currentValue) ? currentValue : "";
  var cancelled = false;

  cell.innerHTML = '<input type="text" class="cell-input" value="' + escapeHtml(String(rawValue)) + '" />';
  var input = cell.querySelector(".cell-input");
  input.focus();
  input.select();

  input.addEventListener("blur", function () {
    if (cancelled) {
      return;
    }
    currentStudy.rows[rowIndex][columnKey] = parseValueByType(input.value, columnType);

    var affectsFilters = ALL_COLUMNS.some(function (c) {
      return c.key === columnKey && (c.filterType === "select" || columnKey === "UF");
    });

    if (affectsFilters) {
      refreshFilterOptionsForColumn(columnKey);
      renderTable(currentStudy);
    } else {
      renderCell(cell, rowIndex, columnKey);
    }

    persistCurrentStudy();
  });

  input.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      input.blur();
    } else if (event.key === "Escape") {
      cancelled = true;
      renderCell(cell, rowIndex, columnKey);
    }
  });
}

function renderCell(cell, rowIndex, columnKey) {
  var value = currentStudy.rows[rowIndex][columnKey];
  var displayValue = isFilled(value) ? String(value) : "—";
  cell.innerHTML =
    '<span class="cell-value">' + escapeHtml(displayValue) + "</span>" +
    '<button class="cell-edit" title="Editar">✏️</button>';
}

/* ---------- Geocoding (fills or updates Latitude/Longitude) ---------- */

function buildStoreGeocodeQuery(row) {
  var addressParts = [row["ENDEREÇO"], row.CIDADE, row.UF, "Brasil"].filter(isFilled);
  return addressParts.join(", ");
}

// Free Nominatim (OpenStreetMap) geocoding service. Suitable for
// occasional, manual lookups (its usage policy limits automated/bulk
// requests to about 1 per second).
//
// Tries the "structured" search first (separate UF/Cidade/Endereço
// fields) — it matches Brazilian addresses more reliably than a
// single free-text string, since Nominatim doesn't have to guess
// which part of the text is the street vs. the city. If that finds
// nothing, it falls back to a plain free-text search (more forgiving
// of messy/incomplete addresses) before giving up.
function fetchCoordinates(row) {
  var hasAnyField = isFilled(row.UF) || isFilled(row.CIDADE) || isFilled(row["ENDEREÇO"]);
  if (!hasAnyField) {
    return Promise.resolve(null);
  }

  var structuredParams = new URLSearchParams();
  structuredParams.set("format", "json");
  structuredParams.set("limit", "1");
  structuredParams.set("country", "Brasil");
  if (isFilled(row.UF)) {
    structuredParams.set("state", row.UF);
  }
  if (isFilled(row.CIDADE)) {
    structuredParams.set("city", row.CIDADE);
  }
  if (isFilled(row["ENDEREÇO"])) {
    structuredParams.set("street", row["ENDEREÇO"]);
  }

  var structuredUrl = "https://nominatim.openstreetmap.org/search?" + structuredParams.toString();

  return fetch(structuredUrl)
    .then(function (response) {
      return response.json();
    })
    .then(function (results) {
      if (results && results.length > 0) {
        return { lat: parseFloat(results[0].lat), lon: parseFloat(results[0].lon) };
      }

      var freeTextQuery = buildStoreGeocodeQuery(row);
      var fallbackUrl = "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(freeTextQuery);

      return fetch(fallbackUrl)
        .then(function (response) {
          return response.json();
        })
        .then(function (fallbackResults) {
          if (!fallbackResults || fallbackResults.length === 0) {
            return null;
          }
          return { lat: parseFloat(fallbackResults[0].lat), lon: parseFloat(fallbackResults[0].lon) };
        });
    });
}

function geocodeRow(rowIndex) {
  var row = currentStudy.rows[rowIndex];
  var query = buildStoreGeocodeQuery(row);

  if (!query) {
    window.alert("Preencha ao menos Cidade e UF para buscar as coordenadas.");
    return;
  }

  fetchCoordinates(row)
    .then(function (coords) {
      if (!coords) {
        window.alert("Não foi possível localizar coordenadas para: " + query);
        return;
      }
      row.LATITUDE = coords.lat;
      row.LONGITUDE = coords.lon;
      renderTable(currentStudy);
      persistCurrentStudy();
    })
    .catch(function (error) {
      console.error("Geocoding error:", error);
      window.alert("Erro ao buscar coordenadas. Tente novamente.");
    });
}

/* ---------- Persistence ---------- */

function persistCurrentStudy() {
  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving study changes:", error);
  });
}

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
