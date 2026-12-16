/* =========================================================
   EVER Routing System - Cores dos setores

   Paleta de cores bem diferentes entre si, escolha automática que
   evita cores parecidas em setores vizinhos e menu para troca pontual.
   O cinza de "Sem Setor" (UNASSIGNED_PIN_COLOR) não entra na paleta.
   ========================================================= */

var CORES_SETOR = [
  { cor: "#E6194B", nome: "Vermelho" },
  { cor: "#1F4FD8", nome: "Azul" },
  { cor: "#F58231", nome: "Laranja" },
  { cor: "#2E9E3F", nome: "Verde" },
  { cor: "#911EB4", nome: "Roxo" },
  { cor: "#00A6C8", nome: "Ciano" },
  { cor: "#F032E6", nome: "Magenta" },
  { cor: "#D9A400", nome: "Dourado" },
  { cor: "#7A3E0E", nome: "Marrom" },
  { cor: "#000075", nome: "Marinho" },
  { cor: "#6EA800", nome: "Verde-limão" },
  { cor: "#FF6F91", nome: "Rosa" },
  { cor: "#00806A", nome: "Verde-petróleo" },
  { cor: "#800000", nome: "Vinho" },
  { cor: "#6A5ACD", nome: "Lilás" },
  { cor: "#808000", nome: "Oliva" }
];

/* Abaixo disto duas cores se confundem no mapa. */
var CORES_DISTANCIA_PARECIDA = 130;
var CORES_VIZINHOS = 6;

/** Diferença percebida entre duas cores "#RRGGBB" (aproximação "redmean"). */
function distanciaCor(a, b) {
  function rgb(c) {
    var n = parseInt(String(c).slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  var x = rgb(a);
  var y = rgb(b);
  var vermelho = (x[0] + y[0]) / 2;
  var dr = x[0] - y[0];
  var dg = x[1] - y[1];
  var db = x[2] - y[2];
  return Math.sqrt((2 + vermelho / 256) * dr * dr + 4 * dg * dg + (2 + (255 - vermelho) / 256) * db * db);
}

/** Centro (lat/lon) de cada setor, a partir das lojas que têm coordenadas. */
function centrosDosSetores(rows) {
  var soma = {};
  rows.forEach(function (row) {
    var numero = row["SETOR SISTEMA"];
    if (!isFilled(numero) || !isFilled(row.LATITUDE) || !isFilled(row.LONGITUDE)) {
      return;
    }
    var s = soma[numero] || (soma[numero] = { lat: 0, lon: 0, n: 0 });
    s.lat += Number(row.LATITUDE);
    s.lon += Number(row.LONGITUDE);
    s.n++;
  });
  Object.keys(soma).forEach(function (numero) {
    soma[numero].lat /= soma[numero].n;
    soma[numero].lon /= soma[numero].n;
  });
  return soma;
}

/** Os setores atendidos mais próximos deste (os que aparecem "lado a lado"). */
function vizinhosDoSetor(study, setor, centros) {
  var meu = centros[setor.number];
  if (!meu) {
    return [];
  }
  var escalaLon = Math.cos((meu.lat * Math.PI) / 180);
  return study.sectors
    .filter(function (s) { return s !== setor && s.attended && centros[s.number]; })
    .map(function (s) {
      var dLat = centros[s.number].lat - meu.lat;
      var dLon = (centros[s.number].lon - meu.lon) * escalaLon;
      return { setor: s, d: dLat * dLat + dLon * dLon };
    })
    .sort(function (a, b) { return a.d - b.d; })
    .slice(0, CORES_VIZINHOS)
    .map(function (v) { return v.setor; });
}

/**
 * Pinta `setores` evitando cores parecidas com as dos vizinhos. Os demais
 * setores atendidos do estudo mantêm a cor que já têm.
 */
function colorirSetores(study, setores) {
  var centros = centrosDosSetores(study.rows);
  var pendentes = setores.filter(function (s) { return s.attended; });
  var uso = {};
  study.sectors.forEach(function (s) {
    if (s.attended && pendentes.indexOf(s) === -1) {
      uso[s.color] = (uso[s.color] || 0) + 1;
    }
  });

  /* Vizinhança nos dois sentidos: quem está perto de mim e quem me tem por perto. */
  var listas = new Map();
  study.sectors.forEach(function (s) {
    if (s.attended) {
      listas.set(s, vizinhosDoSetor(study, s, centros));
    }
  });

  var faltam = pendentes.slice();
  pendentes.forEach(function (setor) {
    var ocupadas = [];
    listas.forEach(function (lista, outro) {
      var perto = outro !== setor && (lista.indexOf(setor) !== -1 || (listas.get(setor) || []).indexOf(outro) !== -1);
      if (perto && faltam.indexOf(outro) === -1) {
        ocupadas.push(outro.color);
      }
    });

    var melhor = null;
    var melhorNota = -Infinity;
    CORES_SETOR.forEach(function (opcao) {
      var folga = ocupadas.length
        ? Math.min.apply(null, ocupadas.map(function (cor) { return distanciaCor(opcao.cor, cor); }))
        : Infinity;
      /* Primeiro garante contraste com os vizinhos; depois usa a cor menos repetida. */
      var nota = Math.min(folga, CORES_DISTANCIA_PARECIDA * 1.5) * 1000 - (uso[opcao.cor] || 0);
      if (nota > melhorNota) {
        melhorNota = nota;
        melhor = opcao.cor;
      }
    });

    setor.color = melhor;
    uso[melhor] = (uso[melhor] || 0) + 1;
    faltam.splice(faltam.indexOf(setor), 1);
  });
}

/** HTML do menu de cores de um setor. Cores usadas por vizinhos aparecem marcadas. */
function montarMenuCores(study, setor) {
  if (!setor.attended) {
    return "";
  }
  var vizinhos = vizinhosDoSetor(study, setor, centrosDosSetores(study.rows));
  var parecidos = vizinhos.filter(function (v) {
    return distanciaCor(v.color, setor.color) < CORES_DISTANCIA_PARECIDA;
  });

  var botoes = CORES_SETOR.map(function (opcao) {
    var emUso = vizinhos.filter(function (v) { return distanciaCor(v.color, opcao.cor) < CORES_DISTANCIA_PARECIDA; });
    var titulo = opcao.nome + (emUso.length
      ? " (parecida com o setor " + emUso.map(function (v) { return v.label; }).join(", ") + ")"
      : " (livre entre os vizinhos)");
    return '<button type="button" class="cor-opcao' + (emUso.length ? " is-vizinha" : "") +
      (opcao.cor === setor.color ? " is-atual" : "") + '" data-cor="' + opcao.cor + '" style="background-color:' +
      opcao.cor + ';" title="' + escapeHtml(titulo) + '" aria-label="' + escapeHtml(titulo) + '"></button>';
  }).join("");

  return '<div class="cor-menu" data-setor="' + setor.number + '">' +
    '<div class="store-popup-section-title">Cor do setor ' + escapeHtml(String(setor.label)) + "</div>" +
    (parecidos.length
      ? '<div class="cor-aviso">Parecida com o setor ' + escapeHtml(parecidos.map(function (v) { return v.label; }).join(", ")) + "</div>"
      : "") +
    '<div class="cor-grade">' + botoes + "</div></div>";
}
