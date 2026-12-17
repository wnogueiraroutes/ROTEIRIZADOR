/* =========================================================
   EVER Routing System - Mapa screen logic
   Shows every store of a study as a pin on the map, lets the
   user run the automatic sectorization (grouping by proximity
   and weekly workload) and shows the resulting sectors in the
   Resumo table, then Roteirização on top of those sectors.
   Desenhar (freehand lasso selection), Atribuir ao setor,
   Dividir and Medir distância edit the sectorization by hand.
   Alocação de equipe matches collaborators (house-shaped pins)
   to sectors one-to-one, automatically or via each pin's popup.
   ========================================================= */

var DEFAULT_SECTORIZATION_PARAMS = {
  "param-ft-max": 42,
  "param-pt-max": 30,
  "param-min": 24,
  "param-raio-motorizado": 50,
  "param-raio-vt": 12
};

var DEFAULT_ALOCACAO_PARAMS = {
  "param-raio-colaborador": 30
};

/* Visual gap, in screen pixels, between pins that sit on the same coordinate
   (see buildPinSpreadPositions). Small on purpose: enough to separate and
   click them, small enough that the pin still reads as being at its address. */
var PIN_SPREAD_PIXELS = 11;

/* Whether the last render actually fanned out a co-located group. The fan is
   computed in pixels, so it is only correct for the zoom it was built at —
   this flag keeps the zoomend re-render off for studies with no overlaps. */
var hasSpreadPins = false;

var currentStudy = null;
var sectorSummary = [];
var sectorized = false;

/* True when this page was opened from an external share link (?linkId=
   &token=...) instead of a real local study (?id=...). Read by every
   mutating entry point (early-return guard) and by js/db.js's
   updateStudy (belt-and-suspenders no-op) — see applyReadOnlyMode. */
var isReadOnlyMode = false;
var viewMode = "depois";
var mapInstance = null;
var markerLayer = null;
var regiaoFiltro = null;
var employeeMarkerLayer = null;
var showEmployeePins = true;
var sectorHighlightLayer = null;
var resumoReportHandle = null;
var routingControl = null;

var isDrawMode = false;
var isDrawing = false;
var drawPoints = [];
var drawPointerId = null;
/* Holds an open L.polyline while the pencil stroke is in progress, then the
   closed, filled L.polygon once the mouse is released (see onDrawStart /
   closeDrawShape) — hence "layer" rather than "polygon". */
var drawLayer = null;
var lastSelectedRows = [];

var isMeasureMode = false;
var measurePointA = null;
var measureLayer = null;

var roteirizacaoDiasAtivos = null;
var roteirizacaoHorasPorDia = null;

/* Sector numbers currently isolated on the map via the Resumo table's 👁
   button (see toggleIsolatedSector) — several can be isolated at once;
   empty means "show every sector" (the normal state). */
var isolatedSectorNumbers = [];

/* State for the per-sector "Roteirizar com escala diferente" modal
   (see openSectorRoteirizarModal). */
var sectorRoteirizarTarget = null;
var sectorModalDiasAtivos = null;
var sectorModalHorasPorDia = null;

document.addEventListener("DOMContentLoaded", function () {
  var shareParams = getShareLinkParamsFromUrl();
  var studyPromise = shareParams ? abrirLinkExterno(shareParams) : loadLocalStudyFromUrl();

  studyPromise
    .then(function (study) {
      if (!study) {
        // Already handled: loadLocalStudyFromUrl/fetchSharedStudy call
        // showNotFound themselves with the right message before resolving null.
        return;
      }

      currentStudy = study;
      if (!currentStudy.employees) {
        currentStudy.employees = [];
      }
      if (!currentStudy.sectors) {
        currentStudy.sectors = [];
      }
      sectorSummary = currentStudy.sectors;
      sectorized = sectorSummary.length > 0;
      isReadOnlyMode = Boolean(shareParams);

      renderHeader(currentStudy);
      initSidebar();
      initMap();
      initDrawTool();
      initDividirTool();
      initAtribuirTool();
      initMeasureTool();
      initExportTool();
      initIsolarTool();
      initSectorRoteirizarModal();
      initCityHighlight();
      initGerarLinkTool();
      initFiltroRegiaoMapa();
      renderMapPins();
      updateViewToggleState();

      /* Called last, once every init.../render... call above has already
         built its own buttons/listeners — applyReadOnlyMode only needs
         to hide things via CSS class + a couple of DOM tweaks, not race
         any of the init functions. */
      if (isReadOnlyMode) {
        applyReadOnlyMode();
      }
    })
    .catch(function (error) {
      console.error("Error loading study:", error);
      showNotFound();
    });
});

/** Resolves the study from this browser's own IndexedDB via the `?id=` URL param (the normal, internal-editing path). Resolves null (after calling showNotFound itself) when there's no valid id or no such study. */
function loadLocalStudyFromUrl() {
  var studyId = getStudyIdFromUrl();
  if (!studyId) {
    showNotFound();
    return Promise.resolve(null);
  }

  return getStudyById(studyId).then(function (study) {
    if (!study) {
      showNotFound();
      return null;
    }
    return study;
  });
}

function getStudyIdFromUrl() {
  var params = new URLSearchParams(window.location.search);
  var id = Number(params.get("id"));
  return isNaN(id) ? null : id;
}

/** Lê ?linkId= (e, em links antigos, &token=) da URL; null quando é uma abertura normal (?id=). */
function getShareLinkParamsFromUrl() {
  var params = new URLSearchParams(window.location.search);
  var linkId = params.get("linkId");
  return linkId ? { linkId: linkId, token: params.get("token") || "" } : null;
}

/**
 * Abre um link externo. O link novo não leva o código: quem abre digita o
 * código que recebeu por outro canal (lembrado só nesta aba, para o F5 não
 * pedir de novo). Links antigos ainda trazem o token na própria URL.
 */
function abrirLinkExterno(params) {
  var chave = "ever-link-" + params.linkId;
  var lembrado = "";
  try {
    lembrado = window.sessionStorage.getItem(chave) || "";
  } catch (erro) {}

  function tentar(codigo) {
    return fetchSharedStudy(params.linkId, codigo).then(function (resultado) {
      if (resultado.estudo) {
        try {
          window.sessionStorage.setItem(chave, codigo);
        } catch (erro) {}
      }
      return resultado;
    });
  }

  function pedir(aviso) {
    return pedirCodigoDoLink(aviso).then(function (codigo) {
      return tentar(codigo).then(function (resultado) {
        if (resultado.estudo || resultado.fatal) {
          return resultado;
        }
        return pedir(resultado.aviso);
      });
    });
  }

  var inicial = params.token || lembrado;
  var primeira = inicial ? tentar(inicial) : Promise.resolve({ aviso: "" });
  return primeira.then(function (resultado) {
    if (resultado.estudo) {
      removerPedidoDeCodigo();
      return resultado.estudo;
    }
    if (resultado.fatal) {
      removerPedidoDeCodigo();
      showNotFound(resultado.fatal);
      return null;
    }
    return pedir(inicial ? resultado.aviso : "").then(function (final) {
      removerPedidoDeCodigo();
      if (final.estudo) {
        return final.estudo;
      }
      showNotFound(final.fatal);
      return null;
    });
  });
}

/** Tela de código de acesso do link externo. Resolve com o texto digitado. */
function pedirCodigoDoLink(aviso) {
  var caixa = document.getElementById("link-acesso");
  if (!caixa) {
    caixa = document.createElement("div");
    caixa.id = "link-acesso";
    caixa.className = "link-acesso";
    caixa.innerHTML =
      '<form class="link-acesso-card" autocomplete="off">' +
      "<h1>Estudo compartilhado</h1>" +
      "<p>Digite o código de acesso que você recebeu junto com o link.</p>" +
      '<input type="text" class="text-input" id="link-acesso-codigo" placeholder="XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" spellcheck="false" aria-label="Código de acesso" />' +
      '<p class="link-acesso-aviso" id="link-acesso-aviso" role="alert"></p>' +
      '<button type="submit" class="btn btn-primary">Abrir</button>' +
      "</form>";
    document.body.appendChild(caixa);
  }
  document.getElementById("link-acesso-aviso").textContent = aviso || "";
  var campo = document.getElementById("link-acesso-codigo");
  campo.value = "";
  campo.focus();

  return new Promise(function (resolver) {
    caixa.querySelector("form").onsubmit = function (evento) {
      evento.preventDefault();
      if (campo.value.trim()) {
        resolver(campo.value.trim());
      }
    };
  });
}

function removerPedidoDeCodigo() {
  var caixa = document.getElementById("link-acesso");
  if (caixa) {
    caixa.remove();
  }
}

/**
 * Pede o estudo compartilhado ao Supabase (RPC obter_link_externo).
 * Resolve { estudo } quando abriu; { aviso } quando o código está errado (dá para
 * tentar de novo); ou { fatal } quando o link expirou, foi revogado ou está bloqueado.
 */
function fetchSharedStudy(linkId, codigo) {
  return sb
    .rpc("obter_link_externo", { p_id: linkId, p_token: codigo })
    .then(function (response) {
      if (response.error) {
        var detail = response.error.message || "";
        var message = "Este link é inválido.";
        if (detail.indexOf("LINK_EXPIRADO") !== -1) {
          message = "Este link expirou.";
        } else if (detail.indexOf("LINK_NAO_ENCONTRADO") !== -1) {
          message = "Link não encontrado (pode ter sido revogado).";
        }
        return { fatal: message };
      }
      var dados = response.data || {};
      if (dados.snapshot) {
        return { estudo: dados.snapshot };
      }
      if (dados.erro === "LINK_BLOQUEADO") {
        return { fatal: "Muitas tentativas com código errado. Tente de novo em " + (dados.minutos || 15) + " minuto(s)." };
      }
      return {
        aviso: "Código incorreto." + (dados.restantes >= 0 && dados.restantes < 5 ? " Restam " + dados.restantes + " tentativa(s)." : "")
      };
    })
    .catch(function (error) {
      console.error("Error loading shared study:", error);
      return { fatal: "Não foi possível carregar este link." };
    });
}

function showNotFound(message) {
  var emptyEl = document.getElementById("mapa-empty");
  emptyEl.hidden = false;
  emptyEl.textContent = message || "Estudo não encontrado.";
  document.getElementById("mapa-layout").hidden = true;
}

function renderHeader(study) {
  document.title = "EVER | Mapa - " + study.studyName;
  document.getElementById("mapa-study-title").textContent = study.studyName;
  document.getElementById("mapa-back-link").href = "estudo.html?id=" + study.id;
}

/* ---------- Export (full spreadsheet: base + setor/modal/contrato/raio + roteirização) ---------- */

function initExportTool() {
  document.getElementById("btn-exportar").addEventListener("click", runExportarClick);
}

