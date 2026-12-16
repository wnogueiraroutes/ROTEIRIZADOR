/* Gera js/regioes-data.js a partir da planilha "CIDADES E REGIOES BR.xlsx"
   (aba "BASE REGIOES BRASIL": UF, Município, Município sem acento, Mesorregião, Microrregião).

   Uso: node scripts/gerar-regioes.js <caminho da planilha> <caminho do xlsx.full.min.js ou "xlsx">  */
const fs = require("fs");
const path = require("path");
const XLSX = require(process.argv[3] || "xlsx");

const book = XLSX.read(fs.readFileSync(process.argv[2]), { type: "buffer" });
const rows = XLSX.utils.sheet_to_json(book.Sheets["BASE REGIOES BRASIL"], { header: 1, defval: "" }).slice(1);

/* Mesma normalização de regiaoNormalizar() em js/regioes.js. */
const chave = (t) => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

const mesos = [];
const micros = [];
const indice = (lista, valor) => (lista.indexOf(valor) === -1 ? lista.push(valor) - 1 : lista.indexOf(valor));
const municipios = {};

for (const [uf, municipio, , meso, micro] of rows) {
  if (!uf || !municipio || !meso || !micro) continue;
  const nomeMeso = String(meso).trim().replace(/^Mesorregião (do |da |de |dos |das )?/i, "");
  municipios[uf + "|" + chave(municipio)] = [indice(mesos, nomeMeso), indice(micros, String(micro).trim())];
}

fs.writeFileSync(
  path.join(__dirname, "..", "js", "regioes-data.js"),
  "/* Gerado por scripts/gerar-regioes.js (mesorregiões e microrregiões do IBGE). Não editar à mão. */\n" +
    "var REGIOES_MESO = " + JSON.stringify(mesos) + ";\n" +
    "var REGIOES_MICRO = " + JSON.stringify(micros) + ";\n" +
    "var REGIOES_MUNICIPIOS = " + JSON.stringify(municipios) + ";\n"
);
console.log(Object.keys(municipios).length + " municípios, " + mesos.length + " mesorregiões, " + micros.length + " microrregiões");
