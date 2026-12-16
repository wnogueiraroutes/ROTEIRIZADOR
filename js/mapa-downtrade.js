/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Page controller — same shape as js/mapa.js (operational) and
   js/roteirizacao-vendas.js (Vendas): map + sidebar premissas +
   toolbar + Resumo/Roteiros panels, driven by the Downtrade
   engine (js/downtrade-sectorization.js/downtrade-routing.js/
   downtrade-alocacao.js/downtrade-report.js) instead of the
   operational or Vendas ones. The study itself lives in the
   SAME IndexedDB `studies` store as Operacional/Comercial
   (js/db.js), just tagged `type: "Downtrade"` — no separate
   database, per the user's "formato padrão por menu clientes".
   ========================================================= */

var DOWNTRADE_DEFAULT_CLUSTER_CONFIG_LIVE = null; // set once DOWNTRADE_DEFAULT_CLUSTER_CONFIG is known (schema loaded)

var downtradeCurrentStudy = null;
var downtradeMapInstance = null;
var downtradeMarkerLayer = null;
var downtradeSectorHighlightLayer = null;
var downtradeEmployeeLayer = null;
var downtradeResumoReportHandle = null;
var downtradeRoutingControl = null;

var downtradeIsDrawMode = false;
var downtradeIsDrawing = false;
var downtradeDrawPoints = [];
var downtradeDrawLayer = null;
var downtradeLastSelectedRows = [];

var downtradeIsMeasureMode = false;
var downtradeMeasurePointA = null;
var downtradeMeasureLayer = null;

document.addEventListener("DOMContentLoaded", function () {
  var studyId = getStudyIdFromDowntradeUrl();
  if (!studyId) {
    showDowntradeNotFound();
    return;
  }

  getStudyById(studyId).then(function (study) {
    if (!study) {
      showDowntradeNotFound();
      return;
    }
    downtradeCurrentStudy = study;
    ensureDowntradePremissas(downtradeCurrentStudy);

    document.title = "EVER | Downtrade - " + study.studyName;
    document.getElementById("downtrade-study-title").textContent = study.studyName;
    document.getElementById("downtrade-colaboradores-link").href = "colaboradores.html?id=" + study.id;

    initDowntradeSidebar();
    initDowntradeMap();
    initDowntradeFiltroRegiao();
    initDowntradeDrawTool();
    initDowntradeDividirTool();
    initDowntradeAtribuirTool();
    initDowntradeMeasureTool();
    initDowntradeExportTool();
    initDowntradeAlocacaoTool();
    renderDowntradeMapPins();
  }).catch(function (error) {
    console.error("Error loading Downtrade study:", error);
    showDowntradeNotFound();
  });
});

function getStudyIdFromDowntradeUrl() {
  var params = new URLSearchParams(window.location.search);
  var id = Number(params.get("id"));
  return isNaN(id) ? null : id;
}

function showDowntradeNotFound() {
  document.getElementById("downtrade-empty").hidden = false;
  document.getElementById("downtrade-layout").hidden = true;
}

/** Backfills premissas for studies saved before a field existed, and sets
    defaults for a brand-new study — same convention as every other
    engine in this app (loadVendasStudy's backfill blocks). */
function ensureDowntradePremissas(study) {
  if (!study.premissas) {
    study.premissas = {};
  }
  var p = study.premissas;
  if (!p.clusters) {
    p.clusters = JSON.parse(JSON.stringify(DOWNTRADE_DEFAULT_CLUSTER_CONFIG));
  }
  if (!isFilled(p.cargaMensalMin)) {
    p.cargaMensalMin = 20;
  }
  if (!isFilled(p.cargaMensalMax)) {
    p.cargaMensalMax = 80;
  }
  if (!isFilled(p.raioKm)) {
    p.raioKm = 30;
  }
  if (!p.diasAtivos) {
    p.diasAtivos = JSON.parse(JSON.stringify(DOWNTRADE_DEFAULT_DIAS_ATIVOS));
  }
  if (!isFilled(p.visitasMinDia)) {
    p.visitasMinDia = 0;
  }
  if (!isFilled(p.visitasMaxDia)) {
    p.visitasMaxDia = 12;
  }
  if (!p.horaInicioPadrao) {
    p.horaInicioPadrao = DOWNTRADE_STANDARD_DAY_START;
  }
  if (!isFilled(p.velocidadeMediaKmh)) {
    p.velocidadeMediaKmh = DOWNTRADE_DEFAULT_VELOCIDADE_KMH;
  }
  if (!isFilled(p.fatorRota)) {
    p.fatorRota = DOWNTRADE_DEFAULT_FATOR_ROTA;
  }
  if (!isFilled(p.kmRate)) {
    p.kmRate = 0;
  }
  if (!study.sectors) {
    study.sectors = [];
  }
  if (!study.roteirizado) {
    study.roteirizado = false;
  }
}

function persistDowntradeStudy() {
  updateStudy(downtradeCurrentStudy).catch(function (error) {
    console.error("Error saving Downtrade study:", error);
  });
}

/* ---------- Sidebar ---------- */

function initDowntradeSidebar() {
  document.getElementById("downtrade-sidebar-toggle").addEventListener("click", function () {
    document.getElementById("downtrade-sidebar").classList.toggle("is-collapsed");
    window.setTimeout(function () {
      if (downtradeMapInstance) {
        downtradeMapInstance.invalidateSize();
      }
    }, 250);
  });

  document.getElementById("downtrade-open-resumo").addEventListener("click", toggleDowntradeResumoPanel);
  document.getElementById("downtrade-resumo-close").addEventListener("click", closeDowntradeResumoPanel);
  document.getElementById("downtrade-open-roteiros").addEventListener("click", toggleDowntradeRoteirosPanel);
  document.getElementById("downtrade-roteiros-close").addEventListener("click", closeDowntradeRoteirosPanel);
  document.getElementById("downtrade-btn-ver-rota").addEventListener("click", runDowntradeVerRotaClick);
  document.getElementById("downtrade-route-summary-close").addEventListener("click", hideDowntradeRouteSummary);

  renderDowntradeClusterGrid();
  renderDowntradeDiasAtivosGrid();

  document.getElementById("downtrade-carga-min").value = downtradeCurrentStudy.premissas.cargaMensalMin;
  document.getElementById("downtrade-carga-max").value = downtradeCurrentStudy.premissas.cargaMensalMax;
  document.getElementById("downtrade-raio-max").value = downtradeCurrentStudy.premissas.raioKm;
  document.getElementById("downtrade-visitas-min").value = downtradeCurrentStudy.premissas.visitasMinDia;
  document.getElementById("downtrade-visitas-max").value = downtradeCurrentStudy.premissas.visitasMaxDia;
  document.getElementById("downtrade-hora-inicio").value = downtradeCurrentStudy.premissas.horaInicioPadrao;
  document.getElementById("downtrade-velocidade").value = downtradeCurrentStudy.premissas.velocidadeMediaKmh;
  document.getElementById("downtrade-fator-rota").value = downtradeCurrentStudy.premissas.fatorRota;
  document.getElementById("downtrade-km-rate").value = downtradeCurrentStudy.premissas.kmRate;

  document.getElementById("downtrade-btn-setorizar").addEventListener("click", runDowntradeSetorizarClick);
  document.getElementById("downtrade-btn-roteirizar").addEventListener("click", runDowntradeRoteirizarClick);
}

