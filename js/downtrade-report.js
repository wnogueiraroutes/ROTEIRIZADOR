/* =========================================================
   EVER Routing System - Downtrade (coleta de pedidos)
   Resumo panel: KPI tiles + sortable/filterable sector table.
   Same visual pattern as js/sector-report.js/js/vendas-
   report.js (kpi-panel, kpi-tile, report-filter-bar, data-
   table classes), but its own independent implementation —
   no VT/Motorizado duality here (every colaborador is
   motorized), so no Modal column/filter; Cluster takes that
   slot instead, plus the 2 new KM/cost KPI tiles the user
   asked for.
   ========================================================= */

var DOWNTRADE_REPORT_COLUMNS = [
  { key: "uf", label: "UF", sortable: true },
  { key: "rota", label: "Setor / Rota", sortable: true },
  { key: "colaboradorNome", label: "Colaborador", sortable: false },
  { key: "color", label: "Cor", sortable: false },
  { key: "storeCount", label: "Qtd. Lojas", sortable: true },
  { key: "cargaMensalTotal", label: "Carga Mensal (h)", sortable: true },
  { key: "overloaded", label: "Sobrecarga", sortable: true },
  { key: "radiusKm", label: "Raio (km)", sortable: true },
  { key: "visitasNaoAlocadas", label: "Visitas Não Alocadas", sortable: true },
  { key: "kmTotalMes", label: "KM no Mês", sortable: true },
  { key: "custoTotalMes", label: "Custo no Mês (R$)", sortable: true }
];

function computeDowntradeKpis(study) {
  var sectors = study.sectors || [];
  var totalStores = study.pdvRows.length;
  var attendedSectors = sectors.filter(function (s) { return s.attended; });
  var notAttendedSectors = sectors.filter(function (s) { return !s.attended; });
  var attendedStores = attendedSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);
  var notAttendedStores = notAttendedSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);
  var overloadedSectors = sectors.filter(function (s) { return s.overloaded; });
  var overloadedStores = overloadedSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);

  var kmTotalMes = sectors.reduce(function (sum, s) { return sum + (s.kmTotalMes || 0); }, 0);
  var custoTotalMes = sectors.reduce(function (sum, s) { return sum + (s.custoTotalMes || 0); }, 0);
  var visitasNaoAlocadas = sectors.reduce(function (sum, s) { return sum + (s.visitasNaoAlocadas || 0); }, 0);

  function pct(part, total) {
    return total > 0 ? Math.round((part / total) * 100) : 0;
  }

  return {
    totalSectors: sectors.length,
    totalStores: totalStores,
    attendedSectors: attendedSectors.length,
    attendedStores: attendedStores,
    pctAttended: pct(attendedStores, totalStores),
    notAttendedSectors: notAttendedSectors.length,
    notAttendedStores: notAttendedStores,
    pctNotAttended: pct(notAttendedStores, totalStores),
    overloadedSectors: overloadedSectors.length,
    overloadedStores: overloadedStores,
    pctOverloaded: pct(overloadedStores, totalStores),
    kmTotalMes: Math.round(kmTotalMes * 10) / 10,
    custoTotalMes: Math.round(custoTotalMes * 100) / 100,
    visitasNaoAlocadas: visitasNaoAlocadas
  };
}

