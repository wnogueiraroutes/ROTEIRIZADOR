/* =========================================================
   EVER Routing System - Gerenciador de Acessos (somente Admin)

   Cadastra quem pode usar o sistema. Cada linha da tabela `acessos`
   é uma autorização: o e-mail cadastrado aqui é o único que o banco
   deixa criar conta (supabase/schema.sql, trigger bloquear_cadastro).
   Perfil, restrição de cliente, limite semanal e "ativo" são aplicados
   pelo banco (RLS), não só por esta tela.
   ========================================================= */

var PERFIS = ["Admin", "Analistas / BKO", "Coordenadores", "BI", "Comercial", "Testes"];

var DEFAULT_CLIENTS = [
  "3M", "Ambev", "Astra", "Baston", "Black & Decker", "Boticário",
  "C.Vale", "Compartilhado", "Cruzeiro do Sul", "Ei Beleza", "Energizer",
  "Flora", "GMB Op", "Harald", "Interbrilho", "JBS", "JTI", "Kibon",
  "Kimberly", "Korin", "Lenovo", "Lindt", "Mars Choco", "Mars PET",
  "Mezzani", "Mococa", "Moet Hennessy", "Motorola", "Nivea", "Red Bull",
  "Red Bull DT", "Savencia", "Skala", "Skechers", "Suvinil", "Tirolez",
  "Vinícola Aurora", "Vitafor", "Wella", "Wella Educadores", "Wyda",
  "Xandô", "Ypê"
];

var accessList = [];

document.addEventListener("DOMContentLoaded", function () {
  populatePerfilSelect();
  populateClienteSelect();
  document.getElementById("btn-salvar-usuario").addEventListener("click", saveUser);
  document.getElementById("site-link").value = siteBaseUrl();
  document.getElementById("btn-copiar-site").addEventListener("click", function () {
    copyText(siteBaseUrl(), document.getElementById("btn-copiar-site"));
  });
  renderUsersTable();
  renderLinksTable();
  renderAuditTable();
  initLgpdTools();
});

/** Endereço público do sistema (a pasta onde este arquivo está, com login.html). */
function siteBaseUrl() {
  return new URL("login.html", window.location.href).href;
}

function populatePerfilSelect() {
  var select = document.getElementById("user-perfil");
  select.innerHTML = PERFIS.map(function (perfil) {
    return '<option value="' + escapeHtml(perfil) + '">' + escapeHtml(perfil) + "</option>";
  }).join("");
}

function populateClienteSelect() {
  var select = document.getElementById("user-cliente");
  select.innerHTML = '<option value="">Todos</option>' + DEFAULT_CLIENTS.map(clientOption).join("");

  getCustomClients()
    .then(function (custom) {
      var extra = custom.filter(function (name) {
        return DEFAULT_CLIENTS.indexOf(name) === -1;
      });
      select.innerHTML += extra.map(clientOption).join("");
    })
    .catch(function () {});
}

function clientOption(client) {
  return '<option value="' + escapeHtml(client) + '">' + escapeHtml(client) + "</option>";
}

/* ---------- Cadastrar ---------- */

function saveUser() {
  var nome = document.getElementById("user-nome").value.trim();
  var email = document.getElementById("user-email").value.trim().toLowerCase();
  var limiteRaw = document.getElementById("user-limite").value;

  if (!nome || !email || email.indexOf("@") === -1) {
    showMessage("Preencha Nome e um E-mail válido.", "error");
    return;
  }

  var record = {
    perfil: document.getElementById("user-perfil").value,
    nome: nome,
    email: email,
    grupo: document.getElementById("user-grupo").value.trim() || null,
    cliente_restricao: document.getElementById("user-cliente").value || null,
    limite_semanal: limiteRaw === "" ? null : Number(limiteRaw),
    ativo: true
  };

  sbRun(function () {
    return sb.from("acessos").insert(record);
  })
    .then(function () {
      showMessage("Acesso cadastrado. Envie o convite para " + email + ".", "success");
      document.getElementById("user-form").reset();
      populatePerfilSelect();
      populateClienteSelect();
      renderUsersTable();
    })
    .catch(function (error) {
      var duplicate = /duplicate|unique/i.test(error.message);
      showMessage(duplicate ? "Esse e-mail já está cadastrado." : "Não foi possível cadastrar: " + error.message, "error");
    });
}