function runExportarClick() {
  if (isReadOnlyMode) {
    return;
  }

  var aoa = buildFullExportAoA(currentStudy);
  var worksheet = XLSX.utils.aoa_to_sheet(aoa);
  var workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Base Completa");

  var safeName = String(currentStudy.studyName || "estudo").replace(/[\\/:*?"<>|]/g, "-");
  XLSX.writeFile(workbook, "EVER - " + safeName + " - Completo.xlsx");
}

/* ---------- Link externo somente-leitura ---------- */

/** How long a freshly generated share link stays valid, in days. */
var SHARE_LINK_EXPIRES_IN_DAYS = 7;

function initGerarLinkTool() {
  document.getElementById("btn-gerar-link").addEventListener("click", runGerarLinkClick);
}

/**
 * Builds a read-only snapshot of the current study to hand to the
 * share-links backend — a plain copy of the fields the viewer actually
 * needs (rows, sectors, employees, routing schedule), explicitly WITHOUT
 * `id`/`trashed`/`trashedAt`. Leaving `id` in would mean a browser that
 * opens the resulting share link could, if it ever ran any write path,
 * clash with an unrelated local study sharing that same numeric id in
 * ITS OWN IndexedDB — `isReadOnlyMode`'s guards already prevent that in
 * practice, but the snapshot is built to not even carry the possibility.
 */
function buildShareSnapshot(study) {
  return {
    studyName: study.studyName,
    client: study.client,
    rows: study.rows,
    sectors: study.sectors || [],
    employees: minimizeEmployeesForShare(study.employees || []),
    routingDiasAtivos: study.routingDiasAtivos,
    routingHorasPorDia: study.routingHorasPorDia,
    generatedAt: new Date().toISOString()
  };
}

/**
 * LGPD (minimização): o link externo é aberto por quem não tem login, então
 * a cópia NÃO leva o endereço residencial nem as coordenadas dos colaboradores.
 * Consequência no link: os pinos "casa" dos colaboradores não aparecem; nome,
 * cidade, contrato e modal continuam visíveis.
 */
function minimizeEmployeesForShare(employees) {
  return employees.map(function (employee) {
    var copy = Object.assign({}, employee);
    delete copy.LOGRADOURO;
    delete copy.BAIRRO;
    delete copy.LATITUDE;
    delete copy.LONGITUDE;
    return copy;
  });
}

function runGerarLinkClick() {
  if (isReadOnlyMode) {
    return;
  }

  /* Opened SYNCHRONOUSLY, still inside the click handler, before the
     fetch below even starts — opening a window from inside a .then()
     callback (after the async round-trip) is what gets blocked by
     popup blockers in most browsers, since by then it no longer reads
     as "directly caused by a user click". Filled in with a loading
     state first, then with the real result or an error once the
     request settles. */
  var popup = window.open("", "_blank", "width=560,height=420");
  if (!popup) {
    window.alert("O navegador bloqueou o pop-up. Permita pop-ups para esta página e tente novamente.");
    return;
  }
  writeShareLinkPopup(popup, { loading: true });

  /* O link é gravado no Supabase (RPC criar_link_externo) e aberto por
     qualquer pessoa com o link e o código, sem login (mapa.html?linkId=...).
     Aberta direto do disco (file://), a página geraria um endereço que
     ninguém mais consegue abrir -- por isso é avisado antes. */
  if (window.location.protocol === "file:") {
    writeShareLinkPopup(popup, {
      error: "Esta página foi aberta direto como arquivo (file://), então o link gerado não funcionaria para outras pessoas.",
      hint: "Abra o sistema pelo endereço publicado (GitHub Pages) e gere o link por lá."
    });
    return;
  }

  var snapshot = buildShareSnapshot(currentStudy);

  sbReady
    .then(function () {
      return sb.rpc("criar_link_externo", {
        p_snapshot: snapshot,
        p_dias: SHARE_LINK_EXPIRES_IN_DAYS,
        p_titulo: currentStudy.studyName
      });
    })
    .then(function (response) {
      if (response.error) {
        throw new Error(response.error.message);
      }
      var created = Array.isArray(response.data) ? response.data[0] : response.data;
      var pageUrl = new URL("mapa.html", window.location.href);
      pageUrl.search = "?linkId=" + created.link_id;
      writeShareLinkPopup(popup, { url: pageUrl.href, token: created.token, expiresAt: created.expira_em });
    })
    .catch(function (error) {
      console.error("Error generating share link:", error);
      writeShareLinkPopup(popup, { error: error.message });
    });
}

/**
 * Fills the "Gerar link externo" pop-up window with one of three states:
 * loading (right after it opens), the result (link + raw token, each in
 * its own copyable field), or an error (most commonly: this page wasn't
 * opened through the share-links backend itself, e.g. a plain file://
 * open or a static server with no /api routes — fetch("/api/share-links")
 * then has nowhere real to reach, which surfaces here as a network error).
 */
function writeShareLinkPopup(popup, state) {
  var bodyHtml;

  if (state.loading) {
    bodyHtml = "<p>Gerando link…</p>";
  } else if (state.error) {
    bodyHtml =
      "<p class=\"slp-error\">Erro ao gerar o link externo:</p>" +
      "<p class=\"slp-error-detail\">" + escapeHtml(state.error) + "</p>" +
      "<p>" + (
        state.hint
          ? escapeHtml(state.hint)
          : "Isso costuma acontecer quando esta página não foi aberta a partir do próprio servidor de links " +
            "(por exemplo, abrindo o arquivo direto no navegador em vez de via http://.../mapa.html). " +
            "Confirme que o servidor (pasta server/) está rodando e que você abriu o mapa pelo endereço dele."
      ) + "</p>";
  } else {
    var expiresLabel = new Date(state.expiresAt).toLocaleDateString("pt-BR");
    bodyHtml =
      "<p>Link somente leitura gerado — expira em " + expiresLabel + ".</p>" +
      "<label class=\"slp-label\">Link (não abre sem o código)</label>" +
      "<div class=\"slp-field\"><input type=\"text\" readonly value=\"" + escapeHtml(state.url) + "\" id=\"slp-url\" /><button type=\"button\" data-copy=\"slp-url\">Copiar</button></div>" +
      "<label class=\"slp-label\">Código de acesso — envie por outro canal (outra mensagem ou ligação)</label>" +
      "<div class=\"slp-field\"><input type=\"text\" readonly value=\"" + escapeHtml(state.token) + "\" id=\"slp-token\" /><button type=\"button\" data-copy=\"slp-token\">Copiar</button></div>" +
      "<p style=\"font-size:12px;color:#555;margin-top:12px;\">O código aparece só agora e não pode ser consultado depois. Se perder, revogue este link em Acessos e gere outro.</p>";
  }

  popup.document.open();
  popup.document.write(
    "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"UTF-8\" />" +
    "<title>Link externo — EVER</title>" +
    "<style>" +
    "body{font-family:Arial,Helvetica,sans-serif;padding:20px;color:#1b1b1f;}" +
    "h1{font-size:16px;margin:0 0 12px;}" +
    ".slp-label{display:block;font-size:12px;font-weight:600;margin:14px 0 4px;}" +
    ".slp-field{display:flex;gap:6px;}" +
    ".slp-field input{flex:1;padding:7px 8px;font-size:13px;}" +
    ".slp-field button{padding:7px 12px;cursor:pointer;}" +
    ".slp-error{color:#b3261e;font-weight:600;margin-bottom:4px;}" +
    ".slp-error-detail{font-family:monospace;font-size:12px;background:#f4f4f4;padding:8px;border-radius:4px;}" +
    "</style></head><body>" +
    "<h1>🔗 Link externo somente leitura</h1>" +
    bodyHtml +
    "</body></html>"
  );
  popup.document.close();

  popup.document.querySelectorAll("[data-copy]").forEach(function (button) {
    button.addEventListener("click", function () {
      var input = popup.document.getElementById(button.dataset.copy);
      input.select();
      var copied = false;
      try {
        copied = popup.document.execCommand("copy");
      } catch (error) {
        copied = false;
      }
      button.textContent = copied ? "Copiado!" : "Selecione e copie (Ctrl+C)";
      window.setTimeout(function () {
        button.textContent = "Copiar";
      }, 2000);
    });
  });
}

/**
 * Switches the page into read-only presentation: hides every mutating
 * control via the `is-readonly` body class (CSS rule in css/style.css)
 * and neutralizes the couple of links CSS alone can't handle cleanly —
 * the back-link (would otherwise point at a nonsensical
 * `estudo.html?id=...` for a study that doesn't exist in this browser's
 * IndexedDB) and the "EVER" brand logo (otherwise still a live link out
 * to `index.html`, the one way out of this view CSS-hiding the top nav
 * doesn't cover, since the logo isn't part of that nav). Called once,
 * last, after every init.../render... call already ran normally — the
 * real safety net is that the share-links backend has no write route at
 * all and js/db.js's updateStudy no-ops under isReadOnlyMode; this
 * function is strictly about not showing/leaving dead-end or
 * leads-elsewhere controls.
 */
function applyReadOnlyMode() {
  document.body.classList.add("is-readonly");
  document.getElementById("readonly-banner").hidden = false;
  document.getElementById("mapa-back-link").hidden = true;

  var brandLink = document.getElementById("mapa-brand-link");
  brandLink.removeAttribute("href");
  brandLink.style.cursor = "default";
}

/* ---------- Sidebar (accordion + resumo modal) ---------- */

function initSidebar() {
  /* The sidebar and the docked panels compete for the same horizontal space,
     so they are mutually exclusive: opening a panel folds the sidebar away,
     and reopening the sidebar closes the panel. Screen real estate goes to
     whichever one the user just asked for, instead of squeezing the map
     between both. */
  document.getElementById("sidebar-toggle").addEventListener("click", function () {
    var sidebar = document.getElementById("mapa-sidebar");
    var expanding = sidebar.classList.contains("is-collapsed");

    if (expanding) {
      closeResumoPanel();
      closeRoteirosPanel();
    }

    sidebar.classList.toggle("is-collapsed");
    window.setTimeout(refreshMapSize, 250);
  });

  document.getElementById("open-resumo").addEventListener("click", toggleResumoPanel);
  document.getElementById("resumo-close").addEventListener("click", closeResumoPanel);

  document.getElementById("open-roteiros").addEventListener("click", toggleRoteirosPanel);
  document.getElementById("roteiros-close").addEventListener("click", closeRoteirosPanel);

  document.getElementById("route-summary-close").addEventListener("click", hideRouteSummary);

  initSetorizacaoForm();
  initRoteirizacaoForm();
  initAlocacaoForm();
  initPanelResizer();
}

function initSetorizacaoForm() {
  /* Os ?ltimos par?metros aplicados ficam gravados no estudo (ver
     guardarParametrosDoEstudo); estudo sem eles abre com os padr?es. */
  var salvos = (currentStudy && currentStudy.sectorizationParams) || {};
  Object.keys(DEFAULT_SECTORIZATION_PARAMS).forEach(function (id) {
    var salvo = Number(salvos[id]);
    document.getElementById(id).value = isFinite(salvo) && salvos[id] !== null && salvos[id] !== "" ? salvo : DEFAULT_SECTORIZATION_PARAMS[id];
  });

  document.getElementById("btn-setorizar").addEventListener("click", runSetorizarClick);

  document.getElementById("view-toggle").addEventListener("change", function (event) {
    viewMode = event.target.checked ? "depois" : "antes";
    renderMapPins();
  });

  // Keeps the "Dias ativos" grid's per-day default hours (derived from
  // this Full Time cap split across the active days) live as the field
  // is typed — same reasoning as roteirizacao-vendas.js's own "Carga
  // horária máxima" listener: without this, the grid's preview would
  // keep showing stale defaults until Roteirizar was actually clicked.
  document.getElementById("param-ft-max").addEventListener("input", function () {
    if (roteirizacaoDiasAtivos) {
      renderDiasAtivosGrid();
    }
  });

  /* Carga mínima, teto de Part Time e raio VT definem se o setor é atendido,
     o contrato e o modal — mudar depois de setorizar reclassifica os setores. */
  ["param-min", "param-pt-max", "param-raio-vt"].forEach(function (id) {
    document.getElementById(id).addEventListener("change", function () {
      guardarParametrosDoEstudo();
      if (!reclassificarSetoresPorParametros()) {
        salvarEstudoSilencioso("parametros da setorizacao");
      }
    });
  });
  ["param-ft-max", "param-raio-motorizado"].forEach(function (id) {
    document.getElementById(id).addEventListener("change", function () {
      guardarParametrosDoEstudo();
      salvarEstudoSilencioso("parametros da setorizacao");
    });
  });
}

/** Copia os par?metros da tela para o estudo (vai junto no pr?ximo updateStudy). */
function guardarParametrosDoEstudo() {
  if (isReadOnlyMode || !currentStudy) {
    return;
  }
  var params = {};
  Object.keys(DEFAULT_SECTORIZATION_PARAMS).forEach(function (id) {
    params[id] = Number(document.getElementById(id).value) || 0;
  });
  currentStudy.sectorizationParams = params;
}

function salvarEstudoSilencioso(descricao) {
  if (isReadOnlyMode || !currentStudy) {
    return;
  }
  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving " + descricao + ":", error);
  });
}

/**
 * Reavalia todos os setores existentes com os parâmetros atuais da tela,
 * sem refazer a divisão das lojas:
 *  - carga >= mínima: setor atendido (ganha cor se estava como Sem Setor);
 *  - carga < mínima: Sem Setor (cinza);
 *  - Modal pelo raio (VT até o raio VT, senão Motorizado) e contrato
 *    Part Time até o teto de Part Time (Motorizado é sempre Full Time).
 * Setores replicados da planilha ficam como vieram. Devolve true quando
 * alterou algum setor (e j? salvou o estudo).
 */
function reclassificarSetoresPorParametros() {
  if (isReadOnlyMode || !sectorized || !currentStudy || !currentStudy.sectors) {
    return false;
  }

  var params = readSectorizationParams();
  var alterados = 0;
  var passaramAtender = 0;
  var deixaramDeAtender = 0;

  currentStudy.sectors.forEach(function (sector) {
    if (sector.setorReplicado) {
      return;
    }
    var members = currentStudy.rows.filter(function (row) { return row["SETOR SISTEMA"] === sector.number; });
    if (members.length === 0) {
      return;
    }

    var radiusKm = computeGroupRadiusKm(members);
    var hoursTotal = 0;
    members.forEach(function (row) { hoursTotal += computeWeeklyHours(row); });

    var modal = radiusKm <= params.radiusVT ? "VT" : "Motorizado";
    var atende = hoursTotal >= params.minHours;
    var contrato = !atende ? "" : (modal === "Motorizado" ? "Full Time" : (hoursTotal <= params.maxPartTime ? "Part Time" : "Full Time"));

    var antes = String(sector.attended) + "|" + sector.contrato + "|" + sector.modal;
    var estavaAtendido = Boolean(sector.attended) && sector.color !== UNASSIGNED_PIN_COLOR;

    sector.hoursTotal = hoursTotal;
    sector.modal = modal;
    sector.contrato = contrato;

    if (atende) {
      sector.attended = true;
      members.forEach(function (row) {
        row["TIPO DE CONTRAÇÃO"] = contrato;
        row.MODAL = modal;
      });
      if (!estavaAtendido) {
        colorirSetores(currentStudy, [sector]);
        passaramAtender++;
      }
    } else {
      marcarSemSetor(sector);
      if (estavaAtendido) {
        deixaramDeAtender++;
        /* Setor sem atendimento não é roteirizado: descarta o roteiro antigo. */
        members.forEach(function (row) { delete row.ROTEIRO_SLOTS; });
      }
    }

    if (antes !== String(sector.attended) + "|" + sector.contrato + "|" + sector.modal) {
      alterados++;
    }
  });

  if (alterados === 0) {
    return false;
  }

  sectorSummary = currentStudy.sectors;

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving sector reclassification:", error);
    window.alert(sbExplainError(error));
  });

  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }

  var message = alterados + " setor(es) reclassificado(s) com os novos parâmetros.";
  if (passaramAtender > 0) {
    message += "\n" + passaramAtender + " passou(aram) a ser atendido(s).";
  }
  if (deixaramDeAtender > 0) {
    message += "\n" + deixaramDeAtender + " ficou(aram) abaixo da carga mínima e agora é(são) Sem Setor.";
  }
  window.alert(message);
}

function readSectorizationParams() {
  return {
    maxFullTime: Number(document.getElementById("param-ft-max").value) || 0,
    maxPartTime: Number(document.getElementById("param-pt-max").value) || 0,
    minHours: Number(document.getElementById("param-min").value) || 0,
    radiusMotorizado: Number(document.getElementById("param-raio-motorizado").value) || 0,
    radiusVT: Number(document.getElementById("param-raio-vt").value) || 0
  };
}

function runSetorizarClick() {
  if (isReadOnlyMode) {
    return;
  }

  var params = readSectorizationParams();
  guardarParametrosDoEstudo();

  var result = runSectorization(currentStudy.rows, params);

  currentStudy.sectors = result.sectors;
  colorirSetores(currentStudy, currentStudy.sectors);
  sectorSummary = result.sectors;
  sectorized = true;
  viewMode = "depois";

  var duplicateFix = enforceDuplicateStoreSeparation();

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving sectorization:", error);
  });

  renderMapPins();
  updateViewToggleState();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }

  var message = "Setorização concluída: " + result.sectors.length + " setor(es) criado(s).";
  if (result.skippedCount > 0) {
    message += " " + result.skippedCount + " loja(s) sem coordenadas não entraram na setorização.";
  }
  message += buildDuplicateFixMessage(duplicateFix);
  window.alert(message);
  return true;
}