function renderDowntradeReport(container, study, options) {
  var state = {
    sort: { key: "uf", dir: "asc" },
    filters: { uf: "", busca: "", cluster: "", overloaded: "" }
  };

  container.innerHTML =
    '<div class="kpi-panel" id="dr-kpi-panel"></div>' +
    '<div class="report-filter-bar" id="dr-filter-bar"></div>' +
    '<div class="table-wrap" id="dr-table-wrap"></div>';

  var kpiPanel = container.querySelector("#dr-kpi-panel");
  var filterBar = container.querySelector("#dr-filter-bar");
  var tableWrap = container.querySelector("#dr-table-wrap");

  buildDowntradeFilterBar(filterBar, state, study, renderTable);
  renderKpis();
  renderTable();

  function highlightSector(sectorNumber) {
    var rowEl = tableWrap.querySelector('tr[data-sector-number="' + sectorNumber + '"]');
    if (!rowEl) return;
    rowEl.scrollIntoView({ block: "center", behavior: "smooth" });
    rowEl.classList.add("is-highlighted");
    window.setTimeout(function () {
      rowEl.classList.remove("is-highlighted");
    }, 2000);
  }

  function renderKpis() {
    kpiPanel.innerHTML = buildDowntradeKpiHtml(computeDowntradeKpis(study));
  }

  function getVisibleSectors() {
    return applyDowntradeFiltersAndSort(study.sectors || [], study.pdvRows, state);
  }

  function renderTable() {
    var sectors = getVisibleSectors();
    var resultsLabel = filterBar.querySelector("#dr-results-count");
    if (resultsLabel) {
      resultsLabel.textContent = sectors.length + " resultado(s)";
    }

    if (!study.sectors || study.sectors.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">Nenhuma setorização realizada ainda. Preencha as premissas e clique em "Setorizar".</div>';
      return;
    }
    if (sectors.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">Nenhum setor encontrado com esse filtro.</div>';
      return;
    }

    tableWrap.innerHTML =
      '<table class="data-table">' +
      "<thead><tr>" + DOWNTRADE_REPORT_COLUMNS.map(buildHeaderCellHtml).join("") + "</tr></thead>" +
      '<tbody id="dr-tbody"></tbody>' +
      "</table>";

    tableWrap.querySelectorAll(".sortable-th").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.dataset.key;
        if (state.sort.key === key) {
          state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
        } else {
          state.sort.key = key;
          state.sort.dir = "asc";
        }
        renderTable();
      });
    });

    var tbody = tableWrap.querySelector("#dr-tbody");
    tbody.innerHTML = sectors.map(buildRowHtml).join("");

    var rowEls = tbody.querySelectorAll("tr");
    sectors.forEach(function (sector, index) {
      rowEls[index].addEventListener("click", function () {
        if (options && options.onSectorClick) {
          options.onSectorClick(sector);
        }
      });
    });
  }

  function buildHeaderCellHtml(column) {
    if (!column.sortable) {
      return "<th>" + escapeHtml(column.label) + "</th>";
    }
    var indicator = state.sort.key === column.key ? (state.sort.dir === "asc" ? " ▲" : " ▼") : "";
    return '<th class="sortable-th" data-key="' + column.key + '">' + escapeHtml(column.label) + indicator + "</th>";
  }

  function buildRowHtml(sector) {
    return (
      '<tr data-sector-number="' + sector.number + '">' +
      "<td>" + escapeHtml(sector.uf || "—") + "</td>" +
      "<td>" + escapeHtml(sector.rota || sector.label) + "</td>" +
      "<td>" + escapeHtml(sector.colaboradorNome || sector.colaborador || "—") + "</td>" +
      '<td><span class="color-swatch" style="background-color:' + escapeHtml(sector.color) + ';"></span></td>' +
      "<td>" + sector.storeCount + "</td>" +
      "<td>" + formatDowntradeHours(sector.cargaMensalTotal) + "</td>" +
      "<td>" + (sector.overloaded ? '<span style="color:#b3261e;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "<td>" + (isFilled(sector.radiusKm) ? sector.radiusKm + " km" : "—") + "</td>" +
      "<td>" + (sector.visitasNaoAlocadas > 0 ? '<span style="color:#b3261e;font-weight:700;">' + sector.visitasNaoAlocadas + "</span>" : "0") + "</td>" +
      "<td>" + (isFilled(sector.kmTotalMes) ? sector.kmTotalMes + " km" : "—") + "</td>" +
      "<td>" + (isFilled(sector.custoTotalMes) ? formatDowntradeCurrency(sector.custoTotalMes) : "—") + "</td>" +
      "</tr>"
    );
  }

  return { highlightSector: highlightSector };
}

function applyDowntradeFiltersAndSort(sectors, pdvRows, state) {
  var clusterBySector = {};
  if (state.filters.cluster) {
    (pdvRows || []).forEach(function (row) {
      if (isFilled(row.SETOR_DOWNTRADE)) {
        clusterBySector[row.SETOR_DOWNTRADE] = clusterBySector[row.SETOR_DOWNTRADE] || {};
        clusterBySector[row.SETOR_DOWNTRADE][row.__CLUSTER] = true;
      }
    });
  }

  var filtered = sectors.filter(function (sector) {
    var f = state.filters;
    if (f.uf && sector.uf !== f.uf) return false;
    if (f.busca && (sector.rota || sector.label).toLowerCase().indexOf(f.busca.toLowerCase()) === -1) return false;
    if (f.overloaded === "sim" && !sector.overloaded) return false;
    if (f.overloaded === "nao" && sector.overloaded) return false;
    if (f.cluster) {
      var clusters = clusterBySector[sector.number];
      if (!clusters || !clusters[f.cluster]) return false;
    }
    return true;
  });

  var key = state.sort.key;
  var dir = state.sort.dir === "asc" ? 1 : -1;

  filtered.sort(function (a, b) {
    var av = a[key];
    var bv = b[key];
    if (typeof av === "boolean") {
      return (Number(av) - Number(bv)) * dir;
    }
    var aEmpty = av === null || av === undefined || av === "";
    var bEmpty = bv === null || bv === undefined || bv === "";
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    if (typeof av === "string") {
      return av.localeCompare(bv, "pt-BR") * dir;
    }
    return (av - bv) * dir;
  });

  return filtered;
}