function renderDowntradeClusterGrid() {
  var table = document.getElementById("downtrade-cluster-grid");
  var fields = [
    { key: "freqMin", label: "Freq. mín." },
    { key: "freqMax", label: "Freq. máx." },
    { key: "tempoMin", label: "Tempo mín. (h)" },
    { key: "tempoMax", label: "Tempo máx. (h)" }
  ];

  var thead = "<thead><tr><th>Cluster</th>" + fields.map(function (f) { return "<th>" + f.label + "</th>"; }).join("") + "</tr></thead>";

  var tbody = "<tbody>" + DOWNTRADE_CLUSTER_KEYS.map(function (cluster) {
    var cfg = downtradeCurrentStudy.premissas.clusters[cluster];
    var cells = fields.map(function (f) {
      return (
        "<td><input type=\"number\" class=\"text-input downtrade-cluster-input\" style=\"max-width:70px;\" min=\"0\" step=\"0.25\" data-cluster=\"" + cluster + "\" data-field=\"" + f.key + "\" value=\"" + cfg[f.key] + "\" /></td>"
      );
    }).join("");
    return "<tr><td>" + escapeHtml(cluster) + "</td>" + cells + "</tr>";
  }).join("") + "</tbody>";

  table.innerHTML = thead + tbody;

  table.querySelectorAll(".downtrade-cluster-input").forEach(function (input) {
    input.addEventListener("input", function () {
      var cluster = input.dataset.cluster;
      var field = input.dataset.field;
      downtradeCurrentStudy.premissas.clusters[cluster][field] = Number(input.value) || 0;
    });
  });
}

function renderDowntradeDiasAtivosGrid() {
  var container = document.getElementById("downtrade-dias-ativos-grid");
  var flags = downtradeCurrentStudy.premissas.diasAtivos;

  container.innerHTML = DOWNTRADE_WEEK_DAYS.map(function (day) {
    var checked = flags[day] !== false;
    return (
      '<label class="view-toggle-field" style="margin-top:0;">' +
      '<input type="checkbox" class="downtrade-dia-ativo-input" data-dia="' + escapeHtml(day) + '"' + (checked ? " checked" : "") + " />" +
      escapeHtml(day) +
      "</label>"
    );
  }).join("");

  container.querySelectorAll(".downtrade-dia-ativo-input").forEach(function (input) {
    input.addEventListener("change", function () {
      flags[input.dataset.dia] = input.checked;
    });
  });
}

function runDowntradeSetorizarClick() {
  var p = downtradeCurrentStudy.premissas;
  p.cargaMensalMin = Number(document.getElementById("downtrade-carga-min").value) || 0;
  p.cargaMensalMax = Number(document.getElementById("downtrade-carga-max").value) || 0;
  p.raioKm = Number(document.getElementById("downtrade-raio-max").value) || 0;

  var result = runDowntradeSectorization(downtradeCurrentStudy.pdvRows, p);
  downtradeCurrentStudy.sectors = result.sectors;
  downtradeCurrentStudy.roteirizado = false;

  persistDowntradeStudy();
  renderDowntradeMapPins();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }

  window.alert("Setorização concluída: " + result.sectors.length + " setor(es) criado(s)." + (result.skippedCount > 0 ? " " + result.skippedCount + " loja(s) sem coordenadas, ignoradas." : ""));
}

function runDowntradeRoteirizarClick() {
  if (!downtradeCurrentStudy.sectors || downtradeCurrentStudy.sectors.length === 0) {
    window.alert("Rode a Setorização antes de roteirizar.");
    return;
  }

  var p = downtradeCurrentStudy.premissas;
  p.visitasMinDia = Number(document.getElementById("downtrade-visitas-min").value) || 0;
  p.visitasMaxDia = Number(document.getElementById("downtrade-visitas-max").value) || 0;
  p.horaInicioPadrao = document.getElementById("downtrade-hora-inicio").value || DOWNTRADE_STANDARD_DAY_START;
  p.velocidadeMediaKmh = Number(document.getElementById("downtrade-velocidade").value) || DOWNTRADE_DEFAULT_VELOCIDADE_KMH;
  p.fatorRota = Number(document.getElementById("downtrade-fator-rota").value) || DOWNTRADE_DEFAULT_FATOR_ROTA;
  p.kmRate = Number(document.getElementById("downtrade-km-rate").value) || 0;

  runDowntradeRoteirizacao(downtradeCurrentStudy.pdvRows, downtradeCurrentStudy.sectors, downtradeCurrentStudy.employees || [], p);
  downtradeCurrentStudy.roteirizado = true;

  persistDowntradeStudy();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }
  if (isDowntradeRoteirosPanelOpen()) {
    renderDowntradeRoteirosContent();
  } else {
    openDowntradeRoteirosPanel();
  }

  var naoAlocadas = downtradeCurrentStudy.sectors.reduce(function (sum, s) { return sum + (s.visitasNaoAlocadas || 0); }, 0);
  window.alert("Roteirização concluída para todos os setores." + (naoAlocadas > 0 ? " " + naoAlocadas + " visita(s) não couberam no teto diário/visitas máximas — veja o Resumo." : ""));
}

/* ---------- Filtro por região ---------- */

var downtradeRegiaoFiltro = null;

function downtradeNaRegiao(uf, cidade) {
  return !downtradeRegiaoFiltro || downtradeRegiaoFiltro.visivel(uf, cidade);
}