/**
 * Appends a note about what enforceDuplicateStoreSeparation() did, if
 * anything — moved rows (so the hour totals just shown may have shifted
 * slightly) or, worse, conflicts it couldn't resolve (needs a second
 * attended sector to exist at all).
 */
function buildDuplicateFixMessage(duplicateFix) {
  var message = "";
  if (duplicateFix.moved > 0) {
    message += "\n\n" + duplicateFix.moved + " loja(s) com mesmo CNPJ/PDV/coordenadas foram realocadas para setores " +
      "diferentes (mais de uma linha de atendimento no mesmo PDV não pode ficar no mesmo setor).";
  }
  if (duplicateFix.unresolved > 0) {
    message += "\n\nAtenção: " + duplicateFix.unresolved + " loja(s) duplicada(s) (mesmo CNPJ/PDV/coordenadas) " +
      "não puderam ser movidas para outro setor — não há setor atendido disponível que já não tenha outra linha " +
      "do mesmo PDV.";
  }
  return message;
}

function updateViewToggleState() {
  var toggle = document.getElementById("view-toggle");
  toggle.disabled = !sectorized;
  toggle.checked = sectorized && viewMode === "depois";
}

/* ---------- Docked panels (Resumo / Roteiros) ---------- */

/* Panel width as a % of .mapa-body, persisted only for the session. The drag
   handle writes it to the --panel-width custom property. */
var PANEL_WIDTH_DEFAULT_PCT = 42;
var PANEL_WIDTH_MIN_PCT = 22;
var PANEL_WIDTH_MAX_PCT = 70;
var panelWidthPct = PANEL_WIDTH_DEFAULT_PCT;

/**
 * The panels are docked flex siblings of the map, so opening, closing or
 * resizing one changes the map container's width. Leaflet caches that size
 * and would keep rendering tiles for the old box (grey gutters, wrong
 * centering), so it has to be told to re-measure every time.
 */
function refreshMapSize() {
  if (mapInstance) {
    mapInstance.invalidateSize();
  }
}

/** Shows the drag handle only while some panel is actually docked. */
function syncPanelResizer() {
  var anyOpen = isResumoPanelOpen() || isRoteirosPanelOpen();
  document.getElementById("panel-resizer").hidden = !anyOpen;
  refreshMapSize();
}

/** Folds the sidebar away so a freshly opened panel gets its width. */
function collapseSidebarForPanel() {
  document.getElementById("mapa-sidebar").classList.add("is-collapsed");
}

function applyPanelWidth(pct) {
  panelWidthPct = Math.min(PANEL_WIDTH_MAX_PCT, Math.max(PANEL_WIDTH_MIN_PCT, pct));
  document.getElementById("mapa-body").style.setProperty("--panel-width", panelWidthPct + "%");
}

/**
 * Drag-to-resize between panel and map. Listeners live on document (not the
 * handle) so the drag survives the cursor outrunning the 6px grip, and the
 * map keeps pointer-events: none meanwhile so Leaflet never sees a pan.
 */
function initPanelResizer() {
  var resizer = document.getElementById("panel-resizer");
  var body = document.getElementById("mapa-body");

  applyPanelWidth(PANEL_WIDTH_DEFAULT_PCT);

  resizer.addEventListener("mousedown", function (event) {
    event.preventDefault();
    resizer.classList.add("is-dragging");
    document.body.classList.add("is-resizing-panel");

    function onMove(moveEvent) {
      var bounds = body.getBoundingClientRect();
      if (bounds.width <= 0) {
        return;
      }
      applyPanelWidth(((moveEvent.clientX - bounds.left) / bounds.width) * 100);
    }

    function onUp() {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      resizer.classList.remove("is-dragging");
      document.body.classList.remove("is-resizing-panel");
      /* Re-measure once at the end rather than on every mousemove —
         invalidateSize() forces a tile reflow and is too heavy per frame. */
      refreshMapSize();
    }

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

function isResumoPanelOpen() {
  return document.getElementById("resumo-panel").classList.contains("is-open");
}

function toggleResumoPanel() {
  if (isResumoPanelOpen()) {
    closeResumoPanel();
  } else {
    closeRoteirosPanel();
    openResumoPanel();
  }
}

function openResumoPanel() {
  renderResumoContent();
  collapseSidebarForPanel();
  document.getElementById("resumo-panel").classList.add("is-open");
  syncPanelResizer();
}

function closeResumoPanel() {
  document.getElementById("resumo-panel").classList.remove("is-open");
  syncPanelResizer();
}

function renderResumoContent() {
  var container = document.getElementById("resumo-table-wrap");
  resumoReportHandle = renderSectorReport(container, currentStudy, {
    isReadOnly: isReadOnlyMode,
    onSave: function (study) {
      updateStudy(study).catch(function (error) {
        console.error("Error saving sector edit:", error);
      });
      sectorSummary = study.sectors || [];
      renderMapPins();
    },
    onSectorClick: focusSector,
    onTrocarCor: abrirMenuCores,
    onRoteirizarSector: openSectorRoteirizarModal,
    onIsolarSector: toggleIsolatedSector,
    isSectorIsolated: function (sector) {
      return isolatedSectorNumbers.indexOf(sector.number) !== -1;
    }
  });

  populateCityHighlightSelect();
  var ufSelect = container.querySelector("#sr-f-uf");
  if (ufSelect) {
    ufSelect.addEventListener("change", populateCityHighlightSelect);
  }
}

/* ---------- Roteiros side panel ---------- */

function isRoteirosPanelOpen() {
  return document.getElementById("roteiros-panel").classList.contains("is-open");
}

function toggleRoteirosPanel() {
  if (isRoteirosPanelOpen()) {
    closeRoteirosPanel();
  } else {
    closeResumoPanel();
    openRoteirosPanel();
  }
}

function openRoteirosPanel() {
  renderRoteirosContent();
  collapseSidebarForPanel();
  document.getElementById("roteiros-panel").classList.add("is-open");
  syncPanelResizer();
}

function closeRoteirosPanel() {
  document.getElementById("roteiros-panel").classList.remove("is-open");
  syncPanelResizer();
}

function renderRoteirosContent(preferredSectorNumber) {
  populateRoteirosSectorSelect(preferredSectorNumber);
  renderRoteirosTableAndDays();
}

function populateRoteirosSectorSelect(preferredSectorNumber) {
  var select = document.getElementById("roteiros-setor-select");
  var routedSectorNumbers = getRoutedSectorNumbers(currentStudy);

  select.innerHTML = routedSectorNumbers.map(function (number) {
    return '<option value="' + number + '">Setor ' + number + "</option>";
  }).join("");

  if (isFilled(preferredSectorNumber) && routedSectorNumbers.indexOf(preferredSectorNumber) !== -1) {
    select.value = String(preferredSectorNumber);
  }

  select.onchange = renderRoteirosTableAndDays;
}

/**
 * Fills the "Bloco" picker with the cycle blocks this sector actually has.
 * Keeps the current choice when the sector change still offers it, so
 * flipping between sectors doesn't bounce the user back to Semanal.
 */
function populateRoteirosBlocoSelect(sectorNumber) {
  var select = document.getElementById("roteiros-bloco-select");
  var previousValue = select.value;
  var blocks = getRouteBlocksForSector(currentStudy, sectorNumber);

  select.innerHTML = blocks.map(function (block) {
    return '<option value="' + block.key + '">' + escapeHtml(block.label) + "</option>";
  }).join("");

  var stillAvailable = blocks.some(function (block) {
    return block.key === previousValue;
  });
  if (stillAvailable) {
    select.value = previousValue;
  }

  select.onchange = renderRoteirosTableAndDays;
}

function renderRoteirosTableAndDays() {
  var sectorSelect = document.getElementById("roteiros-setor-select");
  var sectorNumber = Number(sectorSelect.value);

  populateRoteirosBlocoSelect(sectorNumber);

  var tableContainer = document.getElementById("roteiros-table-wrap");
  renderRouteTable(tableContainer, currentStudy, sectorNumber, {
    isReadOnly: isReadOnlyMode,
    blockKey: document.getElementById("roteiros-bloco-select").value,
    onSave: function (study) {
      updateStudy(study).catch(function (error) {
        console.error("Error saving route edit:", error);
      });
    },
    onRoutedDaysChange: populateRoteirosDaySelect,
    onRowClick: focusStoreOnMap
  });

  populateRoteirosDaySelect();
}

function populateRoteirosDaySelect() {
  var sectorSelect = document.getElementById("roteiros-setor-select");
  var sectorNumber = Number(sectorSelect.value);

  var daySelect = document.getElementById("roteiros-dia-select");
  var previousValue = daySelect.value;
  var days = isFilled(sectorNumber) ? getRoutedDaysForSector(currentStudy, sectorNumber) : [];
  daySelect.innerHTML = days.map(function (day) {
    return "<option value=\"" + day + "\">" + day + "</option>";
  }).join("");
  if (days.indexOf(previousValue) !== -1) {
    daySelect.value = previousValue;
  }
}

/**
 * One checkbox + editable "horas" field per day of ALL_WEEK_DAYS
 * (Segunda-Sábado — Domingo never appears), rendered into any
 * container with its own diasAtivos/horasPorDia state objects —
 * shared by the sidebar's global schedule (renderDiasAtivosGrid) and
 * the per-sector "Roteirizar com escala diferente" modal
 * (openSectorRoteirizarModal), so both edit the same kind of day/hours
 * state through the same UI. The number field next to a day defaults
 * to fallbackMaxHours split evenly across whichever days stay
 * checked, but can be typed over directly so different days run
 * different lengths (e.g. a short Sábado and longer weekdays) instead
 * of one uniform shift. Unedited days keep following the even split
 * live (so raising fallbackMaxHours still redistributes those), while
 * an edited day sticks to its typed value until changed again.
 */
function renderDiasAtivosGridInto(container, diasAtivos, horasPorDia, fallbackMaxHours) {
  var activeDays = getRoteirizacaoActiveDays(diasAtivos);
  var evenShare = activeDays.length > 0 ? (fallbackMaxHours || 0) / activeDays.length : 0;

  container.innerHTML = ALL_WEEK_DAYS.map(function (day) {
    var checked = diasAtivos[day] !== false;
    var hoursValue = "";
    if (checked) {
      hoursValue = isFilled(horasPorDia[day]) ? horasPorDia[day] : Math.round(evenShare * 100) / 100;
    }
    return (
      '<div class="dia-ativo-row">' +
      '<label class="view-toggle-field" style="margin-top:0;">' +
      '<input type="checkbox" class="dia-ativo-input" data-dia="' + escapeHtml(day) + '"' + (checked ? " checked" : "") + " />" +
      escapeHtml(day) +
      "</label>" +
      '<input type="number" class="text-input dia-horas-input" data-dia="' + escapeHtml(day) + '" min="0" step="0.5" value="' + hoursValue + '"' + (checked ? "" : " disabled") + " />" +
      "</div>"
    );
  }).join("");

  container.querySelectorAll(".dia-ativo-input").forEach(function (input) {
    input.addEventListener("change", function () {
      diasAtivos[input.dataset.dia] = input.checked;
      renderDiasAtivosGridInto(container, diasAtivos, horasPorDia, fallbackMaxHours);
    });
  });

  container.querySelectorAll(".dia-horas-input").forEach(function (input) {
    input.addEventListener("change", function () {
      var value = Number(input.value);
      horasPorDia[input.dataset.dia] = isFinite(value) && value > 0 ? value : 0;
    });
  });
}

/** The sidebar's global, study-wide day/hours schedule (see renderDiasAtivosGridInto). */
function renderDiasAtivosGrid() {
  renderDiasAtivosGridInto(
    document.getElementById("dias-ativos-grid"),
    roteirizacaoDiasAtivos,
    roteirizacaoHorasPorDia,
    readSectorizationParams().maxFullTime
  );
}

function initRoteirizacaoForm() {
  roteirizacaoDiasAtivos = (currentStudy.routingDiasAtivos && Object.assign({}, ROUTING_DEFAULT_DIAS_ATIVOS, currentStudy.routingDiasAtivos)) ||
    Object.assign({}, ROUTING_DEFAULT_DIAS_ATIVOS);
  roteirizacaoHorasPorDia = Object.assign({}, currentStudy.routingHorasPorDia || {});
  renderDiasAtivosGrid();

  document.getElementById("btn-roteirizar").addEventListener("click", runRoteirizarClick);
  document.getElementById("btn-ver-rota").addEventListener("click", runVerRotaClick);
  document.getElementById("btn-inverter-ordem").addEventListener("click", runInverterOrdemClick);

  document.getElementById("roteiros-setor-busca").addEventListener("input", function (event) {
    var typedNumber = Number(event.target.value);
    if (!event.target.value || isNaN(typedNumber)) {
      return;
    }

    var select = document.getElementById("roteiros-setor-select");
    var optionExists = Array.prototype.some.call(select.options, function (option) {
      return Number(option.value) === typedNumber;
    });

    if (optionExists) {
      select.value = String(typedNumber);
      renderRoteirosTableAndDays();
    }
  });
}

function runRoteirizarClick() {
  if (isReadOnlyMode) {
    return;
  }
  if (!sectorized || currentStudy.sectors.filter(function (s) { return s.attended; }).length === 0) {
    window.alert("Nenhum setor atendido encontrado. Rode a Setorização antes de roteirizar.");
    return;
  }

  runRoteirizacao(currentStudy, {
    diasAtivos: roteirizacaoDiasAtivos,
    horasPorDia: roteirizacaoHorasPorDia,
    fallbackMaxHours: readSectorizationParams().maxFullTime
  });

  var conflicts = findDuplicateStoreScheduleConflicts(currentStudy);
  if (conflicts.length > 0) {
    resolveDuplicateStoreScheduleConflicts(conflicts);
  }

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving roteirização:", error);
  });

  if (isRoteirosPanelOpen()) {
    renderRoteirosContent();
  } else {
    openRoteirosPanel();
  }

  window.alert("Roteirização concluída para os setores atendidos.");
}

/**
 * Walks each duplicate-store schedule conflict found right after running
 * Roteirização (findDuplicateStoreScheduleConflicts: two sectors serving
 * the same low-frequency duplicate PDV ended up on the exact same active
 * days, so some day gets no visit from either one) one at a time — a
 * plain confirm/prompt flow rather than a dedicated modal, since this is
 * meant to be resolved quickly, right in the middle of the Roteirizar
 * flow. Accepting applies the fix immediately through the same
 * per-sector custom-schedule mechanism the "Roteirizar com escala
 * diferente" modal uses (runRoteirizacaoForSector), so the result is
 * identical to doing it by hand through that modal.
 */
function resolveDuplicateStoreScheduleConflicts(conflicts) {
  var fallbackMaxHours = readSectorizationParams().maxFullTime;

  conflicts.forEach(function (conflict) {
    var sector = currentStudy.sectors.filter(function (s) { return s.number === conflict.sectorToAdjust; })[0];
    if (!sector) {
      return;
    }

    var wantsFix = window.confirm(
      "Loja \"" + conflict.storeName + "\" tem " + conflict.conflictingSectors.length + " linhas de atendimento " +
      "(setores " + conflict.conflictingSectors.join(", ") + "), somando " + conflict.totalFrequencia + " visita(s)/semana.\n\n" +
      "Esses setores estão com a mesma escala (atendem: " + conflict.sharedActiveDays.join(", ") + "; folga: " +
      conflict.sharedInactiveDays.join(", ") + "), então essa loja fica sem cobertura em " +
      conflict.sharedInactiveDays.join("/") + ".\n\n" +
      "Deseja ajustar agora a escala do Setor " + sector.label + " para cobrir esse dia?"
    );

    if (!wantsFix) {
      return;
    }

    var chosenDay = window.prompt(
      "Qual dia o Setor " + sector.label + " deve ter como folga, no lugar de " + conflict.suggestedNewActiveDay +
      " (que passará a ser dia de atendimento, cobrindo a loja)?\n\nOpções: " + conflict.sharedActiveDays.join(", "),
      conflict.suggestedNewInactiveDay
    );

    if (!chosenDay) {
      return;
    }
    chosenDay = chosenDay.trim();
    var matchedDay = ALL_WEEK_DAYS.filter(function (day) { return day.toLowerCase() === chosenDay.toLowerCase(); })[0];
    if (!matchedDay || conflict.sharedActiveDays.indexOf(matchedDay) === -1) {
      window.alert(
        "Dia inválido: \"" + chosenDay + "\". Escolha um dos dias atualmente atendidos (" +
        conflict.sharedActiveDays.join(", ") + "). A escala do Setor " + sector.label + " não foi alterada."
      );
      return;
    }

    var newDiasAtivos = Object.assign({}, ROUTING_DEFAULT_DIAS_ATIVOS, getEffectiveDiasAtivos(currentStudy, sector));
    newDiasAtivos[matchedDay] = false;
    newDiasAtivos[conflict.suggestedNewActiveDay] = true;

    runRoteirizacaoForSector(currentStudy, sector.number, newDiasAtivos, sector.customHorasPorDia || {}, fallbackMaxHours);

    window.alert(
      "Setor " + sector.label + " ajustado: folga agora em " + matchedDay + ", atendimento em " +
      conflict.suggestedNewActiveDay + " (cobrindo a loja \"" + conflict.storeName + "\")."
    );
  });
}

/* ---------- Per-sector "Roteirizar com escala diferente" (Resumo table) ---------- */

/**
 * Opens the modal that lets ONE sector run its own day/hours schedule,
 * independent of the sidebar's study-wide one — e.g. a promoter who only
 * works 3 days. Pre-fills from that sector's own last custom schedule when
 * it has one (sector.customDiasAtivos/customHorasPorDia, stamped by
 * runRoteirizacaoForSector), otherwise from the study's current global
 * schedule as a starting point.
 */
function openSectorRoteirizarModal(sector) {
  sectorRoteirizarTarget = sector;
  sectorModalDiasAtivos = Object.assign({}, ROUTING_DEFAULT_DIAS_ATIVOS, sector.customDiasAtivos || roteirizacaoDiasAtivos);
  sectorModalHorasPorDia = Object.assign({}, sector.customHorasPorDia || roteirizacaoHorasPorDia);

  document.getElementById("sector-roteirizar-title").textContent =
    "Roteirizar Setor " + sector.label + " com escala diferente";
  renderDiasAtivosGridInto(
    document.getElementById("sector-roteirizar-dias-grid"),
    sectorModalDiasAtivos,
    sectorModalHorasPorDia,
    readSectorizationParams().maxFullTime
  );
  document.getElementById("sector-roteirizar-modal").hidden = false;
}

function closeSectorRoteirizarModal() {
  document.getElementById("sector-roteirizar-modal").hidden = true;
  sectorRoteirizarTarget = null;
}

function initSectorRoteirizarModal() {
  document.getElementById("sector-roteirizar-close").addEventListener("click", closeSectorRoteirizarModal);
  document.getElementById("sector-roteirizar-backdrop").addEventListener("click", closeSectorRoteirizarModal);

  document.getElementById("sector-roteirizar-confirm").addEventListener("click", function () {
    if (isReadOnlyMode || !sectorRoteirizarTarget) {
      return;
    }

    var sectorNumber = sectorRoteirizarTarget.number;
    var sectorLabel = sectorRoteirizarTarget.label;
    runRoteirizacaoForSector(currentStudy, sectorNumber, sectorModalDiasAtivos, sectorModalHorasPorDia, readSectorizationParams().maxFullTime);

    updateStudy(currentStudy).catch(function (error) {
      console.error("Error saving sector-specific roteirização:", error);
    });

    closeSectorRoteirizarModal();

    if (isRoteirosPanelOpen()) {
      renderRoteirosContent();
    }
    if (isResumoPanelOpen()) {
      renderResumoContent();
    }

    var remainingConflicts = findDuplicateStoreScheduleConflicts(currentStudy, [sectorNumber]);
    var message = "Setor " + sectorLabel + " roteirizado com a escala personalizada. Os demais setores não foram alterados.";
    if (remainingConflicts.length > 0) {
      message += "\n\nAtenção: o Setor " + sectorLabel + " ainda está com a mesma escala que outro setor atendendo a mesma loja " +
        remainingConflicts.map(function (c) { return '"' + c.storeName + '"'; }).join(", ") + ", deixando " +
        remainingConflicts[0].sharedInactiveDays.join("/") + " sem cobertura dessa loja.";
    }
    window.alert(message);
  });
}

/* ---------- Isolar no mapa (Resumo table) ---------- */

/**
 * Toggles whether `sector` is in the isolated set: while any sector is
 * isolated, renderMapPins() shows only the stores of sectors in that set,
 * visually "erasing" every other sector's pins. Several sectors can be
 * isolated at once. Returns the sector's new isolated state (true/false)
 * so the caller (the Resumo table's own 👁 button) can reflect it without
 * a full table re-render.
 */
function toggleIsolatedSector(sector) {
  var index = isolatedSectorNumbers.indexOf(sector.number);
  var nowIsolated;

  if (index === -1) {
    isolatedSectorNumbers.push(sector.number);
    nowIsolated = true;
  } else {
    isolatedSectorNumbers.splice(index, 1);
    nowIsolated = false;
  }

  updateIsolarIndicator();
  renderMapPins();
  return nowIsolated;
}

function clearIsolatedSectors() {
  isolatedSectorNumbers = [];
  updateIsolarIndicator();
  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }
}

