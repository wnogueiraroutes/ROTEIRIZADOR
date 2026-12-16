/* =========================================================
   EVER Routing System - Filtro por região
   UF > Mesorregião > Microrregião > Cidade, usado nos mapas e na tabela
   do estudo. Cidade e UF são comparadas sem acento, hífen, apóstrofo,
   espaço ou diferença de maiúsculas, tanto na planilha importada quanto
   na base de regiões (js/regioes-data.js).
   ========================================================= */

var REGIAO_SEM_CADASTRO = "Sem região cadastrada";

var REGIOES_ESTADOS = {
  ACRE: "AC", ALAGOAS: "AL", AMAPA: "AP", AMAZONAS: "AM", BAHIA: "BA", CEARA: "CE",
  DISTRITOFEDERAL: "DF", ESPIRITOSANTO: "ES", GOIAS: "GO", MARANHAO: "MA", MATOGROSSO: "MT",
  MATOGROSSODOSUL: "MS", MINASGERAIS: "MG", PARA: "PA", PARAIBA: "PB", PARANA: "PR",
  PERNAMBUCO: "PE", PIAUI: "PI", RIODEJANEIRO: "RJ", RIOGRANDEDONORTE: "RN",
  RIOGRANDEDOSUL: "RS", RONDONIA: "RO", RORAIMA: "RR", SANTACATARINA: "SC",
  SAOPAULO: "SP", SERGIPE: "SE", TOCANTINS: "TO"
};

function regiaoNormalizar(texto) {
  return String(texto === null || texto === undefined ? "" : texto)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** Aceita a sigla ou o nome do estado. */
function regiaoUf(texto) {
  var normalizado = regiaoNormalizar(texto);
  return REGIOES_ESTADOS[normalizado] || normalizado;
}

/** { uf, cidade (chave), nomeCidade, meso, micro } de um par UF/cidade como veio na planilha. */
function regiaoDe(uf, cidade) {
  var sigla = regiaoUf(uf);
  var chave = regiaoNormalizar(cidade);
  var achado = REGIOES_MUNICIPIOS[sigla + "|" + chave];
  return {
    uf: sigla,
    cidade: chave,
    nomeCidade: String(cidade || "").trim().toUpperCase(),
    meso: achado ? REGIOES_MESO[achado[0]] : chave ? REGIAO_SEM_CADASTRO : "",
    micro: achado ? REGIOES_MICRO[achado[1]] : chave ? REGIAO_SEM_CADASTRO : ""
  };
}

/** Chave que a divisão usa para não misturar mesorregiões. */
function chaveMesorregiao(uf, cidade) {
  var info = regiaoDe(uf, cidade);
  return info.uf + "|" + info.meso;
}

function mensagemSetoresExtras(pedidos, criados, raioKm) {
  return "Foram pedidos " + pedidos + " setor(es) e criados " + criados + ": não é possível menos sem " +
    "passar do limite de carga" +
    (raioKm > 0 ? ", do raio máximo de " + raioKm + " km" : "") + " ou misturar mesorregiões.";
}

var REGIAO_CAMPOS = [
  { campo: "uf", rotulo: "UF" },
  { campo: "meso", rotulo: "Mesorregião" },
  { campo: "micro", rotulo: "Microrregião" },
  { campo: "cidade", rotulo: "Cidade" }
];

/**
 * opcoes: { container, campos (padrão: os 4), itens(): [{ uf, cidade }], aoMudar() }
 * As listas só mostram o que existe no estudo e se estreitam em cascata.
 * Devolve { visivel(uf, cidade), ativo(), atualizar(), limpar() }.
 */
function criarFiltroRegiao(opcoes) {
  var campos = REGIAO_CAMPOS.filter(function (c) {
    return !opcoes.campos || opcoes.campos.indexOf(c.campo) !== -1;
  });
  var escolha = {};
  var selects = {};

  opcoes.container.innerHTML = "";

  campos.forEach(function (c) {
    var bloco = document.createElement("div");
    bloco.className = "form-field";
    var rotulo = document.createElement("label");
    rotulo.textContent = c.rotulo;
    var select = document.createElement("select");
    select.className = "text-input";
    select.setAttribute("aria-label", c.rotulo);
    select.addEventListener("change", function () {
      escolha[c.campo] = select.value;
      atualizar();
      opcoes.aoMudar();
    });
    bloco.appendChild(rotulo);
    bloco.appendChild(select);
    opcoes.container.appendChild(bloco);
    selects[c.campo] = select;
  });

  if (opcoes.botaoLimpar !== false) {
    var botao = document.createElement("button");
    botao.type = "button";
    botao.className = "btn btn-secondary";
    botao.textContent = "Limpar";
    botao.addEventListener("click", function () {
      limpar();
      opcoes.aoMudar();
    });
    opcoes.container.appendChild(botao);
  }

  /* Refaz cada lista considerando as escolhas dos campos anteriores. */
  function atualizar() {
    var restantes = opcoes.itens().map(function (item) {
      return regiaoDe(item.uf, item.cidade);
    });

    campos.forEach(function (c) {
      var valores = {};
      restantes.forEach(function (info) {
        if (info[c.campo]) {
          valores[info[c.campo]] = c.campo === "cidade" ? info.nomeCidade : info[c.campo];
        }
      });

      var chaves = Object.keys(valores).sort(function (a, b) {
        return valores[a].localeCompare(valores[b], "pt-BR");
      });

      if (escolha[c.campo] && chaves.indexOf(escolha[c.campo]) === -1) {
        escolha[c.campo] = "";
      }

      var select = selects[c.campo];
      select.innerHTML = "";
      select.appendChild(new Option("Todas", ""));
      chaves.forEach(function (chave) {
        select.appendChild(new Option(valores[chave], chave));
      });
      select.value = escolha[c.campo] || "";

      if (escolha[c.campo]) {
        restantes = restantes.filter(function (info) {
          return info[c.campo] === escolha[c.campo];
        });
      }
    });
  }

  function ativo() {
    return campos.some(function (c) {
      return Boolean(escolha[c.campo]);
    });
  }

  function visivel(uf, cidade) {
    if (!ativo()) {
      return true;
    }
    var info = regiaoDe(uf, cidade);
    return campos.every(function (c) {
      return !escolha[c.campo] || info[c.campo] === escolha[c.campo];
    });
  }

  function limpar() {
    escolha = {};
    atualizar();
  }

  atualizar();
  return { visivel: visivel, ativo: ativo, atualizar: atualizar, limpar: limpar };
}