function initDowntradeFiltroRegiao() {
  downtradeRegiaoFiltro = criarFiltroRegiao({
    container: document.getElementById("downtrade-regiao-filtro"),
    itens: function () {
      return downtradeCurrentStudy.pdvRows.map(function (row) { return { uf: row.UF, cidade: row.Cidade }; });
    },
    aoMudar: function () {
      clearDowntradeDrawSelection();
      renderDowntradeMapPins();

      var pontos = downtradeCurrentStudy.pdvRows
        .filter(function (row) { return downtradeNaRegiao(row.UF, row.Cidade) && isFilled(row.Latitude) && isFilled(row.Longitude); })
        .map(function (row) { return [row.Latitude, row.Longitude]; });
      if (pontos.length > 0) {
        downtradeMapInstance.fitBounds(pontos, { padding: [30, 30], maxZoom: 14 });
      }
    }
  });
}

/* ---------- Map ---------- */

function initDowntradeMap() {
  downtradeMapInstance = L.map("downtrade-mapa-canvas", { zoomControl: true, dragging: true }).setView([-14.235, -51.925], 4);

  L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_440o_1_ea8bb55dea996152fbf70e89", {
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
    maxZoom: 19
  }).addTo(downtradeMapInstance);

  var coordinates = downtradeCurrentStudy.pdvRows
    .filter(function (row) { return isFilled(row.Latitude) && isFilled(row.Longitude); })
    .map(function (row) { return [row.Latitude, row.Longitude]; });

  if (coordinates.length > 0) {
    downtradeMapInstance.fitBounds(coordinates, { padding: [30, 30] });
  }

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") {
      return;
    }
    downtradeMapInstance.closePopup();
    if (downtradeIsDrawMode) {
      setDowntradeDrawMode(false);
    }
    if (downtradeIsMeasureMode) {
      setDowntradeMeasureMode(false);
      clearDowntradeMeasureLayer();
    }
    if (downtradeSectorHighlightLayer) {
      downtradeMapInstance.removeLayer(downtradeSectorHighlightLayer);
      downtradeSectorHighlightLayer = null;
    }
    if (downtradeRoutingControl) {
      downtradeMapInstance.removeControl(downtradeRoutingControl);
      downtradeRoutingControl = null;
    }
    hideDowntradeRouteSummary();
    clearDowntradeDrawSelection();
  });
}

function getDowntradeRowPinColor(row, hasSetores) {
  if (row.__SEM_COORD) {
    return DOWNTRADE_UNASSIGNED_COLOR;
  }
  if (!hasSetores || !isFilled(row.SETOR_DOWNTRADE)) {
    return DOWNTRADE_UNASSIGNED_COLOR;
  }
  var sector = downtradeCurrentStudy.sectors.filter(function (s) { return s.number === row.SETOR_DOWNTRADE; })[0];
  return sector ? sector.color : DOWNTRADE_UNASSIGNED_COLOR;
}

function renderDowntradeMapPins() {
  if (downtradeMarkerLayer) {
    downtradeMapInstance.removeLayer(downtradeMarkerLayer);
  }
  downtradeMarkerLayer = L.layerGroup();

  var skipped = 0;
  var hasSetores = downtradeCurrentStudy.sectors && downtradeCurrentStudy.sectors.length > 0;

  downtradeCurrentStudy.pdvRows.forEach(function (row) {
    if (!downtradeNaRegiao(row.UF, row.Cidade)) {
      return;
    }
    if (!isFilled(row.Latitude) || !isFilled(row.Longitude)) {
      skipped++;
      return;
    }

    var color = getDowntradeRowPinColor(row, hasSetores);

    L.circleMarker([row.Latitude, row.Longitude], {
      radius: 6,
      color: color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.85
    })
      .bindTooltip(escapeHtml(String(row["Nome PDV"] || "Loja")))
      .bindPopup(buildDowntradeStorePopupHtml(row, hasSetores))
      .on("click", function () {
        if (isDowntradeResumoPanelOpen() && downtradeResumoReportHandle && isFilled(row.SETOR_DOWNTRADE)) {
          downtradeResumoReportHandle.highlightSector(row.SETOR_DOWNTRADE);
        }
      })
      .addTo(downtradeMarkerLayer);
  });

  downtradeMarkerLayer.addTo(downtradeMapInstance);
  updateDowntradePinsWarning(skipped);
  renderDowntradeEmployeePins();
}

function updateDowntradePinsWarning(skippedCount) {
  var el = document.getElementById("downtrade-pins-warning");
  if (skippedCount > 0) {
    el.hidden = false;
    el.textContent = skippedCount + " loja(s) sem coordenadas não aparecem no mapa.";
  } else {
    el.hidden = true;
  }
}

function buildDowntradeStorePopupHtml(row, hasSetores) {
  var sectorLabel = "—";
  if (hasSetores && isFilled(row.SETOR_DOWNTRADE)) {
    var sector = downtradeCurrentStudy.sectors.filter(function (s) { return s.number === row.SETOR_DOWNTRADE; })[0];
    sectorLabel = sector ? (sector.rota || sector.label) : "—";
  }

  var fields = [
    { label: "Ponto de Venda", value: row["Nome PDV"] },
    { label: "Cluster", value: row.__CLUSTER },
    { label: "Setor / Rota", value: sectorLabel },
    { label: "Freq. mensal", value: row.FREQ_MENSAL },
    { label: "Tempo visita (h)", value: row.TEMPO_VISITA_CALC }
  ];

  var rowsHtml = fields.map(function (field) {
    var display = isFilled(field.value) ? escapeHtml(String(field.value)) : "—";
    return '<div class="store-popup-row"><span class="store-popup-label">' + escapeHtml(field.label) + '</span><span class="store-popup-value">' + display + "</span></div>";
  }).join("");

  return '<div class="store-popup">' + rowsHtml + "</div>";
}

function focusDowntradeSector(sector) {
  var coords = downtradeCurrentStudy.pdvRows
    .filter(function (row) { return row.SETOR_DOWNTRADE === sector.number; })
    .filter(function (row) { return isFilled(row.Latitude) && isFilled(row.Longitude); })
    .map(function (row) { return [row.Latitude, row.Longitude]; });

  if (coords.length === 0) {
    return;
  }

  if (downtradeSectorHighlightLayer) {
    downtradeMapInstance.removeLayer(downtradeSectorHighlightLayer);
  }
  downtradeSectorHighlightLayer = L.layerGroup();

  coords.forEach(function (coord) {
    L.circleMarker(coord, { radius: 13, color: sector.color, weight: 3, fillOpacity: 0, opacity: 0.9 }).addTo(downtradeSectorHighlightLayer);
  });
  downtradeSectorHighlightLayer.addTo(downtradeMapInstance);

  var panelOpen = isDowntradeResumoPanelOpen();
  var panelWidth = panelOpen ? document.getElementById("downtrade-resumo-panel").offsetWidth : 0;

  if (coords.length === 1) {
    downtradeMapInstance.setView(coords[0], Math.max(downtradeMapInstance.getZoom(), 13), { animate: true });
  } else {
    downtradeMapInstance.fitBounds(coords, { paddingTopLeft: [panelWidth + 30, 30], paddingBottomRight: [30, 30] });
  }
}