function updateIsolarIndicator() {
  var el = document.getElementById("isolar-stats");
  var btn = document.getElementById("btn-mostrar-todos-setores");
  var count = isolatedSectorNumbers.length;

  el.hidden = count === 0;
  el.textContent = count + " setor(es) isolado(s) no mapa";
  btn.hidden = count === 0;
}

function initIsolarTool() {
  document.getElementById("btn-mostrar-todos-setores").addEventListener("click", clearIsolatedSectors);
}

/* ---------- Realçar cidade (Resumo panel) ---------- */

/**
 * Cities offered by the "Realçar cidade" dropdown: every distinct CIDADE
 * among the study's rows, narrowed to the UF currently chosen in the
 * Resumo table's own UF filter when one is set — otherwise every city in
 * the study. Re-populated whenever the Resumo table (re)renders and
 * whenever its UF filter changes (see renderResumoContent).
 */
function populateCityHighlightSelect() {
  var select = document.getElementById("resumo-city-select");
  if (!select) {
    return;
  }

  var ufSelect = document.querySelector("#sr-f-uf");
  var ufValue = ufSelect ? ufSelect.value : "";

  var seen = {};
  currentStudy.rows.forEach(function (row) {
    if (!isFilled(row.CIDADE)) {
      return;
    }
    if (ufValue && row.UF !== ufValue) {
      return;
    }
    seen[row.CIDADE] = true;
  });

  var cities = Object.keys(seen).sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  var previousValue = select.value;
  select.innerHTML =
    '<option value="">Selecione a cidade...</option>' +
    cities.map(function (city) {
      return '<option value="' + escapeHtml(city) + '">' + escapeHtml(city) + "</option>";
    }).join("");

  if (cities.indexOf(previousValue) !== -1) {
    select.value = previousValue;
  }
}

function runCityHighlightClick() {
  var select = document.getElementById("resumo-city-select");
  var city = select.value;
  if (!city) {
    window.alert("Selecione uma cidade.");
    return;
  }
  focusCity(city);
}

/** Zooms/pans to every store of `city` and highlights each point — same visual language as focusSector, but keyed by city instead of sector. */
function focusCity(city) {
  var coords = currentStudy.rows
    .filter(function (row) {
      return row.CIDADE === city && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
    })
    .map(function (row) {
      return [row.LATITUDE, row.LONGITUDE];
    });

  if (coords.length === 0) {
    window.alert("Nenhuma loja com coordenadas encontrada nessa cidade.");
    return;
  }

  if (sectorHighlightLayer) {
    mapInstance.removeLayer(sectorHighlightLayer);
  }
  sectorHighlightLayer = L.layerGroup();

  coords.forEach(function (coord) {
    L.circleMarker(coord, {
      radius: 13,
      color: "#1b1fd6",
      weight: 3,
      fillOpacity: 0,
      opacity: 0.9
    }).addTo(sectorHighlightLayer);
  });

  sectorHighlightLayer.addTo(mapInstance);

  if (coords.length === 1) {
    mapInstance.setView(coords[0], Math.max(mapInstance.getZoom(), 13), { animate: true });
  } else {
    mapInstance.fitBounds(coords, { padding: [30, 30] });
  }
}

function initCityHighlight() {
  document.getElementById("resumo-city-highlight-btn").addEventListener("click", runCityHighlightClick);
}

/**
 * Home coordinates of the collaborator allocated to a sector, or null when
 * the sector has nobody assigned OR the assigned person was never geocoded.
 * Both cases mean the same thing for the drawing: there is no known home, so
 * the route has to start at the first store.
 */
function getSectorHomeLocation(sectorNumber) {
  var sector = (currentStudy.sectors || []).filter(function (candidate) {
    return candidate.number === sectorNumber;
  })[0];

  if (!sector || !isFilled(sector.colaboradorId)) {
    return null;
  }

  var employee = (currentStudy.employees || []).filter(function (candidate) {
    return candidate.CODIGO === sector.colaboradorId;
  })[0];

  if (!employee || !isFilled(employee.LATITUDE) || !isFilled(employee.LONGITUDE)) {
    return null;
  }

  return {
    latLng: L.latLng(employee.LATITUDE, employee.LONGITUDE),
    nome: String(employee["NOME COLABORADOR"] || "Colaborador")
  };
}

/** 2.5 -> "2h30", 0.75 -> "45 min". Keeps the card readable at a glance. */
function formatHoursAsHm(hours) {
  var totalMinutes = Math.round((hours || 0) * 60);
  var wholeHours = Math.floor(totalMinutes / 60);
  var minutes = totalMinutes % 60;

  if (wholeHours === 0) {
    return minutes + " min";
  }
  if (minutes === 0) {
    return wholeHours + "h";
  }
  return wholeHours + "h" + (minutes < 10 ? "0" + minutes : String(minutes));
}

/**
 * Floating card over the map with the day's totals. Travel distance and time
 * come measured from OSRM; service time is the sum of the stores' own
 * TEMPO VISITA, which is a study input and not something the router knows.
 * The two are reported separately on purpose — one is time on the road, the
 * other time inside the store, and adding them into a single "day duration"
 * would hide which half is the problem when a day looks overloaded.
 */
function showRouteSummary(info) {
  var serviceHours = info.dayRows.reduce(function (sum, row) {
    return sum + (row["TEMPO VISITA"] || 0);
  }, 0);

  var rows = [
    ["Setor / dia", "Setor " + info.sectorNumber + " · " + info.day],
    ["Lojas no dia", String(info.dayRows.length)],
    ["Distância percorrida", (Math.round(info.distanceKm * 10) / 10).toLocaleString("pt-BR") + " km"],
    ["Tempo de deslocamento", formatHoursAsHm(info.travelHours)],
    ["Tempo em atendimento", formatHoursAsHm(serviceHours)],
    [
      "Trechos de casa",
      info.home ? "Incluídos (" + escapeHtml(info.home.nome) + ")" : "Não incluídos — setor sem colaborador alocado"
    ]
  ];

  /* pair[1] is treated as ready-to-insert HTML: every entry above is either a
     number we formatted or a string already passed through escapeHtml (the
     collaborator name, which comes from an uploaded spreadsheet). Anything
     added to that list later has to be escaped at construction too. */
  document.getElementById("route-summary-list").innerHTML = rows.map(function (pair) {
    return (
      "<li><span>" + escapeHtml(pair[0]) + "</span><strong>" + pair[1] + "</strong></li>"
    );
  }).join("");

  document.getElementById("route-summary").hidden = false;
}

function hideRouteSummary() {
  document.getElementById("route-summary").hidden = true;
}

/**
 * Reverses the visiting order of the selected sector's stores on the
 * selected day (see invertRouteOrderForDay in js/routing.js) — a manual
 * override for when the proximity-based order isn't the sequence the
 * promoter actually wants to drive (e.g. starting from the farthest
 * point and working back toward home at the end of the day).
 */
