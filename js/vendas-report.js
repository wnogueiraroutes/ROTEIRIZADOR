/* =========================================================
   EVER Routing System - Roteirização Vendas
   Resumo panel: KPI tiles + sortable/filterable sector table.
   Visual pattern matches js/sector-report.js (same CSS classes:
   kpi-panel, kpi-tile, report-filter-bar, data-table) but this
   is its own implementation, independent of that file.
   ========================================================= */

var VENDAS_REPORT_COLUMNS = [
  { key: "macro", label: "Macro Regional", sortable: true },
  { key: "uf", label: "UF", sortable: true },
  { key: "rota", label: "Setor / Rota", sortable: true },
  { key: "colaborador", label: "Colaborador", sortable: false },
  { key: "perfil", label: "Perfil", sortable: true },
  { key: "color", label: "Cor", sortable: false },
  { key: "storeCount", label: "Qtd. Lojas", sortable: true },
  { key: "hoursTotal", label: "Horas Total", sortable: true },
  { key: "overloaded", label: "Sobrecarga", sortable: true },
  { key: "radiusKm", label: "Raio (km)", sortable: true },
  { key: "raioExcedido", label: "Raio Excedido", sortable: true },
  { key: "cargaAumentada", label: "Carga Aumentada", sortable: true },
  { key: "escalaEspecialML", label: "Escala Magazine Luiza", sortable: true },
  { key: "temQuinzenal", label: "Tem Loja Quinzenal", sortable: true }
];

function computeVendasKpis(study) {
  var sectors = study.setores || [];
  var totalStores = study.pdvRows.length;
  var excludedStores = study.pdvRows.filter(function (r) { return r.__EXCLUIDA_ESTOQUE; }).length;
  var overloadedSectors = sectors.filter(function (s) { return s.overloaded; });
  var overloadedStores = overloadedSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);
  var raioExcedidoSectors = sectors.filter(function (s) { return s.raioExcedido; });
  var raioExcedidoStores = raioExcedidoSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);
  var cargaAumentadaSectors = sectors.filter(function (s) { return s.cargaAumentada; });
  var cargaAumentadaStores = cargaAumentadaSectors.reduce(function (sum, s) { return sum + s.storeCount; }, 0);

  function pct(part, total) {
    return total > 0 ? Math.round((part / total) * 100) : 0;
  }

  return {
    totalSectors: sectors.length,
    totalStores: totalStores,
    consideredStores: totalStores - excludedStores,
    excludedStores: excludedStores,
    pctExcluded: pct(excludedStores, totalStores),
    overloadedSectors: overloadedSectors.length,
    overloadedStores: overloadedStores,
    pctOverloaded: pct(overloadedStores, totalStores),
    raioExcedidoSectors: raioExcedidoSectors.length,
    raioExcedidoStores: raioExcedidoStores,
    pctRaioExcedido: pct(raioExcedidoStores, totalStores),
    cargaAumentadaSectors: cargaAumentadaSectors.length,
    cargaAumentadaStores: cargaAumentadaStores,
    pctCargaAumentada: pct(cargaAumentadaStores, totalStores)
  };
}

