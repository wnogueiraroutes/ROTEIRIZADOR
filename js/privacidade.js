/* =========================================================
   EVER - Política de Privacidade (LGPD)

   1) PREENCHA os dados da empresa logo abaixo e peça revisão jurídica
      do texto de privacidade.html antes de usá-lo.
   2) Qualquer pessoa pode ler esta página. Quem está logado e ainda não
      tomou ciência da versão vigente (EVER_POLICY_VERSION, em js/auth.js)
      vê o botão "Continuar", que grava o aceite em aceites_privacidade.
   ========================================================= */

var EVER_LGPD = {
  controlador: "[RAZÃO SOCIAL DA EMPRESA]",
  cnpj: "[CNPJ]",
  encarregado: "[NOME DO ENCARREGADO (DPO)]",
  contato: "[E-MAIL DO ENCARREGADO]"
};

document.addEventListener("DOMContentLoaded", function () {
  document.getElementById("pol-versao").textContent = EVER_POLICY_VERSION;

  var pending = false;
  Object.keys(EVER_LGPD).forEach(function (key) {
    if (EVER_LGPD[key].charAt(0) === "[") {
      pending = true;
    }
    document.querySelectorAll('[data-pol="' + key + '"]').forEach(function (element) {
      element.textContent = EVER_LGPD[key];
    });
  });
  document.getElementById("pol-todo").hidden = !pending;

  if (!sb) {
    return;
  }

  sb.auth.getSession().then(function (result) {
    var session = result.data && result.data.session;
    if (!session) {
      return;
    }

    sb.from("aceites_privacidade")
      .select("id")
      .eq("user_id", session.user.id)
      .eq("versao", EVER_POLICY_VERSION)
      .maybeSingle()
      .then(function (res) {
        if (res.data) {
          return; // já tomou ciência desta versão
        }
        showAcceptBox(session.user.id);
      });
  });
});

function showAcceptBox(userId) {
  var box = document.getElementById("pol-aceite");
  var check = document.getElementById("pol-check");
  var button = document.getElementById("pol-btn");
  var message = document.getElementById("pol-msg");

  box.hidden = false;
  check.addEventListener("change", function () {
    button.disabled = !check.checked;
  });

  button.addEventListener("click", function () {
    button.disabled = true;
    sb.from("aceites_privacidade")
      .insert({ user_id: userId, versao: EVER_POLICY_VERSION })
      .then(function (res) {
        if (res.error && res.error.code !== "23505") {
          message.hidden = false;
          message.className = "alert alert-error";
          message.textContent = "Não foi possível registrar a ciência: " + res.error.message;
          button.disabled = false;
          return;
        }
        window.location.replace(safeReturnTarget());
      });
  });
}

/** Só volta para uma página do próprio sistema (nunca para endereço externo). */
function safeReturnTarget() {
  var target = new URLSearchParams(window.location.search).get("volta") || "";
  return /^[\w-]+\.html(\?[\w=&%.\-]*)?$/.test(target) ? target : "index.html";
}
