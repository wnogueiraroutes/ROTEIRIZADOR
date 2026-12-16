/* =========================================================
   EVER Routing System - Servidor de links externos
   Primeira (e unica) peca de backend deste projeto. O app em
   si continua 100% client-side (IndexedDB) para quem edita;
   este servidor so entra em cena para o botao "Gerar link
   externo" do mapa: guarda um SNAPSHOT somente-leitura do
   estudo e devolve esse snapshot para quem tiver um token
   valido e nao expirado.

   A seguranca real nao vem de esconder botoes no front-end
   (isso e so UX) -- vem do fato de nao existir, em lugar
   nenhum deste servidor, uma rota que aceite escrever ou
   alterar um link. So existe criar (POST) e ler (GET).

   Limitacoes conhecidas, aceitas por ora:
   - POST /api/share-links nao tem autenticacao propria (mesmo
     nivel de abertura que o app inteiro ja tem hoje).
   - Arquivos de link expirado nao sao limpos automaticamente
     do disco; expiram so na validacao do token.
   ========================================================= */

require("dotenv").config();

var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var express = require("express");
var jwt = require("jsonwebtoken");

var JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("JWT_SECRET nao definido. Copie server/.env.example para server/.env e preencha antes de iniciar.");
  process.exit(1);
}

var PORT = process.env.PORT || 3000;
var DATA_DIR = path.join(__dirname, "data", "links");
fs.mkdirSync(DATA_DIR, { recursive: true });

var LINK_ID_PATTERN = /^[a-f0-9]{32}$/;
var DEFAULT_EXPIRES_IN_DAYS = 7;
var MAX_EXPIRES_IN_DAYS = 90;

/** Caminho do arquivo de um link, validando o formato ANTES de tocar no disco. */
function linkFilePath(linkId) {
  if (!LINK_ID_PATTERN.test(linkId)) {
    return null;
  }
  return path.join(DATA_DIR, linkId + ".json");
}

var app = express();
app.use(express.json({ limit: "25mb" }));

app.post("/api/share-links", function (req, res) {
  var snapshot = req.body && req.body.snapshot;
  if (!snapshot || typeof snapshot !== "object") {
    return res.status(400).json({ erro: "Campo 'snapshot' ausente ou invalido." });
  }

  var requestedDays = Number(req.body.expiresInDays);
  var expiresInDays = requestedDays > 0 && requestedDays <= MAX_EXPIRES_IN_DAYS ? requestedDays : DEFAULT_EXPIRES_IN_DAYS;

  var linkId = crypto.randomBytes(16).toString("hex");

  try {
    /* Re-create on every write, not just at startup -- if data/links/
       ever goes missing while the process keeps running (manual
       cleanup, antivirus, whatever), the next link silently failed to
       save until the server was restarted. This is idempotent and
       cheap, so it just self-heals instead. */
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(linkFilePath(linkId), JSON.stringify(snapshot));
  } catch (error) {
    console.error("Erro ao salvar snapshot do link:", error);
    return res.status(500).json({ erro: "Nao foi possivel salvar o link." });
  }

  var token = jwt.sign({ linkId: linkId, role: "EXTERNO" }, JWT_SECRET, { expiresIn: expiresInDays + "d" });
  var decoded = jwt.decode(token);
  var expiresAt = new Date(decoded.exp * 1000).toISOString();

  res.json({ linkId: linkId, token: token, expiresAt: expiresAt });
});

app.get("/api/share-links/:linkId", function (req, res) {
  var filePath = linkFilePath(req.params.linkId);
  if (!filePath) {
    return res.status(400).json({ erro: "Link invalido." });
  }

  var token = req.query.token;
  if (!token) {
    return res.status(401).json({ erro: "Link invalido: token ausente." });
  }

  var decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (error) {
    if (error.name === "TokenExpiredError") {
      return res.status(410).json({ erro: "Este link expirou." });
    }
    return res.status(403).json({ erro: "Este link e invalido." });
  }

  if (decoded.role !== "EXTERNO" || decoded.linkId !== req.params.linkId) {
    return res.status(403).json({ erro: "Este token nao corresponde a este link." });
  }

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ erro: "Link nao encontrado (pode ter sido revogado)." });
  }

  var snapshot;
  try {
    snapshot = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    console.error("Erro ao ler snapshot do link:", error);
    return res.status(500).json({ erro: "Nao foi possivel ler o link." });
  }

  res.json({ snapshot: snapshot });
});

/* Serve o site estatico na mesma origem da API acima, sem precisar de CORS.
   Fica DEPOIS das rotas da API de propósito, para uma rota nunca ser
   mascarada por um arquivo estatico de mesmo nome.

   So o que o site usa e publicado (paginas .html da raiz, css/ e js/).
   Publicar a raiz inteira expunha data/links/, permitindo baixar um
   snapshot sem token e depois de expirado. */
var SITE_ROOT = path.join(__dirname, "..");

app.use("/css", express.static(path.join(SITE_ROOT, "css")));
app.use("/js", express.static(path.join(SITE_ROOT, "js")));

app.get(/^\/([\w-]+\.html)?$/, function (req, res, next) {
  var page = req.params[0] || "index.html";
  res.sendFile(page, { root: SITE_ROOT }, function (error) {
    if (error) {
      next(error.status === 404 ? undefined : error);
    }
  });
});

app.listen(PORT, function () {
  console.log("Servidor de links externos rodando em http://localhost:" + PORT);
});