function renderVendasReport(container, study, options) {
  var state = {
    sort: { key: "macro", dir: "asc" },
    filters: { macro: "", busca: "", sobrecarga: "", raioExcedido: "", cargaAumentada: "", perfil: "" }
  };

  container.innerHTML =
    '<div class="kpi-panel" id="vr-kpi-panel"></div>' +
    '<div class="report-filter-bar" id="vr-filter-bar"></div>' +
    '<div class="table-wrap" id="vr-table-wrap"></div>';

  var kpiPanel = container.querySelector("#vr-kpi-panel");
  var filterBar = container.querySelector("#vr-filter-bar");
  var tableWrap = container.querySelector("#vr-table-wrap");

  buildVendasFilterBar(filterBar, state, study, renderTable);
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
    kpiPanel.innerHTML = buildVendasKpiHtml(computeVendasKpis(study));
  }

  function getVisibleSectors() {
    return applyVendasFiltersAndSort(study.setores || [], state);
  }

  function renderTable() {
    var sectors = getVisibleSectors();
    var resultsLabel = filterBar.querySelector("#vr-results-count");
    if (resultsLabel) {
      resultsLabel.textContent = sectors.length + " resultado(s)";
    }

    if (!study.setores || study.setores.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">Nenhuma setorização realizada ainda. Preencha as premissas e clique em "Setorizar".</div>';
      return;
    }
    if (sectors.length === 0) {
      tableWrap.innerHTML = '<div class="empty-state">Nenhum setor encontrado com esse filtro.</div>';
      return;
    }

    tableWrap.innerHTML =
      '<table class="data-table">' +
      "<thead><tr>" + VENDAS_REPORT_COLUMNS.map(buildHeaderCellHtml).join("") + "</tr></thead>" +
      '<tbody id="vr-tbody"></tbody>' +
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

    var tbody = tableWrap.querySelector("#vr-tbody");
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
      "<td>" + escapeHtml(sector.macro || "—") + "</td>" +
      "<td>" + escapeHtml(sector.uf || "—") + "</td>" +
      "<td>" + escapeHtml(sector.rota || sector.label) + (sector.setorReplicado ? ' <span class="field-hint">(setor da planilha)</span>' : "") + (sector.semHcDeclarado ? ' <span class="field-hint">(sem HC declarado)</span>' : "") + (sector.hcAcimaNecessario ? ' <span class="field-hint">(HC acima do necessário)</span>' : "") + (sector.hcInsuficiente ? ' <span class="field-hint">(HC insuficiente — dividido por cidade)</span>' : "") + "</td>" +
      "<td>" + escapeHtml(sector.colaborador || "—") + "</td>" +
      "<td>" + escapeHtml(sector.perfil || "—") + "</td>" +
      '<td><span class="color-swatch" style="background-color:' + escapeHtml(sector.color) + ';"></span></td>' +
      "<td>" + sector.storeCount + "</td>" +
      "<td>" + formatVendasHours(sector.hoursTotal) + "</td>" +
      "<td>" + (sector.overloaded ? '<span style="color:#b3261e;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "<td>" + (isFilled(sector.radiusKm) ? sector.radiusKm + " km" : "—") + "</td>" +
      "<td>" + (sector.raioExcedido ? '<span style="color:#b3261e;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "<td>" + (sector.cargaAumentada ? '<span style="color:#8f00ff;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "<td>" + (sector.escalaEspecialML ? '<span style="color:#0d6efd;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "<td>" + (sector.temQuinzenal ? '<span style="color:#0d9488;font-weight:700;">Sim</span>' : "Não") + "</td>" +
      "</tr>"
    );
  }

  return { highlightSector: highlightSector };
}