function showMessage(text, type) {
  var box = document.getElementById("user-message");
  if (!text) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

/* ---------- Tabela de acessos ---------- */

function accessStatus(item) {
  if (!item.ativo) {
    return "Desativado";
  }
  return item.user_id ? "Ativo" : "Aguardando primeiro acesso";
}

function renderUsersTable() {
  sbReady
    .then(function () {
      return sb.rpc("listar_acessos");
    })
    .then(function (res) {
      if (res.error) {
        throw new Error(res.error.message);
      }
      accessList = res.data || [];
      drawUsersTable();
    })
    .catch(function (error) {
      console.error("Error loading acessos:", error);
      showMessage("Não foi possível carregar os acessos: " + error.message, "error");
    });
}

function drawUsersTable() {
  var emptyEl = document.getElementById("users-empty");
  var table = document.getElementById("users-table");

  if (accessList.length === 0) {
    emptyEl.hidden = false;
    table.innerHTML = "";
    return;
  }
  emptyEl.hidden = true;

  var myId = currentAccess && currentAccess.user_id;

  var rowsHtml = accessList.map(function (item) {
    var isMe = item.user_id && item.user_id === myId;
    var perfilSelect =
      '<select class="text-input" data-action="perfil" data-id="' + item.id + '"' + (isMe ? " disabled" : "") + ">" +
      PERFIS.map(function (perfil) {
        return '<option value="' + escapeHtml(perfil) + '"' + (perfil === item.perfil ? " selected" : "") + ">" + escapeHtml(perfil) + "</option>";
      }).join("") +
      "</select>";

    return (
      "<tr>" +
      "<td>" + escapeHtml(item.email) + "</td>" +
      "<td>" + escapeHtml(item.nome) + "</td>" +
      "<td>" + perfilSelect + "</td>" +
      "<td>" + escapeHtml(item.grupo || "—") + "</td>" +
      "<td>" + (item.limite_semanal === null ? "Ilimitado" : item.limite_semanal + "/semana") + "</td>" +
      "<td>" + escapeHtml(item.cliente_restricao || "Todos") + "</td>" +
      "<td>" + escapeHtml(accessStatus(item)) + "</td>" +
      "<td>" + (item.ultimo_login ? new Date(item.ultimo_login).toLocaleString("pt-BR") : "—") + "</td>" +
      "<td>" +
      '<button class="link-open" data-action="convite" data-id="' + item.id + '">Copiar convite</button> ' +
      '<button class="link-open" data-action="exportar" data-id="' + item.id + '">Exportar dados</button> ' +
      (isMe
        ? ""
        : '<button class="link-open" data-action="ativo" data-id="' + item.id + '">' + (item.ativo ? "Desativar" : "Ativar") + "</button> " +
          '<button class="link-danger" data-action="excluir" data-id="' + item.id + '">Excluir</button>') +
      "</td>" +
      "</tr>"
    );
  }).join("");

  table.innerHTML =
    "<thead><tr><th>E-mail</th><th>Nome</th><th>Perfil</th><th>Grupo</th><th>Limite</th><th>Restrição de cliente</th><th>Status</th><th>Último login</th><th></th></tr></thead>" +
    "<tbody>" + rowsHtml + "</tbody>";

  table.querySelectorAll("[data-action]").forEach(function (element) {
    var eventName = element.tagName === "SELECT" ? "change" : "click";
    element.addEventListener(eventName, function () {
      handleRowAction(element);
    });
  });
}

function handleRowAction(element) {
  var item = accessList.filter(function (entry) {
    return entry.id === element.dataset.id;
  })[0];
  if (!item) {
    return;
  }
  var action = element.dataset.action;

  if (action === "convite") {
    var text =
      "Olá, " + item.nome + "! Você foi cadastrado(a) no sistema de roteirização da EVER.\n" +
      "1) Abra: " + siteBaseUrl() + "\n" +
      "2) Clique em \"Primeiro acesso\" e crie a sua senha usando este e-mail: " + item.email + "\n" +
      "3) Confirme o e-mail que você vai receber e entre normalmente.";
    copyText(text, element);
    return;
  }

  if (action === "perfil") {
    updateAccess(item.id, { perfil: element.value });
    return;
  }

  if (action === "ativo") {
    updateAccess(item.id, { ativo: !item.ativo });
    return;
  }

  if (action === "exportar") {
    sbRun(function () {
      return sb.rpc("exportar_dados_titular", { p_email: item.email });
    })
      .then(function (data) {
        downloadJson(data, "dados-" + item.email.replace(/[^\w.-]/g, "_") + ".json");
        renderAuditTable();
      })
      .catch(function (error) {
        showMessage("Não foi possível exportar: " + error.message, "error");
      });
    return;
  }

  if (action === "excluir") {
    if (window.confirm("Excluir o acesso e a conta de " + item.email + "? A pessoa perde o acesso imediatamente e a conta é apagada.")) {
      sbRun(function () {
        return sb.rpc("excluir_titular", { p_acesso_id: item.id });
      })
        .then(renderUsersTable)
        .catch(function (error) {
          showMessage("Não foi possível excluir: " + error.message, "error");
        });
    }
  }
}

function updateAccess(id, patch) {
  sbRun(function () {
    return sb.from("acessos").update(patch).eq("id", id);
  })
    .then(renderUsersTable)
    .catch(function (error) {
      showMessage("Não foi possível atualizar: " + error.message, "error");
      renderUsersTable();
    });
}

/* ---------- Links externos ---------- */

function renderLinksTable() {
  sbRun(function () {
    return sb
      .from("links_externos")
      .select("id,titulo,criado_em,expira_em")
      .gt("expira_em", new Date().toISOString())
      .order("criado_em", { ascending: false });
  })
    .then(function (links) {
      var emptyEl = document.getElementById("links-empty");
      var table = document.getElementById("links-table");

      if (links.length === 0) {
        emptyEl.hidden = false;
        table.innerHTML = "";
        return;
      }
      emptyEl.hidden = true;

      table.innerHTML =
        "<thead><tr><th>Estudo</th><th>Criado em</th><th>Expira em</th><th></th></tr></thead><tbody>" +
        links.map(function (link) {
          return (
            "<tr><td>" + escapeHtml(link.titulo || "—") + "</td>" +
            "<td>" + new Date(link.criado_em).toLocaleString("pt-BR") + "</td>" +
            "<td>" + new Date(link.expira_em).toLocaleString("pt-BR") + "</td>" +
            '<td><button class="link-danger" data-link="' + link.id + '">Revogar</button></td></tr>'
          );
        }).join("") +
        "</tbody>";

      table.querySelectorAll("[data-link]").forEach(function (button) {
        button.addEventListener("click", function () {
          if (window.confirm("Revogar este link? Quem o recebeu deixa de conseguir abrir.")) {
            sbRun(function () {
              return sb.from("links_externos").delete().eq("id", button.dataset.link);
            }).then(renderLinksTable);
          }
        });
      });
    })
    .catch(function (error) {
      console.error("Error loading links:", error);
    });
}

/* ---------- LGPD: direitos do titular, retenção e auditoria ---------- */

var lgpdResults = [];

function initLgpdTools() {
  document.getElementById("lgpd-btn-buscar").addEventListener("click", searchEmployees);
  document.getElementById("lgpd-busca").addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      searchEmployees();
    }
  });
  document.getElementById("lgpd-btn-exportar").addEventListener("click", function () {
    downloadJson({ gerado_em: new Date().toISOString(), colaboradores: lgpdResults }, "colaboradores-titular.json");
  });
  document.getElementById("lgpd-btn-anonimizar").addEventListener("click", anonymizeSelected);
  document.getElementById("lgpd-btn-limpeza").addEventListener("click", runRetentionCleanup);
}

