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

  if (action === "excluir") {
    if (window.confirm("Excluir o acesso de " + item.email + "? A pessoa perde o acesso imediatamente.")) {
      sbRun(function () {
        return sb.from("acessos").delete().eq("id", item.id);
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
  var div = document.createElement("div");
  div.textContent = value === null || value === undefined ? "" : value;
  return div.innerHTML;
}