function buildDowntradeFilterBar(container, state, study, onChange) {
  var ufValues = {};
  (study.sectors || []).forEach(function (sector) {
    if (isFilled(sector.uf)) {
      ufValues[sector.uf] = true;
    }
  });
  var ufOptions = Object.keys(ufValues).sort(function (a, b) { return a.localeCompare(b, "pt-BR"); }).map(function (uf) {
    return '<option value="' + escapeHtml(uf) + '">' + escapeHtml(uf) + "</option>";
  }).join("");

  var clusterOptions = DOWNTRADE_CLUSTER_KEYS.map(function (cluster) {
    return '<option value="' + escapeHtml(cluster) + '">' + escapeHtml(cluster) + "</option>";
  }).join("");

  container.innerHTML =
    '<div class="report-filter-grid">' +
    '<div class="filter-field"><label>UF</label><select id="dr-f-uf" class="text-input"><option value="">Todas</option>' + ufOptions + "</select></div>" +
    '<div class="filter-field"><label>Setor / Rota</label><input id="dr-f-busca" type="text" class="text-input" placeholder="Buscar..." /></div>' +
    '<div class="filter-field"><label>Cluster</label><select id="dr-f-cluster" class="text-input"><option value="">Todos</option>' + clusterOptions + "</select></div>" +
    '<div class="filter-field"><label>Sobrecarga</label><select id="dr-f-overloaded" class="text-input"><option value="">Todos</option><option value="sim">Sim</option><option value="nao">Não</option></select></div>' +
    "</div>" +
    '<div class="filter-actions">' +
    '<button type="button" id="dr-f-clear" class="btn btn-secondary">Limpar</button>' +
    '<span class="filter-summary" id="dr-results-count"></span>' +
    "</div>";

  container.querySelector("#dr-f-uf").addEventListener("change", function (e) {
    state.filters.uf = e.target.value;
    onChange();
  });
  container.querySelector("#dr-f-busca").addEventListener("input", function (e) {
    state.filters.busca = e.target.value;
    onChange();
  });
  container.querySelector("#dr-f-cluster").addEventListener("change", function (e) {
    state.filters.cluster = e.target.value;
    onChange();
  });
  container.querySelector("#dr-f-overloaded").addEventListener("change", function (e) {
    state.filters.overloaded = e.target.value;
    onChange();
  });
  container.querySelector("#dr-f-clear").addEventListener("click", function () {
    state.filters = { uf: "", busca: "", cluster: "", overloaded: "" };
    container.querySelector("#dr-f-uf").value = "";
    container.querySelector("#dr-f-busca").value = "";
    container.querySelector("#dr-f-cluster").value = "";
    container.querySelector("#dr-f-overloaded").value = "";
    onChange();
  });
}

function buildDowntradeKpiHtml(kpis) {
  return (
    '<div class="kpi-tile kpi-tile-total">' +
    buildDowntradeKpiTileInner("Total de setores:", kpis.totalSectors + " setores (" + kpis.totalStores + " lojas)", 100, "#2a78d6") +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("Atendidos:", kpis.attendedSectors + " setores (" + kpis.attendedStores + " lojas)", kpis.pctAttended, "#0d9488") + "</div>" +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("Não atendidos:", kpis.notAttendedSectors + " setores (" + kpis.notAttendedStores + " lojas)", kpis.pctNotAttended, "#d03b3b") + "</div>" +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("Sobrecarregados:", kpis.overloadedSectors + " setores (" + kpis.overloadedStores + " lojas)", kpis.pctOverloaded, "#eb6834") + "</div>" +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("Visitas não alocadas:", String(kpis.visitasNaoAlocadas), kpis.visitasNaoAlocadas > 0 ? 100 : 0, "#8f00ff") + "</div>" +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("KM total rodado no mês:", formatDowntradeKm(kpis.kmTotalMes), 100, "#2a78d6") + "</div>" +
    '<div class="kpi-tile">' + buildDowntradeKpiTileInner("Custo total estimado:", formatDowntradeCurrency(kpis.custoTotalMes), 100, "#0d9488") + "</div>" +
    "</div>"
  );
}

function buildDowntradeKpiTileInner(label, value, pct, color) {
  return (
    '<div class="kpi-tile-text">' +
    '<span class="kpi-tile-label">' + escapeHtml(label) + "</span>" +
    '<span class="kpi-tile-value">' + escapeHtml(value) + "</span>" +
    "</div>" +
    '<div class="kpi-meter">' +
    '<div class="kpi-meter-track"><div class="kpi-meter-fill" style="width:' + pct + "%; background-color:" + color + ';"></div></div>' +
    '<span class="kpi-meter-pct">' + pct + "%</span>" +
    "</div>"
  );
}

function formatDowntradeHours(value) {
  return (Math.round((value || 0) * 10) / 10) + "h";
}

function formatDowntradeKm(value) {
  return (value || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " km";
}

function formatDowntradeCurrency(value) {
  return "R$ " + (value || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