function showBox(id, text, type) {
  var box = document.getElementById(id);
  box.hidden = !text;
  box.textContent = text || "";
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

function searchEmployees() {
  var term = document.getElementById("lgpd-busca").value.trim();
  showBox("lgpd-message", "");

  sbRun(function () {
    return sb.rpc("buscar_colaboradores", { p_termo: term });
  })
    .then(function (rows) {
      lgpdResults = rows || [];
      var table = document.getElementById("lgpd-table");
      document.getElementById("lgpd-acoes").hidden = lgpdResults.length === 0;

      if (lgpdResults.length === 0) {
        table.innerHTML = "";
        showBox("lgpd-message", "Nenhum colaborador encontrado.", "success");
        return;
      }

      table.innerHTML =
        "<thead><tr><th></th><th>Nome</th><th>Código</th><th>Cidade/UF</th><th>Endereço</th><th>Estudo</th><th>Cliente</th></tr></thead><tbody>" +
        lgpdResults.map(function (row) {
          return (
            '<tr><td><input type="checkbox" class="lgpd-check" data-id="' + row.id + '" /></td>' +
            "<td>" + escapeHtml(row.nome) + "</td>" +
            "<td>" + escapeHtml(row.codigo || "—") + "</td>" +
            "<td>" + escapeHtml((row.cidade || "—") + "/" + (row.uf || "—")) + "</td>" +
            "<td>" + escapeHtml([row.logradouro, row.bairro].filter(Boolean).join(", ") || "—") + "</td>" +
            "<td>" + escapeHtml(row.estudo || "—") + "</td>" +
            "<td>" + escapeHtml(row.cliente || "—") + "</td></tr>"
          );
        }).join("") +
        "</tbody>";
    })
    .catch(function (error) {
      showBox("lgpd-message", "Erro na busca: " + error.message, "error");
    });
}

function anonymizeSelected() {
  var ids = Array.prototype.map.call(document.querySelectorAll(".lgpd-check:checked"), function (box) {
    return Number(box.dataset.id);
  });
  if (ids.length === 0) {
    showBox("lgpd-message", "Marque ao menos um registro.", "error");
    return;
  }
  if (!window.confirm("Anonimizar " + ids.length + " registro(s)? Nome, endereço e coordenadas serão apagados e isso NÃO pode ser desfeito.")) {
    return;
  }

  sbRun(function () {
    return sb.rpc("anonimizar_colaboradores", { p_ids: ids });
  })
    .then(function (total) {
      showBox("lgpd-message", total + " registro(s) anonimizado(s).", "success");
      document.getElementById("lgpd-table").innerHTML = "";
      document.getElementById("lgpd-acoes").hidden = true;
      lgpdResults = [];
      renderAuditTable();
    })
    .catch(function (error) {
      showBox("lgpd-message", "Não foi possível anonimizar: " + error.message, "error");
    });
}

function runRetentionCleanup() {
  if (!window.confirm("Apagar definitivamente estudos na lixeira há mais de 30 dias, links vencidos e auditoria com mais de 12 meses?")) {
    return;
  }
  sbRun(function () {
    return sb.rpc("manutencao_lgpd", { p_dias_lixeira: 30, p_meses_auditoria: 12 });
  })
    .then(function (result) {
      showBox(
        "limpeza-message",
        "Limpeza concluída: " + result.estudos_apagados + " estudo(s), " + result.links_apagados +
          " link(s) e " + result.auditoria_apagada + " registro(s) de auditoria apagados.",
        "success"
      );
      renderLinksTable();
      renderAuditTable();
    })
    .catch(function (error) {
      showBox("limpeza-message", "Erro na limpeza: " + error.message, "error");
    });
}

function renderAuditTable() {
  sbRun(function () {
    return sb.from("auditoria").select("*").order("em", { ascending: false }).limit(100);
  })
    .then(function (rows) {
      var table = document.getElementById("audit-table");
      document.getElementById("audit-empty").hidden = rows.length > 0;
      if (rows.length === 0) {
        table.innerHTML = "";
        return;
      }
      table.innerHTML =
        "<thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Tabela</th><th>Detalhes</th></tr></thead><tbody>" +
        rows.map(function (row) {
          return (
            "<tr><td>" + new Date(row.em).toLocaleString("pt-BR") + "</td>" +
            "<td>" + escapeHtml(row.email || "sistema") + "</td>" +
            "<td>" + escapeHtml(row.acao) + "</td>" +
            "<td>" + escapeHtml(row.tabela) + "</td>" +
            "<td>" + escapeHtml(row.detalhes ? JSON.stringify(row.detalhes) : "—") + "</td></tr>"
          );
        }).join("") +
        "</tbody>";
    })
    .catch(function (error) {
      console.error("Error loading auditoria:", error);
    });
}

function downloadJson(data, fileName) {
  var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  var url = URL.createObjectURL(blob);
  var link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* ---------- Helpers ---------- */

function copyText(text, button) {
  var done = function () {
    var original = button.textContent;
    button.textContent = "Copiado!";
    window.setTimeout(function () {
      button.textContent = original;
    }, 1500);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () {
      window.prompt("Copie o texto abaixo:", text);
    });
  } else {
    window.prompt("Copie o texto abaixo:", text);
  }
}

function escapeHtml(value) {
  /* Escapa também aspas: o valor é usado dentro de atributos (value="...", title="..."). */
  var div = document.createElement("div");
  div.textContent = value === null || value === undefined ? "" : value;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/`/g, "&#96;");
}