function runInverterOrdemClick() {
  if (isReadOnlyMode) {
    return;
  }

  var sectorNumber = Number(document.getElementById("roteiros-setor-select").value);
  var day = document.getElementById("roteiros-dia-select").value;

  if (!isFilled(sectorNumber) || !day) {
    window.alert("Escolha um setor e um dia com lojas roteirizadas para inverter a ordem.");
    return;
  }

  /* Inverts the (week, day) group of the block shown in the table, so
     what the user sees reversed is exactly what changes. */
  var blockKey = document.getElementById("roteiros-bloco-select").value;
  var block = getRouteBlocksForSector(currentStudy, sectorNumber).filter(function (b) {
    return b.key === blockKey;
  })[0];

  var inverted = invertRouteOrderForDay(currentStudy, sectorNumber, day, block ? block.week : undefined);
  if (!inverted) {
    window.alert("É necessário ao menos 2 lojas nesse dia (nesse bloco) para inverter a ordem.");
    return;
  }

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving inverted visit order:", error);
    window.alert(sbExplainError(error));
  });

  renderRoteirosTableAndDays();

  /* A route already drawn for this sector/day follows the new order. */
  if (routingControl) {
    runVerRotaClick();
  }
}

function runVerRotaClick() {
  var sectorNumber = Number(document.getElementById("roteiros-setor-select").value);
  var day = document.getElementById("roteiros-dia-select").value;

  if (!isFilled(sectorNumber) || !day) {
    window.alert("Escolha um setor e um dia com lojas roteirizadas.");
    return;
  }

  /* Stores without coordinates can't be a waypoint, so they're dropped here
     rather than sent to the router as NaN. */
  var dayRows = getSectorDayRows(currentStudy, sectorNumber, day).filter(function (row) {
    return isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
  });
  if (dayRows.length < 2) {
    window.alert("São necessárias pelo menos 2 lojas com coordenadas nesse dia para desenhar uma rota.");
    return;
  }

  var home = getSectorHomeLocation(sectorNumber);

  /* Waypoints run home -> stores in visiting order -> home when the sector
     has an allocated collaborator WITH coordinates. Without one the route is
     store-to-store only: the promoter's origin is genuinely unknown, and
     inventing one would inflate the distance figure below. */
  var waypoints = dayRows.map(function (row) {
    return L.latLng(row.LATITUDE, row.LONGITUDE);
  });
  if (home) {
    waypoints.unshift(home.latLng);
    waypoints.push(home.latLng);
  }

  if (routingControl) {
    mapInstance.removeControl(routingControl);
    routingControl = null;
  }

  routingControl = L.Routing.control({
    waypoints: waypoints,
    router: L.Routing.osrmv1({ serviceUrl: "https://router.project-osrm.org/route/v1" }),
    routeWhileDragging: false,
    draggableWaypoints: false,
    addWaypoints: false,
    fitSelectedRoutes: true,
    show: false,
    lineOptions: {
      styles: [{ color: "#1b1fd6", weight: 4, opacity: 0.85 }]
    },
    /* Numbered divIcon instead of a plain circle: the visiting order is the
       whole point of the drawing, and reading it off a tooltip meant hovering
       every pin one at a time. Home legs get a house glyph instead. */
    createMarker: function (index) {
      var lastIndex = waypoints.length - 1;

      if (home && (index === 0 || index === lastIndex)) {
        return L.marker(waypoints[index], {
          icon: L.divIcon({
            className: "route-home-marker",
            html: "🏠",
            iconSize: [26, 26],
            iconAnchor: [13, 13]
          })
        }).bindTooltip(
          (index === 0 ? "Saída de casa — " : "Retorno para casa — ") + escapeHtml(home.nome)
        );
      }

      var storeIndex = home ? index - 1 : index;
      var row = dayRows[storeIndex];

      return L.marker(waypoints[index], {
        icon: L.divIcon({
          className: "route-order-marker",
          html: String(storeIndex + 1),
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        })
      }).bindTooltip(
        String(storeIndex + 1) + "º - " + escapeHtml(String(row["NOME PDV"] || "Loja"))
      );
    }
  }).addTo(mapInstance);

  /* OSRM returns the real road distance and driving time for the whole
     sequence, so the summary reports measured values rather than a sum of
     straight-line haversine hops. */
  routingControl.on("routesfound", function (event) {
    var route = event.routes && event.routes[0];
    if (!route || !route.summary) {
      return;
    }
    showRouteSummary({
      sectorNumber: sectorNumber,
      day: day,
      dayRows: dayRows,
      home: home,
      distanceKm: route.summary.totalDistance / 1000,
      travelHours: route.summary.totalTime / 3600
    });
  });

  routingControl.on("routingerror", function () {
    hideRouteSummary();
    window.alert(
      "Não foi possível calcular a rota pelas vias (serviço OSRM indisponível ou limite de uso atingido). Tente novamente em instantes."
    );
  });
}

/* ---------- Alocação de equipe (Colaborador <-> Setor, 1-para-1) ---------- */

function initAlocacaoForm() {
  document.getElementById("param-raio-colaborador").value = DEFAULT_ALOCACAO_PARAMS["param-raio-colaborador"];
  document.getElementById("btn-alocar").addEventListener("click", runAlocarClick);

  var toggle = document.getElementById("toggle-colaboradores");
  showEmployeePins = toggle.checked;
  toggle.addEventListener("change", function () {
    showEmployeePins = toggle.checked;
    renderEmployeePins();
  });
}

function runAlocarClick() {
  if (isReadOnlyMode) {
    return;
  }
  if (!sectorized || currentStudy.sectors.filter(function (s) { return s.attended; }).length === 0) {
    window.alert("Nenhum setor atendido encontrado. Rode a Setorização antes de alocar a equipe.");
    return;
  }
  if (!currentStudy.employees || currentStudy.employees.length === 0) {
    window.alert("Nenhum colaborador cadastrado para esse estudo.");
    return;
  }

  var maxRadiusKm = Number(document.getElementById("param-raio-colaborador").value) || 0;
  var result = runAlocacaoAutomatica(currentStudy, maxRadiusKm);

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving alocação de equipe:", error);
  });

  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }

  var message = result.allocatedCount + " colaborador(es) alocado(s) automaticamente.";
  if (result.skippedCount > 0) {
    message += " " + result.skippedCount + " colaborador(es) sem par elegível dentro do raio/Contrato/Modal.";
  }
  window.alert(message);
}

/* ---------- Filtro por região ---------- */

/** Loja ou colaborador dentro da região escolhida (sem filtro, todos). */
function naRegiao(item) {
  return !regiaoFiltro || regiaoFiltro.visivel(item.UF, item.CIDADE);
}

function initFiltroRegiaoMapa() {
  regiaoFiltro = criarFiltroRegiao({
    container: document.getElementById("regiao-filtro"),
    itens: function () {
      return currentStudy.rows.map(function (row) { return { uf: row.UF, cidade: row.CIDADE }; });
    },
    aoMudar: function () {
      /* A seleção desenhada pode conter lojas que acabaram de sair da tela. */
      clearDrawSelection();
      lastSelectedRows = [];
      document.getElementById("selection-stats").hidden = true;
      renderMapPins();

      var pontos = currentStudy.rows
        .filter(function (row) { return naRegiao(row) && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE); })
        .map(function (row) { return [row.LATITUDE, row.LONGITUDE]; });
      if (pontos.length > 0) {
        mapInstance.fitBounds(pontos, { padding: [30, 30], maxZoom: 14 });
      }
    }
  });
}

/* ---------- Map ---------- */

function initMap() {
  mapInstance = L.map("mapa-canvas", { zoomControl: true, dragging: true }).setView([-14.235, -51.925], 4);

  adicionarCamadasBase(mapInstance);

  var coordinates = currentStudy.rows
    .filter(function (row) {
      return isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
    })
    .map(function (row) {
      return [row.LATITUDE, row.LONGITUDE];
    });

  if (coordinates.length > 0) {
    mapInstance.fitBounds(coordinates, { padding: [30, 30] });
  }

  /* The co-located pin fan is laid out in pixels, so it has to be rebuilt
     whenever the scale changes. Guarded by hasSpreadPins so studies without
     overlapping stores never pay for a re-render on every zoom. */
  mapInstance.on("zoomend", function () {
    if (hasSpreadPins) {
      renderMapPins();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      mapInstance.closePopup();
      if (isDrawMode) {
        setDrawMode(false);
      }
      if (isMeasureMode) {
        setMeasureMode(false);
        clearMeasureLayer();
      }
      if (routingControl) {
        mapInstance.removeControl(routingControl);
        routingControl = null;
        hideRouteSummary();
      }
      if (sectorHighlightLayer) {
        mapInstance.removeLayer(sectorHighlightLayer);
        sectorHighlightLayer = null;
      }
      clearDrawSelection();
    }
  });
}

/* ---------- Draw tool (freehand lasso selection on the map) ---------- */

var desenhoControle = null;

function initDrawTool() {
  document.getElementById("btn-desenhar").addEventListener("click", function () {
    setDrawMode(!isDrawMode);
  });

  document.getElementById("btn-apagar").addEventListener("click", clearDrawSelection);

  desenhoControle = ligarDesenho(mapInstance, {
    ativo: function () { return isDrawMode; },
    iniciar: onDrawStart,
    mover: onDrawMove,
    terminar: onDrawEnd
  });
}

function setDrawMode(enabled) {
  if (enabled && isMeasureMode) {
    setMeasureMode(false);
  }

  isDrawMode = enabled;
  isDrawing = false;

  document.getElementById("btn-desenhar").classList.toggle("is-active", enabled);
  desenhoControle.modo(enabled);
}

/**
 * Starts a freehand selection: as long as the pointer stays pressed down,
 * every point it passes over is added to the stroke (it can curve freely,
 * no fixed radius). The region is only closed and filled once released.
 *
 * The stroke in progress is an L.polyline, NOT an L.polygon, and that is
 * the whole point. A polygon always closes its ring, so Leaflet kept
 * drawing a straight edge from the cursor back to the starting point and
 * shading the area between them — the shape read as a pie slice sweeping
 * around the origin instead of a line being drawn. A polyline just
 * follows the cursor, which is what a pencil does; closeDrawShape()
 * swaps in the filled polygon at the end.
 */
function onDrawStart(latlng) {
  if (!isDrawMode) {
    return;
  }
  if (drawLayer) {
    mapInstance.removeLayer(drawLayer);
  }

  isDrawing = true;
  drawPoints = [latlng];
  drawLayer = L.polyline(drawPoints, {
    color: "#1b1fd6",
    weight: 2,
    // Leaflet simplifies (removes "redundant" points from) polylines/
    // polygons by default to save rendering work — smoothFactor: 0
    // turns that off so the shape hugs the pointer path exactly, like a
    // pencil, instead of a coarser, more angular approximation of it.
    smoothFactor: 0
  }).addTo(mapInstance);
}

function onDrawMove(latlng) {
  if (!isDrawMode || !isDrawing || !drawLayer) {
    return;
  }
  drawPoints.push(latlng);
  drawLayer.setLatLngs(drawPoints);
}

function onDrawEnd() {
  if (!isDrawMode || !isDrawing) {
    return;
  }
  isDrawing = false;

  if (drawPoints.length < 3) {
    clearDrawSelection();
    setDrawMode(false);
    return;
  }

  closeDrawShape();

  var selectedRows = currentStudy.rows.filter(function (row) {
    if (!naRegiao(row) || !isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
      return false;
    }
    return isPointInPolygon({ lat: row.LATITUDE, lng: row.LONGITUDE }, drawPoints);
  });

  lastSelectedRows = selectedRows;
  showSelectionStats(selectedRows);
  setDrawMode(false);
}

/**
 * Called once the pointer is released. Closes the freehand shape by
 * connecting the last point back to the first, whether or not the user's
 * own movement happened to end near where it started, so the selected
 * area is always a complete region (never an "open" line).
 *
 * This is also where the open pencil stroke is swapped for a filled
 * L.polygon: the fill appears only now, over the region the user
 * actually enclosed, instead of being painted while they were still
 * drawing.
 */
function closeDrawShape() {
  var firstPoint = drawPoints[0];
  drawPoints.push(L.latLng(firstPoint.lat, firstPoint.lng));

  if (drawLayer) {
    mapInstance.removeLayer(drawLayer);
  }
  drawLayer = L.polygon(drawPoints, {
    color: "#1b1fd6",
    weight: 2,
    fillColor: "#1b1fd6",
    fillOpacity: 0.12,
    smoothFactor: 0
  }).addTo(mapInstance);
}

function clearDrawSelection() {
  if (drawLayer) {
    mapInstance.removeLayer(drawLayer);
    drawLayer = null;
  }
  drawPoints = [];
  lastSelectedRows = [];
  document.getElementById("selection-stats").hidden = true;
}

/* ---------- Medir distância tool (distance between two clicked points) ---------- */

function initMeasureTool() {
  document.getElementById("btn-medir").addEventListener("click", function () {
    setMeasureMode(!isMeasureMode);
  });

  mapInstance.on("click", onMeasureClick);
}

function setMeasureMode(enabled) {
  if (enabled && isDrawMode) {
    setDrawMode(false);
  }

  isMeasureMode = enabled;
  measurePointA = null;

  var button = document.getElementById("btn-medir");
  button.classList.toggle("is-active", enabled);
  mapInstance.getContainer().style.cursor = enabled ? "crosshair" : "";

  if (enabled) {
    clearMeasureLayer();
    document.getElementById("measure-stats").hidden = true;
  }
}

/** First click sets point A, second click sets point B and shows the distance. */
function onMeasureClick(event) {
  if (!isMeasureMode) {
    return;
  }

  if (!measurePointA) {
    measurePointA = event.latlng;
    clearMeasureLayer();
    measureLayer = L.layerGroup().addTo(mapInstance);
    L.circleMarker(measurePointA, {
      radius: 6,
      color: "#1b1fd6",
      weight: 2,
      fillColor: "#1b1fd6",
      fillOpacity: 0.9
    }).addTo(measureLayer);
    return;
  }

  var pointB = event.latlng;

  L.circleMarker(pointB, {
    radius: 6,
    color: "#1b1fd6",
    weight: 2,
    fillColor: "#1b1fd6",
    fillOpacity: 0.9
  }).addTo(measureLayer);

  L.polyline([measurePointA, pointB], {
    color: "#1b1fd6",
    weight: 2,
    dashArray: "6, 6"
  }).addTo(measureLayer);

  var distanceKm = haversineDistanceKm(measurePointA.lat, measurePointA.lng, pointB.lat, pointB.lng);
  showMeasureResult(distanceKm);

  setMeasureMode(false);
}

