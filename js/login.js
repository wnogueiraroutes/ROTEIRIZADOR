/* =========================================================
   EVER - Tela de login
   Três modos:
   - entrar:    e-mail + senha;
   - cadastro:  "Primeiro acesso" - a pessoa define a senha. O banco só
                aceita e-mails que o Admin já cadastrou em Acessos
                (trigger bloquear_cadastro em supabase/schema.sql);
   - recuperar: define uma nova senha depois de clicar no e-mail.
   ========================================================= */

var loginMode = "entrar";

document.addEventListener("DOMContentLoaded", function () {
  if (!sb) {
    return; // auth.js já mostrou o aviso de configuração
  }

  document.getElementById("tab-entrar").addEventListener("click", function () { setMode("entrar"); });
  document.getElementById("tab-cadastro").addEventListener("click", function () { setMode("cadastro"); });
  document.getElementById("link-esqueci").addEventListener("click", sendResetEmail);
  document.getElementById("login-form").addEventListener("submit", onSubmit);

  var reason = new URLSearchParams(window.location.search).get("motivo");
  if (reason === "inatividade") {
    showMessage("Sua sessão foi encerrada por inatividade. Entre novamente.", "error");
  }
  if (reason === "sem-acesso") {
    var detail = "";
    try {
      detail = window.sessionStorage.getItem("ever-auth-error") || "";
      window.sessionStorage.removeItem("ever-auth-error");
    } catch (storageError) {}
    showMessage(
      detail || "Seu e-mail não tem acesso ativo ao sistema. Fale com o administrador.",
      "error"
    );
  }

  sb.auth.onAuthStateChange(function (event) {
    if (event === "PASSWORD_RECOVERY") {
      setMode("recuperar");
    }
  });

  sb.auth.getSession().then(function (result) {
    if (result.data.session && loginMode !== "recuperar" && !window.location.hash.includes("type=recovery")) {
      window.location.replace("index.html");
    }
  });
});

function setMode(mode) {
  loginMode = mode;
  var isCadastro = mode === "cadastro";
  var isRecuperar = mode === "recuperar";

  document.getElementById("tab-entrar").className = "btn btn-sm " + (mode === "entrar" ? "btn-primary" : "btn-secondary");
  document.getElementById("tab-cadastro").className = "btn btn-sm " + (isCadastro ? "btn-primary" : "btn-secondary");

  document.getElementById("login-title").textContent = isRecuperar ? "Nova senha" : isCadastro ? "Primeiro acesso" : "Entrar";
  document.getElementById("login-subtitle").textContent = isRecuperar
    ? "Escolha a nova senha da sua conta."
    : isCadastro
    ? "Use o e-mail que o administrador cadastrou e crie a sua senha."
    : "Use o e-mail cadastrado pelo administrador.";

  document.getElementById("login-email").closest(".form-field").hidden = isRecuperar;
  document.getElementById("login-email").required = !isRecuperar;
  document.getElementById("field-senha2").hidden = !(isCadastro || isRecuperar);
  document.getElementById("senha-hint").hidden = !(isCadastro || isRecuperar);
  document.getElementById("login-senha").autocomplete = mode === "entrar" ? "current-password" : "new-password";
  document.getElementById("login-submit").textContent = isRecuperar ? "Salvar nova senha" : isCadastro ? "Criar conta" : "Entrar";
  document.getElementById("link-esqueci").hidden = mode !== "entrar";
  showMessage("");
}

function showMessage(text, type) {
  var box = document.getElementById("login-message");
  if (!text) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = text;
  box.className = "alert " + (type === "error" ? "alert-error" : "alert-success");
}

function loginPageUrl() {
  return new URL("login.html", window.location.href).href;
}

function onSubmit(event) {
  event.preventDefault();
  var email = document.getElementById("login-email").value.trim();
  var senha = document.getElementById("login-senha").value;
  var senha2 = document.getElementById("login-senha2").value;
  var button = document.getElementById("login-submit");

  if (loginMode !== "entrar" && senha.length < 8) {
    showMessage("A senha precisa ter pelo menos 8 caracteres.", "error");
    return;
  }
  if (loginMode !== "entrar" && senha !== senha2) {
    showMessage("As senhas não coincidem.", "error");
    return;
  }

  button.disabled = true;
  showMessage("");

  var action;
  if (loginMode === "entrar") {
    action = sb.auth.signInWithPassword({ email: email, password: senha }).then(function (res) {
      if (res.error) {
        throw new Error("E-mail ou senha incorretos.");
      }
      window.location.replace("index.html");
    });
  } else if (loginMode === "cadastro") {
    action = sb.auth
      .signUp({ email: email, password: senha, options: { emailRedirectTo: loginPageUrl() } })
      .then(function (res) {
        if (res.error) {
          throw new Error(
            "Não foi possível criar a conta. Confirme com o administrador se o seu e-mail foi cadastrado " +
              "(ou, se você já criou a conta, use a aba Entrar)."
          );
        }
        if (res.data.session) {
          window.location.replace("index.html");
          return;
        }
        showMessage("Conta criada. Confirme o e-mail pelo link que enviamos e depois entre.", "success");
        setMode("entrar");
      });
  } else {
    action = sb.auth.updateUser({ password: senha }).then(function (res) {
      if (res.error) {
        throw new Error("Não foi possível salvar a nova senha: " + res.error.message);
      }
      window.location.replace("index.html");
    });
  }

  action
    .catch(function (error) {
      showMessage(error.message, "error");
    })
    .then(function () {
      button.disabled = false;
    });
}

function sendResetEmail() {
  var email = document.getElementById("login-email").value.trim();
  if (!email) {
    showMessage("Digite o seu e-mail acima para receber o link de redefinição.", "error");
    return;
  }
  sb.auth.resetPasswordForEmail(email, { redirectTo: loginPageUrl() }).then(function (res) {
    if (res.error) {
      showMessage("Não foi possível enviar o e-mail agora. Tente novamente em instantes.", "error");
      return;
    }
    showMessage("Se o e-mail estiver cadastrado, você receberá o link para redefinir a senha.", "success");
  });
}
