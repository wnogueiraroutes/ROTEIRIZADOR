/* =========================================================
   EVER Routing System - Migração para o Supabase
   Lê o IndexedDB antigo deste endereço (js/legacy-idb.js) e grava no
   Supabase com as mesmas funções que o app usa (js/db.js). Também
   exporta/importa um backup .json.

   Estudos já migrados são reconhecidos por tipo + cliente + nome +
   data de criação e pulados, então rodar de novo não duplica.
   ========================================================= */

document.addEventListener("DOMContentLoaded", function () {
  document.getElementById("current-origin-label").textContent = window.location.origin + window.location.pathname;

  document.getElementById("btn-enviar").addEventListener("click", function () {
    readLegacyAll().then(sendDump).catch(showError("send-message"));
  });
  document.getElementById("btn-exportar-tudo").addEventListener("click", runExportarTudoClick);
  document.getElementById("btn-importar-tudo").addEventListener("click", runImportarArquivoClick);

  readLegacyAll()
    .then(function (dump) {
      document.getElementById("legacy-summary").textContent =
        "Encontrado neste endereço: " + dump.studies.length + " estudo(s) Operacional/Comercial/Downtrade, " +
        dump.vendas.length + " estudo(s) de Vendas, " + dump.clients.length + " cliente(s), " +
        dump.users.length + " usuário(s).";
    })
    .catch(function () {
      document.getElementById("legacy-summary").textContent = "Não foi possível ler o banco antigo deste endereço.";
    });
});

function showMigrationMessage(elementId, type, text) {
  var box = document.getElementById(elementId);
  box.hidden = false;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
  box.textContent = text;
}

function showError(elementId) {
  return function (error) {
    console.error("Migration error:", error);
    showMigrationMessage(elementId, "error", "Erro: " + error.message);
  };
}

function studyKey(tipo, cliente, nome, criadoEm) {
  var time = criadoEm ? new Date(criadoEm).getTime() : "";
  return [tipo, cliente || "", nome || "", time].join("|");
}

/** Envia o conteúdo lido (do IndexedDB ou de um .json) ao Supabase. Devolve contagens. */
function sendDump(dump, messageId) {
  messageId = typeof messageId === "string" ? messageId : "send-message";
  var withUsers = document.getElementById("chk-usuarios").checked;
  var counts = { novos: 0, pulados: 0, falhas: [], clientes: 0, acessos: 0 };

  showMigrationMessage(messageId, "success", "Enviando… não feche esta aba.");

  return sbRun(function () {
    return sb.from("estudos").select("tipo,cliente,nome,criado_em");
  })
    .then(function (existing) {
      var known = {};
      existing.forEach(function (row) {
        known[studyKey(row.tipo, row.cliente, row.nome, row.criado_em)] = true;
      });

      var jobs = [];
      (dump.studies || []).forEach(function (study) {
        jobs.push({ study: study, forced: undefined, name: study.studyName });
      });
      (dump.vendas || []).forEach(function (study) {
        jobs.push({ study: study, forced: "Vendas", name: study.nome });
      });

      return jobs.reduce(function (chain, job) {
        return chain.then(function () {
          var tipo = job.forced || job.study.type;
          if (known[studyKey(tipo, job.forced ? null : job.study.client, job.name, job.study.createdAt)]) {
            counts.pulados += 1;
            return;
          }
          var copy = Object.assign({}, job.study);
          delete copy.id;
          showMigrationMessage(messageId, "success", "Enviando “" + job.name + "”… (" + counts.novos + " já enviados)");
          return sbInsertStudy(copy, job.forced).then(
            function () { counts.novos += 1; },
            function (error) { counts.falhas.push(job.name + ": " + error.message); }
          );
        });
      }, Promise.resolve());
    })
    .then(function () {
      var names = (dump.clients || []).map(function (client) { return { nome: client.name }; });
      if (names.length === 0) {
        return;
      }
      return sbRun(function () {
        return sb.from("clientes").upsert(names, { onConflict: "nome" });
      }).then(function () { counts.clientes = names.length; });
    })
    .then(function () {
      if (!withUsers || !(dump.users || []).length) {
        return;
      }
      var perfis = ["Admin", "Analistas / BKO", "Coordenadores", "BI", "Comercial", "Testes"];
      var rows = dump.users
        .filter(function (user) { return user.email && user.nome; })
        .map(function (user) {
          return {
            email: String(user.email).trim().toLowerCase(),
            nome: user.nome,
            perfil: perfis.indexOf(user.perfil) !== -1 ? user.perfil : "Analistas / BKO",
            grupo: user.grupo || null,
            cliente_restricao: user.clienteRestricao || null,
            limite_semanal: user.limite === null || user.limite === undefined ? null : user.limite
          };
        });
      return sbRun(function () {
        return sb.from("acessos").upsert(rows, { onConflict: "email", ignoreDuplicates: true });
      }).then(function () { counts.acessos = rows.length; }, function (error) {
        counts.falhas.push("Acessos (só Admin pode cadastrar): " + error.message);
      });
    })
    .then(function () {
      var text =
        "Concluído: " + counts.novos + " estudo(s) enviado(s), " + counts.pulados + " já existiam, " +
        counts.clientes + " cliente(s)" + (withUsers ? ", " + counts.acessos + " acesso(s)" : "") + ".";
      if (counts.falhas.length) {
        text += " FALHAS: " + counts.falhas.join(" | ");
      }
      showMigrationMessage(messageId, counts.falhas.length ? "error" : "success", text);
      return counts;
    });
}

function runExportarTudoClick() {
  readLegacyAll()
    .then(function (dump) {
      dump.exportedFrom = window.location.origin;
      dump.exportedAt = new Date().toISOString();

      var blob = new Blob([JSON.stringify(dump)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = "ever-dados-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showMigrationMessage(
        "export-message",
        "success",
        "Exportado: " + dump.studies.length + " estudo(s), " + dump.vendas.length + " de Vendas, " +
          dump.clients.length + " cliente(s), " + dump.users.length + " usuário(s)."
      );
    })
    .catch(showError("export-message"));
}

function runImportarArquivoClick() {
  var file = document.getElementById("input-importar-arquivo").files[0];
  if (!file) {
    showMigrationMessage("import-message", "error", "Escolha o arquivo .json antes de importar.");
    return;
  }

  var reader = new FileReader();
  reader.onload = function () {
    var dump;
    try {
      dump = JSON.parse(reader.result);
    } catch (error) {
      showMigrationMessage("import-message", "error", "Arquivo inválido: não é um JSON reconhecível.");
      return;
    }
    sendDump(dump, "import-message").catch(showError("import-message"));
  };
  reader.onerror = function () {
    showMigrationMessage("import-message", "error", "Não foi possível ler o arquivo.");
  };
  reader.readAsText(file);
}