function showMeasureResult(distanceKm) {
  var el = document.getElementById("measure-stats");
  el.hidden = false;
  el.textContent = "Distância: " + Math.round(distanceKm * 100) / 100 + " km";
}

function clearMeasureLayer() {
  if (measureLayer) {
    mapInstance.removeLayer(measureLayer);
    measureLayer = null;
  }
}

/* ---------- Dividir tool (splits the Desenhar selection into N new sectors) ---------- */

function initDividirTool() {
  document.getElementById("btn-dividir").addEventListener("click", runDividirClick);

  /* In exact mode the sector count is derived (total hours / cap), so the
     manual field would be silently ignored — grey it out instead of letting
     the user type a number that does nothing. */
  document.getElementById("dividir-exato").addEventListener("change", function (event) {
    var qtdInput = document.getElementById("dividir-qtd");
    qtdInput.disabled = event.target.checked;
    qtdInput.placeholder = event.target.checked ? "Automático" : "Nº setores";
  });
}

/** 1234.5 -> "1.234,5" — hours as shown elsewhere in the UI, one decimal, pt-BR. */
function formatHoursPtBr(value) {
  return (Math.round(value * 10) / 10).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function runDividirClick() {
  if (isReadOnlyMode) {
    return;
  }

  var exactMode = document.getElementById("dividir-exato").checked;
  var params = readSectorizationParams();
  var qtd = exactMode ? 0 : Math.floor(Number(document.getElementById("dividir-qtd").value));

  if (!exactMode && (!qtd || qtd < 1)) {
    window.alert("Informe uma quantidade de setores válida.");
    return;
  }
  if (lastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de dividir.');
    return;
  }

  if (exactMode) {
    /* The ceiling is the same "Carga horária máxima Full Time" the sidebar
       already uses, so there is one source of truth for what a full sector is. */
    var selectionHours = lastSelectedRows.reduce(function (sum, row) {
      return sum + computeWeeklyHours(row);
    }, 0);
    var division = resolveExactDivision(selectionHours, params.maxFullTime);

    if (!division.exact) {
      window.alert(
        "Divisão exata não aplicável.\n\n" +
        "A seleção soma " + formatHoursPtBr(selectionHours) + "h e o teto é " + formatHoursPtBr(params.maxFullTime) + "h.\n" +
        (division.groupCount >= 1
          ? "Para " + division.groupCount + " setor(es) de " + formatHoursPtBr(params.maxFullTime) + "h " +
            (division.remainderHours < 0 ? "faltam " : "sobram ") + formatHoursPtBr(Math.abs(division.remainderHours)) + "h — " +
            "o ajuste automático só vale quando a diferença é menor que " + formatHoursPtBr(EXACT_DIVISION_ACCEPT_HOURS) + "h.\n\n"
          : "A seleção é menor que meio setor.\n\n") +
        "Ajuste a seleção, ou desmarque \"Divisão exata\" para dividir numa quantidade livre."
      );
      return;
    }
    qtd = division.groupCount;
  }

  if (lastSelectedRows.length < qtd) {
    window.alert(
      "A seleção tem " + lastSelectedRows.length + " loja(s), menos que os " + qtd + " setor(es) pedidos."
    );
    return;
  }

  var affectedOldSectorNumbers = {};
  lastSelectedRows.forEach(function (row) {
    if (isFilled(row["SETOR SISTEMA"])) {
      affectedOldSectorNumbers[row["SETOR SISTEMA"]] = true;
    }
  });

  var divisao = dividirSelecao(lastSelectedRows, qtd, params);
  var groups = divisao.grupos;

  var nextNumber = getNextSectorNumber();
  var createdHours = [];
  var novosSetores = [];

  groups.forEach(function (groupRows) {
    var radiusKm = computeGroupRadiusKm(groupRows);
    var hoursTotal = 0;
    var hoursVisit = 0;

    groupRows.forEach(function (row) {
      hoursTotal += computeWeeklyHours(row);
      hoursVisit += computeVisitHours(row);
    });
    createdHours.push(hoursTotal);

    var modal = radiusKm <= params.radiusVT ? "VT" : "Motorizado";
    var contrato = modal === "Motorizado" ? "Full Time" : (hoursTotal <= params.maxPartTime ? "Part Time" : "Full Time");
    groupRows.forEach(function (row) {
      row["SETOR SISTEMA"] = nextNumber;
      row["TIPO DE CONTRAÇÃO"] = contrato;
      row.MODAL = modal;
      row.RAIO = Math.round(radiusKm * 10) / 10;
    });

    currentStudy.sectors.push({
      number: nextNumber,
      label: String(nextNumber),
      uf: mostCommonUfFromRows(groupRows),
      modal: modal,
      contrato: contrato,
      color: UNASSIGNED_PIN_COLOR,
      hoursTotal: hoursTotal,
      hoursVisit: hoursVisit,
      storeCount: groupRows.length,
      radiusKm: Math.round(radiusKm * 10) / 10,
      attended: hoursTotal >= params.minHours
    });
    novosSetores.push(currentStudy.sectors[currentStudy.sectors.length - 1]);

    nextNumber++;
  });

  reconcileOldSectors(Object.keys(affectedOldSectorNumbers).map(Number));
  novosSetores.forEach(function (s) {
    if (!s.attended) {
      marcarSemSetor(s);
    }
  });
  colorirSetores(currentStudy, novosSetores);

  sectorSummary = currentStudy.sectors;
  sectorized = true;

  var duplicateFix = enforceDuplicateStoreSeparation();

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving division into sectors:", error);
  });

  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }
  clearDrawSelection();

  /* Report what was actually created, not what was asked for: the proportional
     split can return fewer groups than requested, and the exact split can only
     get as close to the ceiling as the stores' own hours allow. */
  var message = groups.length + " novo(s) setor(es) criado(s) a partir da seleção.";

  if (exactMode) {
    /* The split aims at total / N, which equals the cap only when the total is
       a perfect multiple. After an automatic adjustment the two differ, so
       deviation is measured against the REAL target and the cap is checked
       separately — conflating them would report a rebalanced split as "off". */
    var balancedTarget = selectionHours / groups.length;
    var overCap = createdHours.filter(function (hours) {
      return hours > divisao.teto + 0.05;
    }).length;
    var worstDeviation = Math.max.apply(null, createdHours.map(function (hours) {
      return Math.abs(hours - balancedTarget);
    }));

    if (division.adjusted) {
      message +=
        "\n\nAjuste automático: o total difere " + formatHoursPtBr(Math.abs(division.remainderHours)) + "h de " +
        groups.length + " × " + formatHoursPtBr(params.maxFullTime) + "h, então os setores foram reequilibrados " +
        "em torno de " + formatHoursPtBr(balancedTarget) + "h cada, em vez do teto.";
    }

    message +=
      "\n\nHoras por setor: " + createdHours.map(formatHoursPtBr).join(" / ") + "h " +
      "(alvo " + formatHoursPtBr(balancedTarget) + "h).\n" +
      "Maior desvio: " + formatHoursPtBr(worstDeviation) + "h.";

    if (worstDeviation > EXACT_DIVISION_DISPLAY_HOURS) {
      message +=
        "\nO total fecha, mas as horas de cada loja não permitem cravar o alvo em todos os setores " +
        "mantendo cada um em bloco, dentro do raio e da mesorregião.";
    }
    if (overCap > 0) {
      message += "\n" + overCap + " setor(es) ficaram acima do limite de " + formatHoursPtBr(divisao.teto) + "h.";
    }
  }

  var semMinimo = novosSetores.filter(function (s) { return !s.attended; }).length;
  if (semMinimo > 0) {
    message += "\n\n" + semMinimo + " deles ficaram abaixo da carga mínima de " + formatHoursPtBr(params.minHours) + "h e estão como Sem Setor.";
  }

  var acimaDoMaximo = createdHours.filter(function (hours) { return hours > params.maxFullTime * (1 + MARGEM_ENCAIXE) + 0.05; }).length;
  if (!exactMode && acimaDoMaximo > 0) {
    message += "\n\n" + acimaDoMaximo + " setor(es) passam da carga máxima de " + formatHoursPtBr(params.maxFullTime) +
      "h porque foram pedidos menos setores do que o total da seleção exige.";
  }

  if (groups.length !== qtd) {
    message += "\n\n" + mensagemSetoresExtras(qtd, groups.length, params.radiusMotorizado);
  }

  message += buildDuplicateFixMessage(duplicateFix);
  window.alert(message);
}

/**
 * After moving stores out of their old sector, that sector's totals
 * (hours, store count, radius...) would be stale; recompute them from
 * whichever stores are still there, or drop the sector entirely if none
 * are left.
 */
function reconcileOldSectors(oldNumbers) {
  oldNumbers.forEach(function (oldNumber) {
    var sector = currentStudy.sectors.filter(function (s) { return s.number === oldNumber; })[0];
    if (!sector) {
      return;
    }

    var remainingRows = currentStudy.rows.filter(function (row) { return row["SETOR SISTEMA"] === oldNumber; });

    if (remainingRows.length === 0) {
      currentStudy.sectors = currentStudy.sectors.filter(function (s) { return s.number !== oldNumber; });
      return;
    }

    var radiusKm = computeGroupRadiusKm(remainingRows);
    var hoursTotal = 0;
    var hoursVisit = 0;
    remainingRows.forEach(function (row) {
      hoursTotal += computeWeeklyHours(row);
      hoursVisit += computeVisitHours(row);
    });

    sector.storeCount = remainingRows.length;
    sector.hoursTotal = hoursTotal;
    sector.hoursVisit = hoursVisit;
    sector.radiusKm = Math.round(radiusKm * 10) / 10;
    sector.uf = mostCommonUfFromRows(remainingRows);
    aplicarCargaMinima(sector);
  });
}

/** Setor cinza, sem modal nem contrato nas lojas. */
function marcarSemSetor(sector) {
  sector.attended = false;
  sector.color = UNASSIGNED_PIN_COLOR;
  currentStudy.rows.forEach(function (row) {
    if (row["SETOR SISTEMA"] === sector.number) {
      row["TIPO DE CONTRAÇÃO"] = "";
      row.MODAL = "";
    }
  });
}

/**
 * Abaixo da carga mínima o setor é "Sem Setor" (cinza); ao atingir o mínimo
 * ele ganha cor. Setores replicados da planilha ficam como vieram.
 */
function aplicarCargaMinima(sector) {
  if (sector.setorReplicado) {
    return;
  }
  var atende = sector.hoursTotal >= readSectorizationParams().minHours;
  if (!atende) {
    marcarSemSetor(sector);
  } else if (!sector.attended || sector.color === UNASSIGNED_PIN_COLOR) {
    sector.attended = true;
    colorirSetores(currentStudy, [sector]);
  }
}

/* ---------- Atribuir ao setor (moves the Desenhar selection into a chosen sector) ---------- */

function initAtribuirTool() {
  initMenuCores();
  document.getElementById("btn-atribuir").addEventListener("click", runAtribuirClick);
}

function runAtribuirClick() {
  if (isReadOnlyMode) {
    return;
  }

  var targetNumber = Math.floor(Number(document.getElementById("atribuir-setor").value));

  if (!targetNumber || targetNumber < 1) {
    window.alert("Informe um número de setor válido.");
    return;
  }
  if (lastSelectedRows.length === 0) {
    window.alert('Use o botão "Desenhar" para selecionar lojas no mapa antes de atribuir.');
    return;
  }

  var movedCount = lastSelectedRows.length;
  var affectedOldSectorNumbers = {};
  lastSelectedRows.forEach(function (row) {
    var currentNumber = row["SETOR SISTEMA"];
    if (isFilled(currentNumber) && currentNumber !== targetNumber) {
      affectedOldSectorNumbers[currentNumber] = true;
    }
  });

  var targetSector = currentStudy.sectors.filter(function (s) { return s.number === targetNumber; })[0];

  if (!targetSector) {
    targetSector = {
      number: targetNumber,
      label: String(targetNumber),
      uf: "",
      modal: "",
      contrato: "",
      color: UNASSIGNED_PIN_COLOR,
      hoursTotal: 0,
      hoursVisit: 0,
      storeCount: 0,
      radiusKm: 0,
      attended: false
    };
    currentStudy.sectors.push(targetSector);
  }

  lastSelectedRows.forEach(function (row) {
    row["SETOR SISTEMA"] = targetNumber;
  });

  recomputeSectorAggregates(targetSector, readSectorizationParams());
  aplicarCargaMinima(targetSector);
  reconcileOldSectors(Object.keys(affectedOldSectorNumbers).map(Number));

  sectorSummary = currentStudy.sectors;
  sectorized = true;

  var duplicateFix = enforceDuplicateStoreSeparation();

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error assigning stores to sector:", error);
  });

  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }
  clearDrawSelection();

  window.alert(movedCount + " loja(s) atribuída(s) ao setor " + targetNumber + "." + buildDuplicateFixMessage(duplicateFix));
}

/**
 * Recomputes a sector's totals and Modal/Contrato classification from
 * every store currently pointing to it (existing members plus whatever
 * was just merged in), and writes that classification back onto those
 * stores so they stay consistent with the sector they now belong to.
 */
function recomputeSectorAggregates(sector, params) {
  var memberRows = currentStudy.rows.filter(function (row) { return row["SETOR SISTEMA"] === sector.number; });
  if (memberRows.length === 0) {
    return;
  }

  var radiusKm = computeGroupRadiusKm(memberRows);
  var hoursTotal = 0;
  var hoursVisit = 0;
  memberRows.forEach(function (row) {
    hoursTotal += computeWeeklyHours(row);
    hoursVisit += computeVisitHours(row);
  });

  var modal = radiusKm <= params.radiusVT ? "VT" : "Motorizado";
  var contrato = modal === "Motorizado" ? "Full Time" : (hoursTotal <= params.maxPartTime ? "Part Time" : "Full Time");

  memberRows.forEach(function (row) {
    row["TIPO DE CONTRAÇÃO"] = contrato;
    row.MODAL = modal;
    row.RAIO = Math.round(radiusKm * 10) / 10;
  });

  sector.uf = mostCommonUfFromRows(memberRows);
  sector.modal = modal;
  sector.contrato = contrato;
  sector.hoursTotal = hoursTotal;
  sector.hoursVisit = hoursVisit;
  sector.storeCount = memberRows.length;
  sector.radiusKm = Math.round(radiusKm * 10) / 10;
}

