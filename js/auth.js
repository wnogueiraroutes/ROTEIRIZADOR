/* =========================================================
   EVER - Cliente Supabase + controle de acesso

   Carregado em TODAS as telas (depois do supabase-js e de
   supabase-config.js, antes de db.js). Responsabilidades:
   - cria o cliente `sb`;
   - exige login: sem sessão válida E sem um acesso ativo cadastrado
     em `acessos`, redireciona para login.html;
   - expõe `sbReady` (Promise): resolve com o registro de acesso do
     usuário logado. As funções de js/db.js esperam por ela;
   - desenha "nome · Sair" na barra do topo e esconde "Acessos" de
     quem não é Admin.

   Telas públicas (sem login): login.html e o mapa aberto por link
   externo (mapa.html?linkId=...; quem abre digita o código de acesso), que só lê via a RPC
   obter_link_externo.
   ========================================================= */

var EVER_CONFIGURED =
  window.EVER_SUPABASE &&
  window.EVER_SUPABASE.url &&
  window.EVER_SUPABASE.url.indexOf("SEU-PROJETO") === -1 &&
  window.EVER_SUPABASE.anonKey &&
  window.EVER_SUPABASE.anonKey.indexOf("SUA_CHAVE") === -1;

var sb = EVER_CONFIGURED
  ? window.supabase.createClient(window.EVER_SUPABASE.url, window.EVER_SUPABASE.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    })
  : null;

var currentAccess = null;

/* Versão da Política de Privacidade (privacidade.html). Ao publicar um texto novo,
   mude este valor: todos precisarão tomar ciência de novo no próximo acesso. */
var EVER_POLICY_VERSION = "2026-12";

/* Minutos sem interação até a sessão ser encerrada automaticamente. */
var EVER_IDLE_MINUTES = 30;

function everPageName() {
  var parts = window.location.pathname.split("/");
  return parts[parts.length - 1] || "index.html";
}

function everIsPublicPage() {
  var page = everPageName();
  if (page === "login.html" || page === "privacidade.html") {
    return true;
  }
  var params = new URLSearchParams(window.location.search);
  return page === "mapa.html" && Boolean(params.get("linkId"));
}

function everGoToLogin(reason) {
  var target = "login.html" + (reason ? "?motivo=" + encodeURIComponent(reason) : "");
  window.location.replace(target);
}

/** Promise que nunca resolve: usada quando a página está sendo redirecionada. */
function everNever() {
  return new Promise(function () {});
}

function everShowConfigError() {
  document.documentElement.style.visibility = "visible";
  var box = document.createElement("div");
  box.style.cssText =
    "max-width:640px;margin:60px auto;padding:20px;border:1px solid #b3261e;border-radius:8px;" +
    "font-family:Arial,sans-serif;color:#1b1b1f;background:#fff4f2;";
  box.innerHTML =
    "<strong>Supabase não configurado.</strong><p>Abra <code>js/supabase-config.js</code> e preencha a " +
    "<em>Project URL</em> e a chave <em>anon public</em> do seu projeto (Project Settings &gt; API).</p>";
  document.body.innerHTML = "";
  document.body.appendChild(box);
}

var sbReady;

if (!EVER_CONFIGURED) {
  document.addEventListener("DOMContentLoaded", everShowConfigError);
  sbReady = everNever();
} else if (everIsPublicPage()) {
  sbReady = Promise.resolve(null);
} else {
  document.documentElement.style.visibility = "hidden";

  sbReady = sb.auth.getSession().then(function (result) {
    var session = result.data && result.data.session;
    if (!session) {
      everGoToLogin();
      return everNever();
    }

    return sb
      .from("acessos")
      .select("*")
      .eq("user_id", session.user.id)
      .maybeSingle()
      .then(function (res) {
        var access = res.data;
        if (res.error || !access || !access.ativo) {
          /* Guarda o motivo real para a tela de login mostrar (erro de permissão x sem acesso). */
          try {
            window.sessionStorage.setItem(
              "ever-auth-error",
              res.error ? "Erro ao ler o seu acesso: " + res.error.message : ""
            );
          } catch (storageError) {}
          console.error("Acesso negado:", res.error || access);
          return sb.auth.signOut().then(function () {
            everGoToLogin("sem-acesso");
            return everNever();
          });
        }

        if (everPageName() === "usuarios.html" && access.perfil !== "Admin") {
          window.location.replace("index.html");
          return everNever();
        }

        /* LGPD: exige a ciência da política vigente antes de usar o sistema. */
        return sb
          .from("aceites_privacidade")
          .select("id")
          .eq("user_id", session.user.id)
          .eq("versao", EVER_POLICY_VERSION)
          .maybeSingle()
          .then(function (accepted) {
            if (!accepted.error && !accepted.data) {
              var back = everPageName() + window.location.search;
              window.location.replace("privacidade.html?aceite=1&volta=" + encodeURIComponent(back));
              return everNever();
            }
            if (accepted.error) {
              console.error("Não foi possível verificar o aceite da política:", accepted.error.message);
            }

            currentAccess = access;
            document.documentElement.style.visibility = "visible";
            everWhenDomReady(everDecorateTopbar);
            everStartIdleTimer();
            return access;
          });
      });
  });
}

/** Encerra a sessão depois de EVER_IDLE_MINUTES sem nenhuma interação (teclado, mouse, toque). */
function everStartIdleTimer() {
  var timer = null;
  var lastReset = 0;

  function expire() {
    sb.auth.signOut().then(function () {
      everGoToLogin("inatividade");
    });
  }

  function reset() {
    var now = Date.now();
    if (now - lastReset < 5000) {
      return; // evita reagendar a cada movimento do mouse
    }
    lastReset = now;
    window.clearTimeout(timer);
    timer = window.setTimeout(expire, EVER_IDLE_MINUTES * 60 * 1000);
  }

  ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "click"].forEach(function (name) {
    window.addEventListener(name, reset, { passive: true });
  });
  lastReset = 0;
  reset();
}

function everWhenDomReady(callback) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", callback);
  } else {
    callback();
  }
}

function everDecorateTopbar() {
  var isAdmin = currentAccess && currentAccess.perfil === "Admin";

  document.querySelectorAll('a[href="usuarios.html"]').forEach(function (link) {
    if (!isAdmin) {
      var item = link.closest("li") || link;
      item.hidden = true;
      return;
    }
    if (link.classList.contains("nav-link")) {
      link.textContent = "Acessos";
    }
  });

  var topbar = document.querySelector(".topbar");
  if (!topbar || document.getElementById("ever-user-box")) {
    return;
  }

  var box = document.createElement("div");
  box.id = "ever-user-box";
  box.style.cssText = "margin-left:auto;display:flex;align-items:center;gap:10px;font-size:13px;";

  var label = document.createElement("span");
  label.textContent = currentAccess.nome + " · " + currentAccess.perfil;

  var button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-secondary btn-sm";
  button.textContent = "Sair";
  button.addEventListener("click", function () {
    sb.auth.signOut().then(function () {
      everGoToLogin();
    });
  });

  var privacy = document.createElement("a");
  privacy.href = "privacidade.html";
  privacy.textContent = "Privacidade";

  box.appendChild(label);
  box.appendChild(privacy);
  box.appendChild(button);
  topbar.appendChild(box);
}