/* ---------- Desenhar (lasso selection) ---------- */

function initDowntradeDrawTool() {
  document.getElementById("downtrade-btn-desenhar").addEventListener("click", function () {
    setDowntradeDrawMode(!downtradeIsDrawMode);
  });
  document.getElementById("downtrade-btn-apagar").addEventListener("click", clearDowntradeDrawSelection);

  downtradeMapInstance.on("mousedown", onDowntradeDrawStart);
  downtradeMapInstance.on("mousemove", onDowntradeDrawMove);
  downtradeMapInstance.on("mouseup", onDowntradeDrawEnd);
}

function setDowntradeDrawMode(enabled) {
  if (enabled && downtradeIsMeasureMode) {
    setDowntradeMeasureMode(false);
  }
  downtradeIsDrawMode = enabled;
  downtradeIsDrawing = false;

  var button = document.getElementById("downtrade-btn-desenhar");
  button.classList.toggle("is-active", enabled);
  downtradeMapInstance.dragging[enabled ? "disable" : "enable"]();
  downtradeMapInstance.getContainer().style.cursor = enabled ? "crosshair" : "";
}

function onDowntradeDrawStart(event) {
  if (!downtradeIsDrawMode) return;
  if (downtradeDrawLayer) {
    downtradeMapInstance.removeLayer(downtradeDrawLayer);
  }
  downtradeIsDrawing = true;
  downtradeDrawPoints = [event.latlng];
  downtradeDrawLayer = L.polyline(downtradeDrawPoints, { color: "#1b1fd6", weight: 2, smoothFactor: 0 }).addTo(downtradeMapInstance);
}

function onDowntradeDrawMove(event) {
  if (!downtradeIsDrawMode || !downtradeIsDrawing || !downtradeDrawLayer) return;
  downtradeDrawPoints.push(event.latlng);
  downtradeDrawLayer.setLatLngs(downtradeDrawPoints);
}

function onDowntradeDrawEnd() {
  if (!downtradeIsDrawMode || !downtradeIsDrawing) return;
  downtradeIsDrawing = false;

  if (downtradeDrawPoints.length < 3) {
    clearDowntradeDrawSelection();
    setDowntradeDrawMode(false);
    return;
  }

  var firstPoint = downtradeDrawPoints[0];
  downtradeDrawPoints.push(L.latLng(firstPoint.lat, firstPoint.lng));
  if (downtradeDrawLayer) {
    downtradeMapInstance.removeLayer(downtradeDrawLayer);
  }
  downtradeDrawLayer = L.polygon(downtradeDrawPoints, { color: "#1b1fd6", weight: 2, fillColor: "#1b1fd6", fillOpacity: 0.12, smoothFactor: 0 }).addTo(downtradeMapInstance);

  var selectedRows = downtradeCurrentStudy.pdvRows.filter(function (row) {
    if (!isFilled(row.Latitude) || !isFilled(row.Longitude)) return false;
    return isDowntradePointInPolygon({ lat: row.Latitude, lng: row.Longitude }, downtradeDrawPoints);
  });

  downtradeLastSelectedRows = selectedRows;
  showDowntradeSelectionStats(selectedRows);
  setDowntradeDrawMode(false);
}