/**
 * Fixes any sector assignment that put two rows of the same duplicate-
 * store group (findDuplicateStoreGroups: same CNPJ + "NOME PDV" +
 * coordinates, i.e. the same physical PDV with more than one service
 * line) into the same sector — each line needs a different
 * collaborator, so it needs a different sector. Called after every
 * operation that can set SETOR SISTEMA (Setorizar, Dividir, Atribuir).
 *
 * For each conflicting row (the 2nd, 3rd, ... row of a group to land in
 * a sector another member already occupies), it's reassigned to
 * whichever OTHER attended sector is geographically closest (by
 * centroid) among those that don't already hold a member of the same
 * group. This is a plain move, not a weight-preserving swap — these
 * conflicts are expected to be rare (one real duplicate PDV, not a
 * systemic pattern), so a small, local hour shift in the two sectors
 * involved is an acceptable trade for guaranteeing the separation.
 * Returns how many rows were moved and how many conflicts had nowhere
 * else to go (e.g. only one attended sector exists at all).
 */
function enforceDuplicateStoreSeparation() {
  var rows = currentStudy.rows;
  var duplicateGroups = findDuplicateStoreGroups(rows);
  if (duplicateGroups.length === 0) {
    return { moved: 0, unresolved: 0 };
  }

  var params = readSectorizationParams();
  var affectedOldSectorNumbers = {};
  var affectedNewSectorNumbers = {};
  var movedCount = 0;
  var unresolvedCount = 0;

  duplicateGroups.forEach(function (indices) {
    var seenSectors = {};
    indices.forEach(function (index) {
      var row = rows[index];
      var sectorNumber = row["SETOR SISTEMA"];
      if (!isFilled(sectorNumber)) {
        return;
      }
      if (!seenSectors[sectorNumber]) {
        seenSectors[sectorNumber] = true;
        return;
      }

      // Conflict: this row shares its sector with another line of the
      // same PDV. Every sector already holding a member of this group
      // (not just the one being vacated) is off-limits for the move.
      var excludedSectors = {};
      indices.forEach(function (otherIndex) {
        var otherSectorNumber = rows[otherIndex]["SETOR SISTEMA"];
        if (isFilled(otherSectorNumber)) {
          excludedSectors[otherSectorNumber] = true;
        }
      });

      var bestSector = null;
      var bestDistance = Infinity;
      currentStudy.sectors.forEach(function (sector) {
        if (!sector.attended || excludedSectors[sector.number]) {
          return;
        }
        var memberRows = rows.filter(function (r) { return r["SETOR SISTEMA"] === sector.number; });
        if (memberRows.length === 0) {
          return;
        }
        /* A troca automática também respeita mesorregião e raio máximo. */
        var mesmaMeso = memberRows.every(function (r) {
          return chaveMesorregiao(r.UF, r.CIDADE) === chaveMesorregiao(row.UF, row.CIDADE);
        });
        if (!mesmaMeso || (params.radiusMotorizado > 0 && computeGroupRadiusKm(memberRows.concat([row])) > params.radiusMotorizado)) {
          return;
        }
        var centroid = computeCentroid(memberRows, memberRows.map(function (_, i) { return i; }));
        var distance = haversineDistanceKm(row.LATITUDE, row.LONGITUDE, centroid.lat, centroid.lon);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestSector = sector;
        }
      });

      if (bestSector) {
        affectedOldSectorNumbers[sectorNumber] = true;
        affectedNewSectorNumbers[bestSector.number] = true;
        row["SETOR SISTEMA"] = bestSector.number;
        excludedSectors[bestSector.number] = true;
        movedCount++;
      } else {
        unresolvedCount++;
      }
    });
  });

  Object.keys(affectedNewSectorNumbers).forEach(function (numberStr) {
    var sector = currentStudy.sectors.filter(function (s) { return s.number === Number(numberStr); })[0];
    if (sector) {
      recomputeSectorAggregates(sector, params);
    }
  });
  reconcileOldSectors(Object.keys(affectedOldSectorNumbers).map(Number));

  return { moved: movedCount, unresolved: unresolvedCount };
}

function getNextSectorNumber() {
  var maxNumber = 0;
  (currentStudy.sectors || []).forEach(function (sector) {
    if (sector.number > maxNumber) {
      maxNumber = sector.number;
    }
  });
  return maxNumber + 1;
}

function mostCommonUfFromRows(rowsList) {
  var counts = {};
  rowsList.forEach(function (row) {
    if (isFilled(row.UF)) {
      counts[row.UF] = (counts[row.UF] || 0) + 1;
    }
  });
  var ufs = Object.keys(counts);
  if (ufs.length === 0) {
    return "";
  }
  return ufs.sort(function (a, b) {
    return counts[b] - counts[a];
  })[0];
}

function computeGroupRadiusKm(rowsList) {
  var sumLat = 0;
  var sumLon = 0;
  rowsList.forEach(function (row) {
    sumLat += row.LATITUDE;
    sumLon += row.LONGITUDE;
  });
  var centroidLat = sumLat / rowsList.length;
  var centroidLon = sumLon / rowsList.length;

  var maxDistance = 0;
  rowsList.forEach(function (row) {
    var distance = haversineDistanceKm(centroidLat, centroidLon, row.LATITUDE, row.LONGITUDE);
    if (distance > maxDistance) {
      maxDistance = distance;
    }
  });
  return maxDistance;
}


/**
 * Point-in-polygon test using the winding number rule (not even-odd).
 * A freehand pencil path very often crosses itself (loops while going
 * around a tight cluster of points, natural hand wobble, etc.); the
 * even-odd rule turns each self-crossing into an alternating hole,
 * while winding number treats every area the path swept over as
 * "inside" regardless of how many times the line loops over it.
 */
function isPointInPolygon(point, polygonPoints) {
  var x = point.lng;
  var y = point.lat;
  var windingNumber = 0;

  for (var i = 0; i < polygonPoints.length; i++) {
    var current = polygonPoints[i];
    var next = polygonPoints[(i + 1) % polygonPoints.length];

    if (current.lat <= y) {
      if (next.lat > y && isLeftOfLine(current, next, x, y) > 0) {
        windingNumber++;
      }
    } else if (next.lat <= y && isLeftOfLine(current, next, x, y) < 0) {
      windingNumber--;
    }
  }

  return windingNumber !== 0;
}

/** >0 if (x,y) is left of the line a->b, <0 if right, 0 if exactly on it. */
function isLeftOfLine(a, b, x, y) {
  return (b.lng - a.lng) * (y - a.lat) - (x - a.lng) * (b.lat - a.lat);
}

function showSelectionStats(selectedRows) {
  var el = document.getElementById("selection-stats");

  if (selectedRows.length === 0) {
    el.hidden = false;
    el.textContent = "Nenhuma loja dentro da área desenhada.";
    return;
  }

  var totalHours = selectedRows.reduce(function (sum, row) {
    return sum + computeWeeklyHours(row);
  }, 0);
  // Same "Carga horária máxima Full Time" the sidebar and the real
  // Dividir (exact mode) already use — a hardcoded 44h here used to
  // disagree with whatever that field was actually set to (e.g. 42h).
  var sectorHoursCap = readSectorizationParams().maxFullTime || 0;
  var suggestedSectors = sectorHoursCap > 0 ? Math.ceil(totalHours / sectorHoursCap) : 0;

  el.hidden = false;
  el.textContent =
    selectedRows.length + " loja(s) selecionada(s) · " +
    (Math.round(totalHours * 10) / 10) + "h totais · " +
    "sugestão: " + suggestedSectors + " setor(es) (÷" + formatHoursPtBr(sectorHoursCap) + "h)";
}

/**
 * Co-located stores (a mall, a chain with two banners at one address, the same
 * address geocoded twice) stack into one visible dot, so every store but the
 * topmost becomes unclickable and invisible. This fans each such group out
 * onto a small circle around the shared point.
 *
 * Returns a lookup keyed by the row's index in study.rows, each entry holding
 * the LatLng the pin should be DRAWN at plus how many stores share the spot.
 *
 * The row's own LATITUDE/LONGITUDE are never modified. They feed
 * sectorization, the day scheduler, every haversine distance and the billable
 * Google Routes calls — displacing them would corrupt the study to solve what
 * is purely a rendering problem.
 *
 * Offsets are computed in screen pixels (not degrees) so the gap stays
 * constant as the user zooms; that is why initMap() re-renders on zoomend
 * whenever a group was actually fanned out.
 */
function buildPinSpreadPositions(rows) {
  var groups = {};

  rows.forEach(function (row, index) {
    if (!isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
      return;
    }
    /* 5 decimals is roughly 1 m, so rows land in the same bucket only when
       they are genuinely on top of each other, not merely nearby. */
    var key = Number(row.LATITUDE).toFixed(5) + "," + Number(row.LONGITUDE).toFixed(5);
    if (!groups[key]) {
      groups[key] = [];
    }
    groups[key].push(index);
  });

  var positions = {};
  hasSpreadPins = false;

  Object.keys(groups).forEach(function (key) {
    var indices = groups[key];
    var anchor = rows[indices[0]];
    var center = L.latLng(anchor.LATITUDE, anchor.LONGITUDE);

    if (indices.length === 1) {
      positions[indices[0]] = { latLng: center, sharedCount: 1 };
      return;
    }

    hasSpreadPins = true;

    /* Ring sized so neighbours on it stay PIN_SPREAD_PIXELS apart: a group of
       12 fans wider than a group of 2, instead of crowding back onto the same
       small circle. */
    var count = indices.length;
    var radiusPx = Math.max(PIN_SPREAD_PIXELS, (PIN_SPREAD_PIXELS * count) / (2 * Math.PI));
    var centerPoint = mapInstance.latLngToLayerPoint(center);

    indices.forEach(function (rowIndex, i) {
      var angle = (2 * Math.PI * i) / count;
      positions[rowIndex] = {
        latLng: mapInstance.layerPointToLatLng(
          L.point(
            centerPoint.x + radiusPx * Math.cos(angle),
            centerPoint.y + radiusPx * Math.sin(angle)
          )
        ),
        sharedCount: count
      };
    });
  });

  return positions;
}

function renderMapPins() {
  if (markerLayer) {
    mapInstance.removeLayer(markerLayer);
  }
  markerLayer = L.layerGroup();

  var skipped = 0;

  /* While any sector is isolated (see toggleIsolatedSector), every other
     sector's stores are left out of `visibleRows` entirely — not just
     dimmed — so they visually disappear from the map, per setor. */
  var visibleRows = currentStudy.rows.filter(function (row) {
    return naRegiao(row) &&
      (isolatedSectorNumbers.length === 0 || isolatedSectorNumbers.indexOf(row["SETOR SISTEMA"]) !== -1);
  });

  var positions = buildPinSpreadPositions(visibleRows);

  /* Rows sharing CNPJ + "NOME PDV" + coordinates are the same physical
     PDV receiving more than one service line (one row per line, each
     meant for a different sector/collaborator). The badge shows how
     many lines that PDV has, so it's obvious at a glance which stores
     need more than one promoter. */
  var duplicateCountByIndex = {};
  findDuplicateStoreGroups(visibleRows).forEach(function (indices) {
    indices.forEach(function (idx) {
      duplicateCountByIndex[idx] = indices.length;
    });
  });

  visibleRows.forEach(function (row, index) {
    if (!isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
      skipped++;
      return;
    }

    var color = getRowPinColor(row);
    var placement = positions[index];
    var isSpread = placement.sharedCount > 1;

    /* Hairline back to the true coordinate, so a displaced pin reads as
       "nudged aside to be visible" instead of as wrong geocoding. */
    if (isSpread) {
      L.polyline([L.latLng(row.LATITUDE, row.LONGITUDE), placement.latLng], {
        color: color,
        weight: 1,
        opacity: 0.45
      }).addTo(markerLayer);
    }

    L.circleMarker(placement.latLng, {
      radius: 6,
      color: color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.85
    })
      .bindTooltip(escapeHtml(String(row["NOME PDV"] || "Loja")))
      .bindPopup(buildStorePopupHtml(row, isSpread ? placement.sharedCount : 0), {
        className: "store-popup-wrap"
      })
      .on("click", function () {
        if (isResumoPanelOpen() && resumoReportHandle && isFilled(row["SETOR SISTEMA"])) {
          resumoReportHandle.highlightSector(row["SETOR SISTEMA"]);
        }
      })
      .addTo(markerLayer);

    var lineCount = duplicateCountByIndex[index];
    if (lineCount > 1) {
      L.marker(placement.latLng, {
        icon: L.divIcon({
          html: '<div class="duplicate-line-badge" title="' + lineCount + ' linhas de atendimento neste PDV (mesmo CNPJ/Nome PDV/coordenadas)">' + lineCount + '</div>',
          className: "duplicate-line-badge-icon",
          iconSize: [16, 16],
          iconAnchor: [-4, 10]
        }),
        interactive: false,
        keyboard: false
      }).addTo(markerLayer);
    }
  });

  markerLayer.addTo(mapInstance);
  updatePinsWarning(skipped);

  renderEmployeePins();
}

/**
 * Shows every geocoded collaborator as a house-shaped pin (hidden
 * entirely when "Mostrar colaboradores no mapa" is off). The house is
 * colored with the sector's own color when the collaborator is
 * allocated to one, or gray (the same tone used for unassigned stores)
 * when they aren't linked to any sector yet — so an unstaffed
 * collaborator stands out at a glance. Clicking one opens a popup
 * where the collaborator can be manually assigned to a sector (Full
 * Time/Part Time list) or have their current sector highlighted on
 * the map — the same highlight used by the Resumo table.
 */
function renderEmployeePins() {
  if (employeeMarkerLayer) {
    mapInstance.removeLayer(employeeMarkerLayer);
  }
  employeeMarkerLayer = L.layerGroup();

  if (showEmployeePins) {
    (currentStudy.employees || []).forEach(function (employee) {
      if (!naRegiao(employee) || !isFilled(employee.LATITUDE) || !isFilled(employee.LONGITUDE)) {
        return;
      }

      var icon = L.divIcon({
        html: '<div class="employee-pin" style="background-color:' + escapeHtml(getEmployeePinColor(employee)) + ';">🏠</div>',
        className: "employee-pin-icon",
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });

      var marker = L.marker([employee.LATITUDE, employee.LONGITUDE], { icon: icon })
        .bindTooltip(escapeHtml(String(employee["NOME COLABORADOR"] || "Colaborador")))
        .bindPopup(function () { return buildEmployeePopupHtml(employee); }, { className: "store-popup-wrap" })
        .on("popupopen", function (event) {
          wireEmployeePopup(event.popup, employee);
        })
        .addTo(employeeMarkerLayer);
    });
  }

  employeeMarkerLayer.addTo(mapInstance);
}