function applyVendasFiltersAndSort(sectors, state) {
  var filtered = sectors.filter(function (sector) {
    var f = state.filters;
    if (f.macro && sector.macro !== f.macro) return false;
    if (f.busca && (sector.rota || sector.label).toLowerCase().indexOf(f.busca.toLowerCase()) === -1) return false;
    if (f.sobrecarga === "sim" && !sector.overloaded) return false;
    if (f.sobrecarga === "nao" && sector.overloaded) return false;
    if (f.raioExcedido === "sim" && !sector.raioExcedido) return false;
    if (f.raioExcedido === "nao" && sector.raioExcedido) return false;
    if (f.cargaAumentada === "sim" && !sector.cargaAumentada) return false;
    if (f.cargaAumentada === "nao" && sector.cargaAumentada) return false;
    if (f.perfil && sector.perfil !== f.perfil) return false;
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

function buildVendasFilterBar(container, state, study, onChange) {
  var macroOptions = VENDAS_MACRO_KEYS.concat([VENDAS_UNMAPPED_MACRO]).map(function (macro) {
    return '<option value="' + escapeHtml(macro) + '">' + escapeHtml(macro) + "</option>";
  }).join("");

  container.innerHTML =
    '<div class="report-filter-grid">' +
    '<div class="filter-field"><label>Macro Regional</label><select id="vr-f-macro" class="text-input"><option value="">Todos</option>' + macroOptions + "</select></div>" +
    '<div class="filter-field"><label>Setor / Rota</label><input id="vr-f-busca" type="text" class="text-input" placeholder="Buscar..." /></div>' +
    '<div class="filter-field"><label>Sobrecarga</label><select id="vr-f-sobrecarga" class="text-input"><option value="">Todos</option><option value="sim">Sim</option><option value="nao">Não</option></select></div>' +
    '<div class="filter-field"><label>Raio Excedido</label><select id="vr-f-raio" class="text-input"><option value="">Todos</option><option value="sim">Sim</option><option value="nao">Não</option></select></div>' +
    '<div class="filter-field"><label>Carga Aumentada</label><select id="vr-f-carga" class="text-input"><option value="">Todos</option><option value="sim">Sim</option><option value="nao">Não</option></select></div>' +
    '<div class="filter-field"><label>Perfil</label><select id="vr-f-perfil" class="text-input"><option value="">Todos</option>' + VENDAS_PERFIL_KEYS.map(function (key) { return '<option value="' + escapeHtml(key) + '">' + escapeHtml(key) + "</option>"; }).join("") + "</select></div>" +
    "</div>" +
    '<div class="filter-actions">' +
    '<button type="button" id="vr-f-clear" class="btn btn-secondary">Limpar</button>' +
    '<span class="filter-summary" id="vr-results-count"></span>' +
    "</div>";

  container.querySelector("#vr-f-macro").addEventListener("change", function (e) {
    state.filters.macro = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-busca").addEventListener("input", function (e) {
    state.filters.busca = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-sobrecarga").addEventListener("change", function (e) {
    state.filters.sobrecarga = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-raio").addEventListener("change", function (e) {
    state.filters.raioExcedido = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-carga").addEventListener("change", function (e) {
    state.filters.cargaAumentada = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-perfil").addEventListener("change", function (e) {
    state.filters.perfil = e.target.value;
    onChange();
  });
  container.querySelector("#vr-f-clear").addEventListener("click", function () {
    state.filters = { macro: "", busca: "", sobrecarga: "", raioExcedido: "", cargaAumentada: "", perfil: "" };
    container.querySelector("#vr-f-macro").value = "";
    container.querySelector("#vr-f-busca").value = "";
    container.querySelector("#vr-f-sobrecarga").value = "";
    container.querySelector("#vr-f-raio").value = "";
    container.querySelector("#vr-f-carga").value = "";
    container.querySelector("#vr-f-perfil").value = "";
    onChange();
  });
}

function buildVendasKpiHtml(kpis) {
  return (
    '<div class="kpi-tile kpi-tile-total">' +
    buildVendasKpiTileInner("Total de setores:", kpis.totalSectors + " setores (" + kpis.consideredStores + " lojas roteirizáveis)", 100, "#2a78d6") +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildVendasKpiTileInner("Excluídas por estoque:", kpis.excludedStores + " loja(s)", kpis.pctExcluded, "#d03b3b") + "</div>" +
    '<div class="kpi-tile">' + buildVendasKpiTileInner("Setores sobrecarregados:", kpis.overloadedSectors + " setores (" + kpis.overloadedStores + " lojas)", kpis.pctOverloaded, "#eb6834") + "</div>" +
    "</div>" +
    '<div class="kpi-tile-row">' +
    '<div class="kpi-tile">' + buildVendasKpiTileInner("Raio excedido:", kpis.raioExcedidoSectors + " setores (" + kpis.raioExcedidoStores + " lojas)", kpis.pctRaioExcedido, "#8f00ff") + "</div>" +
    '<div class="kpi-tile">' + buildVendasKpiTileInner("Carga aumentada:", kpis.cargaAumentadaSectors + " setores (" + kpis.cargaAumentadaStores + " loja(s))", kpis.pctCargaAumentada, "#0d9488") + "</div>" +
    "</div>"
  );
}

function buildVendasKpiTileInner(label, value, pct, color) {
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

function formatVendasHours(value) {
  return Math.round(value * 10) / 10 + "h";
}