function isDowntradePointInPolygon(point, polygon) {
  var inside = false;
  for (var i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    var xi = polygon[i].lat, yi = polygon[i].lng;
    var xj = polygon[j].lat, yj = polygon[j].lng;
    var intersect = ((yi > point.lng) !== (yj > point.lng)) &&
      (point.lat < (xj - xi) * (point.lng - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function clearDowntradeDrawSelection() {
  if (downtradeDrawLayer) {
    downtradeMapInstance.removeLayer(downtradeDrawLayer);
    downtradeDrawLayer = null;
  }
  downtradeDrawPoints = [];
  downtradeLastSelectedRows = [];
  document.getElementById("downtrade-selection-stats").hidden = true;
}

function showDowntradeSelectionStats(selectedRows) {
  var el = document.getElementById("downtrade-selection-stats");
  if (selectedRows.length === 0) {
    el.hidden = false;
    el.textContent = "Nenhuma loja dentro da área desenhada.";
    return;
  }
  var totalHoras = selectedRows.reduce(function (sum, row) { return sum + (row.CARGA_MENSAL_PESO || 0); }, 0);
  el.hidden = false;
  el.textContent = selectedRows.length + " loja(s) selecionada(s) · " + (Math.round(totalHoras * 10) / 10) + "h mensais totais";
}

/* ---------- Dividir ---------- */

function initDowntradeDividirTool() {
  document.getElementById("downtrade-btn-dividir").addEventListener("click", runDowntradeDividirClick);
}

function runDowntradeDividirClick() {
  var qtd = Math.floor(Number(document.getElementById("downtrade-dividir-qtd").value));
  if (!qtd || qtd < 1) {
    window.alert("Informe uma quantidade válida de setores.");
    return;
  }
  if (downtradeLastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de dividir.');
    return;
  }
  if (downtradeLastSelectedRows.length < qtd) {
    window.alert("A seleção tem " + downtradeLastSelectedRows.length + " loja(s), menos que os " + qtd + " setor(es) pedidos.");
    return;
  }

  var affectedOldSectorNumbers = {};
  downtradeLastSelectedRows.forEach(function (row) {
    if (isFilled(row.SETOR_DOWNTRADE)) {
      affectedOldSectorNumbers[row.SETOR_DOWNTRADE] = true;
    }
  });

  var geoRows = downtradeLastSelectedRows.filter(function (row) { return !row.__SEM_COORD; });
  var groups = downtradeGrowBalancedGroups(geoRows, qtd);

  var nextNumber = downtradeCurrentStudy.sectors.reduce(function (max, s) { return Math.max(max, s.number); }, 0) + 1;
  var colorIndex = downtradeCurrentStudy.sectors.length;

  groups.forEach(function (groupRows) {
    if (groupRows.length === 0) return;
    groupRows.forEach(function (row) { row.SETOR_DOWNTRADE = nextNumber; });

    downtradeCurrentStudy.sectors.push({
      number: nextNumber,
      label: "Setor " + nextNumber,
      rota: "Setor " + nextNumber,
      colaborador: "",
      colaboradorId: null,
      uf: downtradeMostCommonUf(groupRows),
      color: DOWNTRADE_SECTOR_COLORS[colorIndex % DOWNTRADE_SECTOR_COLORS.length],
      cargaMensalTotal: downtradeRound1(groupRows.reduce(function (sum, r) { return sum + r.CARGA_MENSAL_PESO; }, 0)),
      storeCount: groupRows.length,
      radiusKm: downtradeComputeGroupRadiusKm(groupRows),
      attended: true,
      overloaded: false
    });
    colorIndex++;
    nextNumber++;
  });

  downtradeReconcileOldDowntradeSectors(Object.keys(affectedOldSectorNumbers).map(Number));
  downtradeCurrentStudy.roteirizado = false;

  persistDowntradeStudy();
  renderDowntradeMapPins();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }
  clearDowntradeDrawSelection();

  window.alert(groupRowsTotalCount(groups) + " loja(s) divididas em " + groups.length + " setor(es).");

  function groupRowsTotalCount(gs) {
    return gs.reduce(function (sum, g) { return sum + g.length; }, 0);
  }
}

/** Geographically compact split into `qtd` groups, via the same balanced
    Voronoi/Lloyd partition the automatic Setorização engine uses
    (downtradeVoronoiBalancedGroups, js/downtrade-sectorization.js) —
    every store is assigned to whichever of `qtd` spread-out centroids
    it's closest to, across the WHOLE selection at once and recomputed
    repeatedly, then rebalanced. This is genuinely two-dimensional, so it
    never depends on picking "the" widest axis the way a recursive
    1-axis split does — on real, unevenly-dense selections that kind of
    split can end up picking the SAME axis at every level (because
    density, not just shape, keeps one side of every cut heavier), which
    produces parallel bands no matter how many times it recurses.
    Dividir balances by STORE COUNT (not workload) — same "roughly
    rows.length/qtd stores each" contract the tool has always had.

    No radius gate is passed here on purpose: Dividir has always produced
    EXACTLY `qtd` groups from whatever the user lassoed, trusting their
    own judgment of the selection — unlike automatic Setorização's
    "Raio máximo de atendimento", which is a hard business rule.
    Passing that premissa's raioKm here would let the shared helper's
    radius safety net silently split a too-small `qtd` for a
    wide-spread selection into far MORE than `qtd` groups (most of them
    stray singletons) instead of the exact count the user asked for. */
function downtradeGrowBalancedGroups(rows, qtd) {
  if (qtd <= 1 || rows.length <= 1) {
    return [rows];
  }
  return downtradeVoronoiBalancedGroups(rows, qtd, Infinity, Infinity, function () { return 1; });
}

function downtradeReconcileOldDowntradeSectors(oldNumbers) {
  oldNumbers.forEach(function (oldNumber) {
    var sector = downtradeCurrentStudy.sectors.filter(function (s) { return s.number === oldNumber; })[0];
    if (!sector) return;
    var remainingRows = downtradeCurrentStudy.pdvRows.filter(function (row) { return row.SETOR_DOWNTRADE === oldNumber; });
    if (remainingRows.length === 0) {
      downtradeCurrentStudy.sectors = downtradeCurrentStudy.sectors.filter(function (s) { return s.number !== oldNumber; });
      return;
    }
    sector.storeCount = remainingRows.length;
    sector.cargaMensalTotal = downtradeRound1(remainingRows.reduce(function (sum, r) { return sum + r.CARGA_MENSAL_PESO; }, 0));
    sector.radiusKm = downtradeComputeGroupRadiusKm(remainingRows);
    sector.uf = downtradeMostCommonUf(remainingRows);
  });
}

/* ---------- Atribuir ao setor ---------- */

function initDowntradeAtribuirTool() {
  document.getElementById("downtrade-btn-atribuir").addEventListener("click", runDowntradeAtribuirClick);
}

function runDowntradeAtribuirClick() {
  var targetNumber = Math.floor(Number(document.getElementById("downtrade-atribuir-setor").value));
  if (!targetNumber || targetNumber < 1) {
    window.alert("Informe um número de setor válido.");
    return;
  }
  if (downtradeLastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de atribuir.');
    return;
  }

  var affectedOldSectorNumbers = {};
  downtradeLastSelectedRows.forEach(function (row) {
    if (isFilled(row.SETOR_DOWNTRADE) && row.SETOR_DOWNTRADE !== targetNumber) {
      affectedOldSectorNumbers[row.SETOR_DOWNTRADE] = true;
    }
  });

  var targetSector = downtradeCurrentStudy.sectors.filter(function (s) { return s.number === targetNumber; })[0];
  if (!targetSector) {
    targetSector = {
      number: targetNumber,
      label: "Setor " + targetNumber,
      rota: "Setor " + targetNumber,
      colaborador: "",
      colaboradorId: null,
      uf: "",
      color: DOWNTRADE_SECTOR_COLORS[downtradeCurrentStudy.sectors.length % DOWNTRADE_SECTOR_COLORS.length],
      cargaMensalTotal: 0,
      storeCount: 0,
      radiusKm: 0,
      attended: true,
      overloaded: false
    };
    downtradeCurrentStudy.sectors.push(targetSector);
  }

  var movedCount = downtradeLastSelectedRows.length;
  downtradeLastSelectedRows.forEach(function (row) { row.SETOR_DOWNTRADE = targetNumber; });

  var targetRows = downtradeCurrentStudy.pdvRows.filter(function (row) { return row.SETOR_DOWNTRADE === targetNumber; });
  targetSector.storeCount = targetRows.length;
  targetSector.cargaMensalTotal = downtradeRound1(targetRows.reduce(function (sum, r) { return sum + r.CARGA_MENSAL_PESO; }, 0));
  targetSector.radiusKm = downtradeComputeGroupRadiusKm(targetRows.filter(function (r) { return !r.__SEM_COORD; }));
  targetSector.uf = downtradeMostCommonUf(targetRows);

  downtradeReconcileOldDowntradeSectors(Object.keys(affectedOldSectorNumbers).map(Number));
  downtradeCurrentStudy.roteirizado = false;

  persistDowntradeStudy();
  renderDowntradeMapPins();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }
  clearDowntradeDrawSelection();

  window.alert(movedCount + " loja(s) atribuída(s) ao setor " + targetNumber + ".");
}

/* ---------- Medir distância ---------- */

function initDowntradeMeasureTool() {
  document.getElementById("downtrade-btn-medir").addEventListener("click", function () {
    setDowntradeMeasureMode(!downtradeIsMeasureMode);
  });
  downtradeMapInstance.on("click", onDowntradeMeasureClick);
}

function setDowntradeMeasureMode(enabled) {
  if (enabled && downtradeIsDrawMode) {
    setDowntradeDrawMode(false);
  }
  downtradeIsMeasureMode = enabled;
  downtradeMeasurePointA = null;
  var button = document.getElementById("downtrade-btn-medir");
  button.classList.toggle("is-active", enabled);
  downtradeMapInstance.getContainer().style.cursor = enabled ? "crosshair" : "";
  if (enabled) {
    clearDowntradeMeasureLayer();
    document.getElementById("downtrade-measure-stats").hidden = true;
  }
}

function onDowntradeMeasureClick(event) {
  if (!downtradeIsMeasureMode) return;
  if (!downtradeMeasurePointA) {
    downtradeMeasurePointA = event.latlng;
    return;
  }
  var pointB = event.latlng;
  clearDowntradeMeasureLayer();
  downtradeMeasureLayer = L.polyline([downtradeMeasurePointA, pointB], { color: "#eb6834", weight: 3, dashArray: "6,6" }).addTo(downtradeMapInstance);

  var distanceKm = haversineDistanceKm(downtradeMeasurePointA.lat, downtradeMeasurePointA.lng, pointB.lat, pointB.lng);
  var el = document.getElementById("downtrade-measure-stats");
  el.hidden = false;
  el.textContent = "Distância: " + (Math.round(distanceKm * 10) / 10) + " km";

  downtradeMeasurePointA = null;
}

function clearDowntradeMeasureLayer() {
  if (downtradeMeasureLayer) {
    downtradeMapInstance.removeLayer(downtradeMeasureLayer);
    downtradeMeasureLayer = null;
  }
}

/* ---------- Exportar ---------- */

function initDowntradeExportTool() {
  document.getElementById("downtrade-btn-exportar").addEventListener("click", function () {
    if (!downtradeCurrentStudy.roteirizado) {
      window.alert("Rode a Roteirização antes de exportar.");
      return;
    }
    var aoa = buildDowntradeExportAoA(downtradeCurrentStudy);
    var worksheet = XLSX.utils.aoa_to_sheet(aoa);
    var workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Downtrade");
    var safeName = String(downtradeCurrentStudy.studyName || "estudo").replace(/[\\/:*?"<>|]/g, "-");
    XLSX.writeFile(workbook, "EVER - Downtrade - " + safeName + ".xlsx");
  });
}

/* ---------- Resumo panel ---------- */

function isDowntradeResumoPanelOpen() {
  return document.getElementById("downtrade-resumo-panel").classList.contains("is-open");
}

function toggleDowntradeResumoPanel() {
  if (isDowntradeResumoPanelOpen()) {
    closeDowntradeResumoPanel();
  } else {
    openDowntradeResumoPanel();
  }
}

function openDowntradeResumoPanel() {
  closeDowntradeRoteirosPanel();
  document.getElementById("downtrade-resumo-panel").classList.add("is-open");
  renderDowntradeResumoContent();
  window.setTimeout(function () { downtradeMapInstance.invalidateSize(); }, 250);
}

function closeDowntradeResumoPanel() {
  document.getElementById("downtrade-resumo-panel").classList.remove("is-open");
  window.setTimeout(function () { downtradeMapInstance.invalidateSize(); }, 250);
}

function renderDowntradeResumoContent() {
  var container = document.getElementById("downtrade-resumo-table-wrap");
  downtradeResumoReportHandle = renderDowntradeReport(container, downtradeCurrentStudy, { onSectorClick: focusDowntradeSector });
}

/* ---------- Roteiros panel ---------- */

function isDowntradeRoteirosPanelOpen() {
  return document.getElementById("downtrade-roteiros-panel").classList.contains("is-open");
}

function toggleDowntradeRoteirosPanel() {
  if (isDowntradeRoteirosPanelOpen()) {
    closeDowntradeRoteirosPanel();
  } else {
    openDowntradeRoteirosPanel();
  }
}

function openDowntradeRoteirosPanel() {
  closeDowntradeResumoPanel();
  document.getElementById("downtrade-roteiros-panel").classList.add("is-open");
  renderDowntradeRoteirosContent();
  window.setTimeout(function () { downtradeMapInstance.invalidateSize(); }, 250);
}

function closeDowntradeRoteirosPanel() {
  document.getElementById("downtrade-roteiros-panel").classList.remove("is-open");
  window.setTimeout(function () { downtradeMapInstance.invalidateSize(); }, 250);
}

function renderDowntradeRoteirosContent() {
  var select = document.getElementById("downtrade-roteiros-setor-select");
  var previousValue = select.value;

  select.innerHTML = (downtradeCurrentStudy.sectors || []).map(function (sector) {
    return '<option value="' + sector.number + '">' + escapeHtml(sector.rota || sector.label) + "</option>";
  }).join("");

  if (downtradeCurrentStudy.sectors.some(function (s) { return String(s.number) === previousValue; })) {
    select.value = previousValue;
  }

  select.onchange = function () {
    populateDowntradeRoteirosDiaSelect();
    renderDowntradeRoteirosTable();
  };
  document.getElementById("downtrade-roteiros-semana-select").onchange = function () {
    populateDowntradeRoteirosDiaSelect();
    renderDowntradeRoteirosTable();
  };
  document.getElementById("downtrade-roteiros-dia-select").onchange = renderDowntradeRoteirosTable;

  populateDowntradeRoteirosDiaSelect();
  renderDowntradeRoteirosTable();
}

function getDowntradeSectorVisits(sectorNumber, week, day) {
  var items = [];
  downtradeCurrentStudy.pdvRows.forEach(function (row) {
    if (row.SETOR_DOWNTRADE !== sectorNumber || !row.DOWNTRADE_VISITAS) return;
    row.DOWNTRADE_VISITAS.forEach(function (visit) {
      if (isFilled(week) && visit.week !== week) return;
      if (day && visit.day !== day) return;
      items.push({ row: row, visit: visit });
    });
  });
  return items;
}

function populateDowntradeRoteirosDiaSelect() {
  var sectorNumber = Number(document.getElementById("downtrade-roteiros-setor-select").value);
  var week = Number(document.getElementById("downtrade-roteiros-semana-select").value);
  var diaSelect = document.getElementById("downtrade-roteiros-dia-select");
  var previousValue = diaSelect.value;

  var seen = {};
  getDowntradeSectorVisits(sectorNumber, week).forEach(function (item) { seen[item.visit.day] = true; });
  var days = DOWNTRADE_WEEK_DAYS.filter(function (day) { return seen[day]; });

  diaSelect.innerHTML = days.map(function (day) {
    return '<option value="' + escapeHtml(day) + '">' + escapeHtml(day) + "</option>";
  }).join("");

  if (days.indexOf(previousValue) !== -1) {
    diaSelect.value = previousValue;
  }
}

function renderDowntradeRoteirosTable() {
  var sectorNumber = Number(document.getElementById("downtrade-roteiros-setor-select").value);
  var week = Number(document.getElementById("downtrade-roteiros-semana-select").value);
  var day = document.getElementById("downtrade-roteiros-dia-select").value;
  var container = document.getElementById("downtrade-roteiros-table-wrap");

  var rows = getDowntradeSectorVisits(sectorNumber, week, day);
  if (rows.length === 0) {
    container.innerHTML = '<div class="empty-state">Nenhuma roteirização realizada ainda para esse setor/semana/dia.</div>';
    return;
  }

  rows.sort(function (a, b) { return (a.visit.order || 0) - (b.visit.order || 0); });

  var rowsHtml = rows.map(function (item) {
    return (
      "<tr>" +
      "<td>" + (item.visit.order || "") + "</td>" +
      "<td>" + escapeHtml(item.row["Nome PDV"] || "—") + "</td>" +
      "<td>" + escapeHtml(item.row.__CLUSTER || "—") + "</td>" +
      "<td>" + escapeHtml(item.visit.entrada || "—") + "</td>" +
      "<td>" + escapeHtml(item.visit.saida || "—") + "</td>" +
      "<td>" + (isFilled(item.visit.kmDeslocamento) ? item.visit.kmDeslocamento + " km" : "—") + "</td>" +
      "</tr>"
    );
  }).join("");

  container.innerHTML =
    '<table class="data-table"><thead><tr><th>Ordem</th><th>Ponto de Venda</th><th>Cluster</th><th>Entrada</th><th>Saída</th><th>KM</th></tr></thead>' +
    "<tbody>" + rowsHtml + "</tbody></table>";
}

/* ---------- Ver rota no mapa (Leaflet Routing Machine + OSRM) ---------- */

function getDowntradeSectorHomeLocation(sectorNumber) {
  var sector = (downtradeCurrentStudy.sectors || []).filter(function (s) { return s.number === sectorNumber; })[0];
  if (!sector || !isFilled(sector.colaboradorId)) {
    return null;
  }
  var employee = (downtradeCurrentStudy.employees || []).filter(function (e) { return e.CODIGO === sector.colaboradorId; })[0];
  if (!employee || !isFilled(employee.LATITUDE) || !isFilled(employee.LONGITUDE)) {
    return null;
  }
  return { latLng: L.latLng(employee.LATITUDE, employee.LONGITUDE), nome: String(employee["NOME COLABORADOR"] || "Colaborador") };
}

function showDowntradeRouteSummary(info) {
  var rows = [
    ["Setor / semana / dia", (info.sector.rota || info.sector.label) + " · Semana " + info.week + " · " + info.day],
    ["Lojas no dia", String(info.dayItems.length)],
    ["Distância percorrida", (Math.round(info.distanceKm * 10) / 10).toLocaleString("pt-BR") + " km"],
    ["Tempo de deslocamento", formatDowntradeDurationHm(info.travelHours)],
    ["Trechos de casa", info.home ? "Incluídos (" + escapeHtml(info.home.nome) + ")" : "Não incluídos — setor sem colaborador alocado"]
  ];
  document.getElementById("downtrade-route-summary-list").innerHTML = rows.map(function (pair) {
    return "<li><span>" + escapeHtml(pair[0]) + "</span><strong>" + pair[1] + "</strong></li>";
  }).join("");
  document.getElementById("downtrade-route-summary").hidden = false;
}

function hideDowntradeRouteSummary() {
  document.getElementById("downtrade-route-summary").hidden = true;
}

function formatDowntradeDurationHm(hours) {
  var totalMinutes = Math.round((hours || 0) * 60);
  var wholeHours = Math.floor(totalMinutes / 60);
  var minutes = totalMinutes % 60;
  if (wholeHours === 0) return minutes + " min";
  if (minutes === 0) return wholeHours + "h";
  return wholeHours + "h" + (minutes < 10 ? "0" + minutes : String(minutes));
}

function runDowntradeVerRotaClick() {
  var sectorNumber = Number(document.getElementById("downtrade-roteiros-setor-select").value);
  var week = Number(document.getElementById("downtrade-roteiros-semana-select").value);
  var day = document.getElementById("downtrade-roteiros-dia-select").value;

  if (!isFilled(sectorNumber) || !day) {
    window.alert("Escolha um setor, uma semana e um dia com lojas roteirizadas.");
    return;
  }

  var sector = (downtradeCurrentStudy.sectors || []).filter(function (s) { return s.number === sectorNumber; })[0];
  var dayItems = getDowntradeSectorVisits(sectorNumber, week, day).filter(function (item) {
    return isFilled(item.row.Latitude) && isFilled(item.row.Longitude);
  });
  dayItems.sort(function (a, b) { return (a.visit.order || 0) - (b.visit.order || 0); });

  if (dayItems.length < 2) {
    window.alert("São necessárias pelo menos 2 visitas com coordenadas nesse dia para desenhar uma rota.");
    return;
  }

  var home = getDowntradeSectorHomeLocation(sectorNumber);
  var waypoints = dayItems.map(function (item) { return L.latLng(item.row.Latitude, item.row.Longitude); });
  if (home) {
    waypoints.unshift(home.latLng);
    waypoints.push(home.latLng);
  }

  if (downtradeRoutingControl) {
    downtradeMapInstance.removeControl(downtradeRoutingControl);
    downtradeRoutingControl = null;
  }

  downtradeRoutingControl = L.Routing.control({
    waypoints: waypoints,
    router: L.Routing.osrmv1({ serviceUrl: "https://router.project-osrm.org/route/v1" }),
    routeWhileDragging: false,
    draggableWaypoints: false,
    addWaypoints: false,
    fitSelectedRoutes: true,
    show: false,
    lineOptions: { styles: [{ color: "#1b1fd6", weight: 4, opacity: 0.85 }] },
    createMarker: function (index) {
      var lastIndex = waypoints.length - 1;
      if (home && (index === 0 || index === lastIndex)) {
        return L.marker(waypoints[index], {
          icon: L.divIcon({ className: "route-home-marker", html: "🏠", iconSize: [26, 26], iconAnchor: [13, 13] })
        }).bindTooltip((index === 0 ? "Saída de casa — " : "Retorno para casa — ") + escapeHtml(home.nome));
      }
      var storeIndex = home ? index - 1 : index;
      var row = dayItems[storeIndex].row;
      return L.marker(waypoints[index], {
        icon: L.divIcon({ className: "route-order-marker", html: String(storeIndex + 1), iconSize: [24, 24], iconAnchor: [12, 12] })
      }).bindTooltip(String(storeIndex + 1) + "º - " + escapeHtml(String(row["Nome PDV"] || "Loja")));
    }
  }).addTo(downtradeMapInstance);

  downtradeRoutingControl.on("routesfound", function (event) {
    var route = event.routes && event.routes[0];
    if (!route || !route.summary) return;
    showDowntradeRouteSummary({
      sector: sector || { number: sectorNumber, label: "Setor " + sectorNumber },
      week: week,
      day: day,
      dayItems: dayItems,
      home: home,
      distanceKm: route.summary.totalDistance / 1000,
      travelHours: route.summary.totalTime / 3600
    });
  });

  downtradeRoutingControl.on("routingerror", function () {
    hideDowntradeRouteSummary();
    window.alert("Não foi possível calcular a rota pelas vias (serviço OSRM indisponível ou limite de uso atingido). Tente novamente em instantes.");
  });
}

/* ---------- Alocação de equipe ---------- */

function initDowntradeAlocacaoTool() {
  document.getElementById("downtrade-btn-alocar").addEventListener("click", runDowntradeAlocarClick);
  document.getElementById("downtrade-toggle-colaboradores").addEventListener("change", function (event) {
    if (downtradeEmployeeLayer) {
      if (event.target.checked) {
        downtradeEmployeeLayer.addTo(downtradeMapInstance);
      } else {
        downtradeMapInstance.removeLayer(downtradeEmployeeLayer);
      }
    }
  });
}

function runDowntradeAlocarClick() {
  if (!downtradeCurrentStudy.sectors || downtradeCurrentStudy.sectors.length === 0) {
    window.alert("Rode a Setorização antes de alocar equipe.");
    return;
  }
  var maxRadiusKm = Number(document.getElementById("downtrade-raio-colaborador").value) || 0;
  var result = runDowntradeAlocacaoAutomatica(downtradeCurrentStudy.pdvRows, downtradeCurrentStudy.sectors, downtradeCurrentStudy.employees || [], maxRadiusKm);

  persistDowntradeStudy();
  renderDowntradeEmployeePins();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }

  window.alert(result.allocatedCount + " colaborador(es) alocado(s). " + result.skippedCount + " sem setor compatível dentro do raio.");
}

function renderDowntradeEmployeePins() {
  if (downtradeEmployeeLayer) {
    downtradeMapInstance.removeLayer(downtradeEmployeeLayer);
  }
  downtradeEmployeeLayer = L.layerGroup();

  var employees = downtradeCurrentStudy.employees || [];
  employees.forEach(function (employee) {
    if (!isFilled(employee.LATITUDE) || !isFilled(employee.LONGITUDE)) return;

    var assignedSector = getDowntradeEmployeeAssignedSector(downtradeCurrentStudy.sectors, employee);
    var color = assignedSector ? assignedSector.color : "#9aa0ad";

    L.marker([employee.LATITUDE, employee.LONGITUDE], {
      icon: L.divIcon({ className: "", html: '<div style="width:14px;height:14px;border-radius:50%;background:' + color + ';border:2px solid white;box-shadow:0 0 0 1px ' + color + ';"></div>', iconSize: [16, 16], iconAnchor: [8, 8] })
    })
      .bindPopup(buildDowntradeEmployeePopupHtml(employee, assignedSector))
      .addTo(downtradeEmployeeLayer);
  });

  if (document.getElementById("downtrade-toggle-colaboradores").checked) {
    downtradeEmployeeLayer.addTo(downtradeMapInstance);
  }
}

function buildDowntradeEmployeePopupHtml(employee, assignedSector) {
  var options = getEligibleDowntradeSectorsForEmployee(
    downtradeCurrentStudy.pdvRows,
    downtradeCurrentStudy.sectors,
    employee,
    Number(document.getElementById("downtrade-raio-colaborador").value) || Infinity
  );

  var selectHtml = '<select class="text-input downtrade-employee-sector-select" data-codigo="' + employee.CODIGO + '"><option value="">Sem setor</option>' +
    options.map(function (sector) {
      var selected = assignedSector && assignedSector.number === sector.number ? " selected" : "";
      return '<option value="' + sector.number + '"' + selected + ">" + escapeHtml(sector.rota || sector.label) + "</option>";
    }).join("") + "</select>";

  return (
    '<div class="store-popup">' +
    '<div class="store-popup-row"><span class="store-popup-label">Colaborador</span><span class="store-popup-value">' + escapeHtml(String(employee["NOME COLABORADOR"] || "—")) + "</span></div>" +
    '<div class="store-popup-row"><span class="store-popup-label">Setor atual</span><span class="store-popup-value">' + escapeHtml(assignedSector ? (assignedSector.rota || assignedSector.label) : "—") + "</span></div>" +
    '<div class="store-popup-row">' + selectHtml + "</div>" +
    '<button type="button" class="btn btn-secondary btn-sm downtrade-employee-assign-btn" data-codigo="' + employee.CODIGO + '" style="margin-top:8px;width:100%;">Atribuir</button>' +
    "</div>"
  );
}

document.addEventListener("click", function (event) {
  var button = event.target.closest(".downtrade-employee-assign-btn");
  if (!button || !downtradeCurrentStudy) {
    return;
  }
  var codigo = Number(button.dataset.codigo);
  var employee = (downtradeCurrentStudy.employees || []).filter(function (e) { return e.CODIGO === codigo; })[0];
  if (!employee) {
    return;
  }
  var popupEl = button.closest(".leaflet-popup-content");
  var select = popupEl ? popupEl.querySelector(".downtrade-employee-sector-select") : null;
  var sectorNumber = select && select.value ? Number(select.value) : null;

  if (sectorNumber) {
    assignDowntradeEmployeeToSector(downtradeCurrentStudy.sectors, employee, sectorNumber);
  } else {
    clearDowntradeEmployeeAssignment(downtradeCurrentStudy.sectors, employee);
  }

  persistDowntradeStudy();
  downtradeMapInstance.closePopup();
  renderDowntradeEmployeePins();
  renderDowntradeMapPins();
  if (isDowntradeResumoPanelOpen()) {
    renderDowntradeResumoContent();
  }
});