/** The color of an employee's house pin: the sector's own color when allocated, or gray when not linked to any sector. */
function getEmployeePinColor(employee) {
  var assignedSector = getEmployeeAssignedSector(currentStudy, employee);
  return assignedSector ? assignedSector.color : UNASSIGNED_PIN_COLOR;
}

function buildEmployeePopupHtml(employee) {
  var assignedSector = getEmployeeAssignedSector(currentStudy, employee);

  var fields = [
    { label: "Nome", value: employee["NOME COLABORADOR"] },
    { label: "Contrato", value: employee.CONTRATO },
    { label: "Modal", value: employee.MODAL },
    { label: "Cidade", value: employee.CIDADE },
    { label: "Setor atual", value: assignedSector ? assignedSector.label : null }
  ];

  var rowsHtml = fields.map(function (field) {
    var display = isFilled(field.value) ? escapeHtml(String(field.value)) : "—";
    return (
      '<div class="store-popup-row">' +
      '<span class="store-popup-label">' + escapeHtml(field.label) + "</span>" +
      '<span class="store-popup-value">' + display + "</span>" +
      "</div>"
    );
  }).join("");

  var assignFieldHtml = "";
  if (!isReadOnlyMode) {
    var sectorOptionsHtml = buildEmployeeSectorOptionsHtml(employee, assignedSector);
    assignFieldHtml =
      '<div class="form-field">' +
      '<label>Atribuir a um setor</label>' +
      '<select class="text-input employee-assign-select">' + sectorOptionsHtml + "</select>" +
      "</div>" +
      '<div class="employee-popup-actions">' +
      '<button type="button" class="btn btn-secondary employee-assign-btn">Atribuir</button>' +
      '<button type="button" class="btn btn-secondary employee-focus-btn"' + (assignedSector ? "" : " disabled") + '>🎯 Realçar setor</button>' +
      "</div>";
  } else if (assignedSector) {
    assignFieldHtml = '<div class="employee-popup-actions">' +
      '<button type="button" class="btn btn-secondary employee-focus-btn">🎯 Realçar setor</button>' +
      "</div>";
  }

  return (
    '<div class="store-popup employee-popup">' +
    rowsHtml +
    assignFieldHtml +
    "</div>"
  );
}

function buildEmployeeSectorOptionsHtml(employee, assignedSector) {
  var sectors = getEligibleSectorsForEmployee(currentStudy, employee);
  if (assignedSector && sectors.indexOf(assignedSector) === -1) {
    sectors = sectors.concat([assignedSector]);
  }
  var fullTimeSectors = sectors.filter(function (s) { return s.contrato === "Full Time"; });
  var partTimeSectors = sectors.filter(function (s) { return s.contrato === "Part Time"; });
  var assignedNumber = assignedSector ? assignedSector.number : null;

  function optionHtml(sector) {
    return (
      '<option value="' + sector.number + '"' + (sector.number === assignedNumber ? " selected" : "") + ">" +
      "Setor " + escapeHtml(String(sector.label)) + " (" + escapeHtml(sector.modal || "—") + ")" +
      "</option>"
    );
  }

  return (
    '<option value="">— Nenhum —</option>' +
    (fullTimeSectors.length > 0 ? '<optgroup label="Full Time">' + fullTimeSectors.map(optionHtml).join("") + "</optgroup>" : "") +
    (partTimeSectors.length > 0 ? '<optgroup label="Part Time">' + partTimeSectors.map(optionHtml).join("") + "</optgroup>" : "")
  );
}

function wireEmployeePopup(popup, employee) {
  var el = popup.getElement();
  var select = el.querySelector(".employee-assign-select");
  var assignBtn = el.querySelector(".employee-assign-btn");
  var focusBtn = el.querySelector(".employee-focus-btn");

  /* select/assignBtn don't exist at all in read-only mode -- buildEmployeePopupHtml
     never renders them (see isReadOnlyMode branch there), not just hides them. */
  if (!isReadOnlyMode && select && assignBtn) {
    assignBtn.addEventListener("click", function () {
      var value = select.value;
      if (value === "") {
        clearEmployeeAssignment(currentStudy, employee);
      } else {
        assignEmployeeToSector(currentStudy, employee, Number(value));
      }

      updateStudy(currentStudy).catch(function (error) {
        console.error("Error saving manual allocation:", error);
      });

      mapInstance.closePopup();
      renderMapPins();
      if (isResumoPanelOpen()) {
        renderResumoContent();
      }
    });
  }

  if (!focusBtn) {
    return;
  }

  focusBtn.addEventListener("click", function () {
    var sector = getEmployeeAssignedSector(currentStudy, employee);
    if (sector) {
      focusSector(sector);
    }
  });
}

/**
 * Zooms/pans the map to a sector's stores and highlights each point
 * (a ring around the marker, no connecting line). Triggered by
 * clicking a sector's row in the Resumo table.
 */
function focusSector(sector) {
  var coords = focusSectorHighlight(sector);
  if (coords.length === 0) {
    return;
  }

  /* No panel-width compensation here: the panel is docked beside the map, not
     floating over it, so the map container is already just the visible area.
     Padding it by the panel width (as this did while the panel was an
     overlay) would now push the sector off toward the right edge. */
  if (coords.length === 1) {
    mapInstance.setView(coords[0], Math.max(mapInstance.getZoom(), 13), { animate: true });
  } else {
    mapInstance.fitBounds(coords, { padding: [30, 30] });
  }
}

/** Desenha os anéis em volta das lojas do setor, sem mover o mapa. */
function focusSectorHighlight(sector) {
  var coords = currentStudy.rows
    .filter(function (row) {
      return row["SETOR SISTEMA"] === sector.number && isFilled(row.LATITUDE) && isFilled(row.LONGITUDE);
    })
    .map(function (row) {
      return [row.LATITUDE, row.LONGITUDE];
    });

  if (sectorHighlightLayer) {
    mapInstance.removeLayer(sectorHighlightLayer);
  }
  sectorHighlightLayer = L.layerGroup();

  coords.forEach(function (coord) {
    L.circleMarker(coord, {
      radius: 13,
      color: sector.color,
      weight: 3,
      fillOpacity: 0,
      opacity: 0.9
    }).addTo(sectorHighlightLayer);
  });

  sectorHighlightLayer.addTo(mapInstance);
  return coords;
}

/**
 * Centers the map on a single store and opens its popup. Wired to row clicks
 * in the Roteiros table so going from a table line to the point on the map is
 * one click instead of hunting for the pin.
 *
 * Opens a standalone L.popup instead of the row's own marker popup because
 * renderMapPins() doesn't keep a row-to-marker index — the content comes from
 * the same buildStorePopupHtml() the pins use, so they stay identical.
 */
function focusStoreOnMap(row) {
  if (!isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
    window.alert("Essa loja não tem coordenadas cadastradas, então não é possível localizá-la no mapa.");
    return;
  }

  var target = L.latLng(row.LATITUDE, row.LONGITUDE);
  mapInstance.setView(target, Math.max(mapInstance.getZoom(), 15), { animate: true });

  L.popup({ className: "store-popup-wrap" })
    .setLatLng(target)
    .setContent(buildStorePopupHtml(row))
    .openOn(mapInstance);
}

function buildStorePopupHtml(row, sharedCount) {
  var fields = [
    { label: "ID", value: row["CODIGO PDV"] },
    { label: "Setor", value: getSectorLabelForRow(row) },
    { label: "Rede", value: row.REDE },
    { label: "Nome do PDV", value: row["NOME PDV"] },
    { label: "Cidade", value: row.CIDADE },
    { label: "Frequência", value: row.FREQUENCIA },
    { label: "Tempo Visita", value: row["TEMPO VISITA"] }
  ];

  var rowsHtml = fields.map(function (field) {
    var display = isFilled(field.value) ? escapeHtml(String(field.value)) : "—";
    return (
      '<div class="store-popup-row">' +
      '<span class="store-popup-label">' + escapeHtml(field.label) + "</span>" +
      '<span class="store-popup-value">' + display + "</span>" +
      "</div>"
    );
  }).join("");

  /* Spelled out because the pin is deliberately NOT at its own coordinate
     here — without this note a nudged pin looks like bad geocoding. */
  var spreadNote = sharedCount > 1
    ? '<div class="store-popup-note">Pino afastado para não cobrir as outras ' +
      (sharedCount - 1) + " loja(s) nesta mesma coordenada. A linha fina liga à posição real.</div>"
    : "";

  return (
    '<div class="store-popup">' +
    rowsHtml +
    buildSectorTotalsPopupSection(row) +
    buildRoutePopupSection(row) +
    spreadNote +
    "</div>"
  );
}

/**
 * Sector-level totals under the store's own Frequência / Tempo Visita, so a
 * pin answers both "what does this store cost" and "what does its whole
 * sector add up to" without opening the Resumo panel.
 *
 * Reads the aggregates stored on the sector rather than re-summing the member
 * rows, and formats them with sector-report.js's own formatHours — the point
 * is that this popup and the Resumo table can never disagree. If the stored
 * values are stale, both show the same stale number, which is a visible bug
 * rather than two screens quietly contradicting each other.
 */
function buildSectorTotalsPopupSection(row) {
  var sector = getSectorForRow(row);
  if (!sector) {
    return "";
  }

  var totals = [
    { label: "Horas totais", value: formatHours(sector.hoursTotal || 0) },
    { label: "Horas de visita", value: formatHours(sector.hoursVisit || 0) },
    { label: "Lojas no setor", value: String(sector.storeCount || 0) }
  ];

  var totalsHtml = totals.map(function (total) {
    return (
      '<div class="store-popup-row">' +
      '<span class="store-popup-label">' + escapeHtml(total.label) + "</span>" +
      '<span class="store-popup-value">' + escapeHtml(total.value) + "</span>" +
      "</div>"
    );
  }).join("");

  return (
    '<div class="store-popup-section">' +
    '<div class="store-popup-section-title">Totais do setor ' +
    escapeHtml(String(sector.label)) +
    "</div>" +
    totalsHtml +
    "</div>" +
    (isReadOnlyMode ? "" : montarMenuCores(currentStudy, sector))
  );
}

/** Aplica a cor escolhida no menu e atualiza mapa e Resumo. */
function trocarCorDoSetor(numero, cor) {
  var sector = currentStudy.sectors.filter(function (s) { return s.number === numero; })[0];
  if (isReadOnlyMode || !sector) {
    return;
  }
  sector.color = cor;
  sectorSummary = currentStudy.sectors;

  updateStudy(currentStudy).catch(function (error) {
    console.error("Error saving sector color:", error);
  });

  mapInstance.closePopup();
  renderMapPins();
  if (isResumoPanelOpen()) {
    renderResumoContent();
  }
  focusSectorHighlight(sector);
}

function initMenuCores() {
  /* Captura: os popups do Leaflet não deixam o clique chegar ao document. */
  document.addEventListener("click", function (event) {
    var botao = event.target.closest && event.target.closest(".cor-opcao");
    if (!botao) {
      return;
    }
    event.preventDefault();
    trocarCorDoSetor(Number(botao.closest(".cor-menu").dataset.setor), botao.dataset.cor);
  }, true);
}

/** Abre o menu de cores sobre o mapa, no centro do setor (usado pelo Resumo). */
function abrirMenuCores(sector) {
  var centro = centrosDosSetores(currentStudy.rows)[sector.number];
  if (!centro || !sector.attended) {
    return;
  }
  focusSector(sector);
  L.popup({ className: "store-popup-wrap" })
    .setLatLng([centro.lat, centro.lon])
    .setContent('<div class="store-popup">' + montarMenuCores(currentStudy, sector) + "</div>")
    .openOn(mapInstance);
}

function buildRoutePopupSection(row) {
  if (!row.ROTEIRO_SLOTS || row.ROTEIRO_SLOTS.length === 0) {
    return "";
  }

  var category = classifyVisitFrequency(row.FREQUENCIA || 0);
  var weekNote = "";
  if (category !== "semanal") {
    var weeks = row.ROTEIRO_SLOTS.map(function (slot) {
      return slot.week;
    });
    weekNote =
      '<div class="store-popup-row">' +
      '<span class="store-popup-label">Semana</span>' +
      '<span class="store-popup-value">' + escapeHtml(weeks.join(", ")) + "</span>" +
      "</div>";
  }

  var dayCellsHtml = ALL_WEEK_DAYS.map(function (day) {
    var slot = row.ROTEIRO_SLOTS.filter(function (s) {
      return s.day === day;
    })[0];
    return (
      '<div class="route-popup-day">' +
      '<span class="route-popup-day-name">' + escapeHtml(day.slice(0, 3)) + "</span>" +
      '<span class="route-popup-day-order">' + (slot ? slot.order : "—") + "</span>" +
      "</div>"
    );
  }).join("");

  return weekNote + '<div class="route-popup-days">' + dayCellsHtml + "</div>";
}

/** The sector a store belongs to, or null when it has none / none matches. */
function getSectorForRow(row) {
  var sectorNumber = row["SETOR SISTEMA"];
  if (!isFilled(sectorNumber)) {
    return null;
  }
  return sectorSummary.filter(function (sector) {
    return sector.number === sectorNumber;
  })[0] || null;
}

function getSectorLabelForRow(row) {
  var sector = getSectorForRow(row);
  return sector ? sector.label : null;
}

function getRowPinColor(row) {
  if (!sectorized || viewMode === "antes") {
    return UNASSIGNED_PIN_COLOR;
  }

  var sector = getSectorForRow(row);
  return sector ? sector.color : UNASSIGNED_PIN_COLOR;
}

function updatePinsWarning(skippedCount) {
  var el = document.getElementById("pins-warning");
  if (skippedCount > 0) {
    el.hidden = false;
    el.textContent = skippedCount + " loja(s) sem coordenadas não aparecem no mapa.";
  } else {
    el.hidden = true;
  }
}

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
