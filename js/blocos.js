/* =========================================================
   EVER Routing System - Formação de setores em blocos

   Regras usadas pela divisão e pela setorização:
     1. raio máximo é limite rígido (distância do centro do setor);
     2. um setor não mistura mesorregiões (só a atribuição manual pode);
     3. cada setor é um bloco: nada de loja solta no meio de outro;
     4. o equilíbrio é feito passando a loja da borda para o setor vizinho,
        em cadeia (A -> B -> C);
     5. os setores nascem todos juntos, então não existe um setor final com
        "o que sobrou".

   Como funciona: separa por mesorregião e por ilhas (lojas a mais de um
   raio de qualquer outra não podem estar juntas), espalha os centros e
   divide o território em células (diagrama de potência: células convexas,
   sem sobreposição), ajustando o tamanho de cada célula até equilibrar.
   ========================================================= */

var BLOCOS_ITERACOES = 80;
var BLOCOS_VIZINHOS = 6;
/* Áreas com mais setores que isto são cortadas em partes menores antes (mais rápido e mais compacto). */
var BLOCOS_MAX_DIRETO = 8;
var BLOCOS_AREA_GRANDE = 600;
/* Variação aceita em torno da carga-alvo antes de mexer em mais lojas. */
var BLOCOS_FOLGA = 0.05;
/* Peso de separar lojas vizinhas, comparado ao desequilíbrio de carga. */
var BLOCOS_PESO_VIZINHA = 0.8;

function blocosDist2(a, b) {
  var dx = a.x - b.x;
  var dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function blocosCentro(pontos) {
  var x = 0;
  var y = 0;
  pontos.forEach(function (p) { x += p.x; y += p.y; });
  return { x: x / pontos.length, y: y / pontos.length };
}

function blocosRaio(pontos) {
  if (pontos.length === 0) {
    return 0;
  }
  var centro = blocosCentro(pontos);
  return Math.sqrt(Math.max.apply(null, pontos.map(function (p) { return blocosDist2(p, centro); })));
}

function blocosPeso(pontos) {
  return pontos.reduce(function (soma, p) { return soma + p.w; }, 0);
}

/* Converte para um plano em km; preciso o bastante para distâncias dentro de uma mesorregião. */
function blocosPreparar(items, opcoes) {
  var posicoes = items.map(opcoes.posicao);
  var latMedia = posicoes.reduce(function (s, p) { return s + p.lat; }, 0) / (items.length || 1);
  var kmLon = 111.32 * Math.cos((latMedia * Math.PI) / 180);
  return items.map(function (item, i) {
    return {
      id: i,
      item: item,
      x: posicoes[i].lon * kmLon,
      y: posicoes[i].lat * 111.32,
      w: Math.max(opcoes.peso(item) || 0, 0.0001),
      regiao: opcoes.regiao ? opcoes.regiao(item) : ""
    };
  });
}

/* Ilhas: mesma mesorregião e ligadas entre si por passos de no máximo um raio. */
function blocosIlhas(pontos, raio) {
  var porRegiao = {};
  pontos.forEach(function (p) {
    (porRegiao[p.regiao] = porRegiao[p.regiao] || []).push(p);
  });

  var ilhas = [];
  Object.keys(porRegiao).sort().forEach(function (regiao) {
    var soltos = porRegiao[regiao].slice();
    if (!isFinite(raio)) {
      ilhas.push(soltos);
      return;
    }
    while (soltos.length) {
      var ilha = [soltos.pop()];
      for (var i = 0; i < ilha.length; i++) {
        for (var j = soltos.length - 1; j >= 0; j--) {
          if (blocosDist2(ilha[i], soltos[j]) <= raio * raio) {
            ilha.push(soltos.splice(j, 1)[0]);
          }
        }
      }
      ilhas.push(ilha);
    }
  });
  return ilhas;
}

function blocosVizinhos(pontos) {
  var vizinhos = {};
  pontos.forEach(function (p) {
    var perto = [];
    for (var i = 0; i < pontos.length; i++) {
      var q = pontos[i];
      if (q === p) {
        continue;
      }
      var d = blocosDist2(p, q);
      if (perto.length === BLOCOS_VIZINHOS && d >= perto[BLOCOS_VIZINHOS - 1].d) {
        continue;
      }
      var posicao = perto.length;
      while (posicao > 0 && perto[posicao - 1].d > d) {
        posicao--;
      }
      perto.splice(posicao, 0, { q: q, d: d });
      if (perto.length > BLOCOS_VIZINHOS) {
        perto.pop();
      }
    }
    vizinhos[p.id] = perto.map(function (v) { return v.q; });
  });
  return vizinhos;
}

/* Centros iniciais bem espalhados (sempre o ponto mais distante dos já escolhidos). */
function blocosSementes(pontos, k) {
  var meio = blocosCentro(pontos);
  var primeiro = pontos.reduce(function (a, b) { return blocosDist2(b, meio) > blocosDist2(a, meio) ? b : a; });
  var sementes = [{ x: primeiro.x, y: primeiro.y }];
  var menor = pontos.map(function (p) { return blocosDist2(p, primeiro); });
  while (sementes.length < k) {
    var escolhido = 0;
    for (var i = 1; i < pontos.length; i++) {
      if (menor[i] > menor[escolhido]) {
        escolhido = i;
      }
    }
    var novo = pontos[escolhido];
    sementes.push({ x: novo.x, y: novo.y });
    for (var j = 0; j < pontos.length; j++) {
      menor[j] = Math.min(menor[j], blocosDist2(pontos[j], novo));
    }
  }
  return sementes;
}

/* Células equilibradas: cada célula cheia "encolhe", cada célula vazia "cresce". */
function blocosCelulas(pontos, k, proporcoes) {
  var centros = blocosSementes(pontos, k);
  var vies = centros.map(function () { return 0; });
  var total = blocosPeso(pontos);
  var somaPartes = proporcoes ? proporcoes.reduce(function (a, b) { return a + b; }, 0) : k;
  var alvos = centros.map(function (_, i) { return (total * (proporcoes ? proporcoes[i] : 1)) / somaPartes; });
  var raioTotal = blocosRaio(pontos) || 1;
  var escala = (raioTotal * raioTotal) / k;
  var melhor = null;

  for (var it = 0; it < BLOCOS_ITERACOES; it++) {
    var grupos = centros.map(function () { return []; });
    pontos.forEach(function (p) {
      var destino = 0;
      var custo = Infinity;
      for (var c = 0; c < k; c++) {
        var atual = blocosDist2(p, centros[c]) + vies[c];
        if (atual < custo) {
          custo = atual;
          destino = c;
        }
      }
      grupos[destino].push(p);
    });

    var vazios = 0;
    var desvio = 0;
    grupos.forEach(function (g, i) {
      if (!g.length) {
        vazios++;
      }
      desvio = Math.max(desvio, Math.abs(blocosPeso(g) - alvos[i]) / alvos[i]);
    });
    var nota = vazios * 1e12 + desvio;
    if (!melhor || nota < melhor.nota) {
      melhor = { nota: nota, grupos: grupos };
    }

    var passo = 0.6 * (1 - it / (BLOCOS_ITERACOES + 10));
    for (var g = 0; g < k; g++) {
      if (grupos[g].length) {
        centros[g] = blocosCentro(grupos[g]);
      }
      vies[g] += passo * escala * ((blocosPeso(grupos[g]) - alvos[g]) / alvos[g]);
    }
  }

  return melhor.grupos.filter(function (g) { return g.length > 0; });
}

function blocosCabe(grupo, ponto, raio) {
  return !isFinite(raio) || blocosRaio(grupo.concat([ponto])) <= raio;
}

/* Trocas em cascata na borda: a loja passa para o setor vizinho quando isso aproxima os dois do equilíbrio. */
function blocosEquilibrar(grupos, vizinhos, raio, pesoMax) {
  var dono = {};
  grupos.forEach(function (g, i) { g.forEach(function (p) { dono[p.id] = i; }); });
  var pesos = grupos.map(blocosPeso);

  function mover(p, de, para) {
    grupos[de].splice(grupos[de].indexOf(p), 1);
    grupos[para].push(p);
    pesos[de] -= p.w;
    pesos[para] += p.w;
    dono[p.id] = para;
  }

  var pontos = [];
  grupos.forEach(function (g) { pontos = pontos.concat(g); });

  /* Setor muito pequeno (um bolsão afastado) cresce puxando as lojas mais próximas dele. */
  var media = blocosPeso(pontos) / (grupos.length || 1);
  grupos.forEach(function (g, leve) {
    while (g.length && pesos[leve] < media * 0.7) {
      var centro = blocosCentro(g);
      var escolhida = null;
      var menor = Infinity;
      pontos.forEach(function (p) {
        var de = dono[p.id];
        if (de === leve || pesos[de] - p.w < media * 0.9 || (pesoMax && pesos[leve] + p.w > pesoMax + 0.05)) {
          return;
        }
        var d = blocosDist2(p, centro);
        if (d < menor && blocosCabe(g, p, raio)) {
          menor = d;
          escolhida = p;
        }
      });
      if (!escolhida) {
        break;
      }
      mover(escolhida, dono[escolhida.id], leve);
    }
  });

  for (var passada = 0; passada < 40; passada++) {
    var mudou = false;
    pontos.forEach(function (p) {
      var de = dono[p.id];
      if (grupos[de].length <= 1) {
        return;
      }
      var centroDe = blocosCentro(grupos[de]);
      (vizinhos[p.id] || []).some(function (v) {
        var para = dono[v.id];
        if (para === undefined || para === de || pesos[de] - pesos[para] <= p.w * 1.0001) {
          return false;
        }
        var centroPara = blocosCentro(grupos[para]);
        if (Math.sqrt(blocosDist2(p, centroPara)) > Math.sqrt(blocosDist2(p, centroDe)) * 1.35 + 0.3) {
          return false;
        }
        if ((pesoMax && pesos[para] + p.w > pesoMax + 0.05) || !blocosCabe(grupos[para], p, raio)) {
          return false;
        }
        mover(p, de, para);
        mudou = true;
        return true;
      });
    });
    if (!mudou) {
      break;
    }
  }

  /* Loja cercada só por lojas de outro setor vai para ele: nada de ponto solto. */
  for (var volta = 0; volta < 5; volta++) {
    var ajustou = false;
    pontos.forEach(function (p) {
      var de = dono[p.id];
      var perto = (vizinhos[p.id] || []).slice(0, 4);
      if (grupos[de].length <= 1 || !perto.length || perto.some(function (v) { return dono[v.id] === de; })) {
        return;
      }
      perto.some(function (v) {
        var para = dono[v.id];
        if (para === undefined || (pesoMax && pesos[para] + p.w > pesoMax + 0.05) || !blocosCabe(grupos[para], p, raio)) {
          return false;
        }
        mover(p, de, para);
        ajustou = true;
        return true;
      });
    });
    if (!ajustou) {
      break;
    }
  }

  return grupos.filter(function (g) { return g.length > 0; });
}

/**
 * Ajuste fino: passa lojas entre vizinhos (ou troca uma por outra) enquanto
 * isso melhorar a nota do conjunto, que soma três coisas: carga longe de
 * total ÷ quantidade (o teto pesa muito mais), lojas vizinhas separadas em
 * setores diferentes e lojas longe do centro do setor. Devolve os grupos e a
 * nota (menor é melhor).
 */
function blocosAjustar(grupos, vizinhos, raio, teto) {
  var dono = {};
  var pesos = [];
  var soma = [];
  var pontos = [];
  grupos.forEach(function (g, i) {
    soma[i] = { x: 0, y: 0 };
    pesos[i] = 0;
    g.forEach(function (p) {
      dono[p.id] = i;
      pesos[i] += p.w;
      soma[i].x += p.x;
      soma[i].y += p.y;
      pontos.push(p);
    });
  });

  var alvo = blocosPeso(pontos) / (grupos.length || 1);
  var unidade = alvo * BLOCOS_FOLGA || 1;
  var area = grupos.reduce(function (s, g) { return s + blocosDispersao(g); }, 0) / (pontos.length || 1) || 1;

  /* Vizinhança nos dois sentidos, para a nota de "vizinhas separadas". */
  var ligados = {};
  pontos.forEach(function (p) { ligados[p.id] = []; });
  pontos.forEach(function (p) {
    (vizinhos[p.id] || []).forEach(function (q, ordem) {
      if (ligados[q.id]) {
        var forca = ordem < 4 ? 1 : 0.5;
        ligados[p.id].push({ q: q, f: forca });
        ligados[q.id].push({ q: p, f: forca });
      }
    });
  });

  function penalidade(peso) {
    var fora = Math.max(0, Math.abs(peso - alvo) - unidade) / unidade;
    var acima = teto ? Math.max(0, peso - teto) / unidade : 0;
    var desvio = (peso - alvo) / unidade;
    return 4 * fora * fora + 200 * acima * acima + 0.2 * desvio * desvio;
  }

  function separadas(p, setor, ignorar) {
    var n = 0;
    ligados[p.id].forEach(function (l) {
      if (l.q !== ignorar && dono[l.q.id] !== setor) {
        n += l.f;
      }
    });
    return n;
  }

  function longe(p, i) {
    var n = grupos[i].length;
    return blocosDist2(p, { x: soma[i].x / n, y: soma[i].y / n }) / area;
  }

  function mover(p, de, para) {
    grupos[de].splice(grupos[de].indexOf(p), 1);
    grupos[para].push(p);
    pesos[de] -= p.w;
    pesos[para] += p.w;
    soma[de].x -= p.x;
    soma[de].y -= p.y;
    soma[para].x += p.x;
    soma[para].y += p.y;
    dono[p.id] = para;
  }

  function passarLojas() {
    var mudou = false;
    pontos.forEach(function (p) {
      var de = dono[p.id];
      if (grupos[de].length <= 1) {
        return;
      }
      var melhor = -1;
      var ganho = 1e-6;
      var vistos = {};
      ligados[p.id].forEach(function (l) {
        var para = dono[l.q.id];
        if (para === de || vistos[para]) {
          return;
        }
        vistos[para] = true;
        var atual = penalidade(pesos[de]) + penalidade(pesos[para]) - penalidade(pesos[de] - p.w) - penalidade(pesos[para] + p.w) +
          BLOCOS_PESO_VIZINHA * (separadas(p, de) - separadas(p, para)) + longe(p, de) - longe(p, para);
        if (atual > ganho && blocosCabe(grupos[para], p, raio)) {
          ganho = atual;
          melhor = para;
        }
      });
      if (melhor !== -1) {
        mover(p, de, melhor);
        mudou = true;
      }
    });
    return mudou;
  }

  /* Quando nenhuma loja sozinha resolve, troca uma maior por uma menor. */
  function trocarLojas() {
    var mudou = false;
    pontos.forEach(function (p) {
      ligados[p.id].some(function (l) {
        var q = l.q;
        var a = dono[p.id];
        var b = dono[q.id];
        if (a === b) {
          return false;
        }
        var dif = p.w - q.w;
        var ganho = penalidade(pesos[a]) + penalidade(pesos[b]) - penalidade(pesos[a] - dif) - penalidade(pesos[b] + dif) +
          BLOCOS_PESO_VIZINHA * (separadas(p, a, q) + separadas(q, b, p) - separadas(p, b, q) - separadas(q, a, p)) +
          longe(p, a) + longe(q, b) - longe(p, b) - longe(q, a);
        if (ganho <= 1e-6) {
          return false;
        }
        var restoA = grupos[a].filter(function (x) { return x !== p; });
        var restoB = grupos[b].filter(function (x) { return x !== q; });
        if (!blocosCabe(restoA, q, raio) || !blocosCabe(restoB, p, raio)) {
          return false;
        }
        mover(p, a, b);
        mover(q, b, a);
        mudou = true;
        return true;
      });
    });
    return mudou;
  }

  for (var passada = 0; passada < 40 && grupos.length > 1; passada++) {
    var moveu = passarLojas();
    if (!moveu && !trocarLojas()) {
      break;
    }
  }

  var nota = 0;
  grupos.forEach(function (g, i) {
    if (g.length) {
      nota += penalidade(pesos[i]);
    }
  });
  pontos.forEach(function (p) {
    nota += BLOCOS_PESO_VIZINHA * separadas(p, dono[p.id]) / 2 + longe(p, dono[p.id]);
  });
  return { grupos: grupos.filter(function (g) { return g.length > 0; }), nota: nota };
}

/* Quanto as lojas de um grupo estão espalhadas em torno do centro dele. */
function blocosDispersao(pontos) {
  var centro = blocosCentro(pontos);
  return pontos.reduce(function (soma, p) { return soma + blocosDist2(p, centro); }, 0);
}

/**
 * Fatia a área em k partes de mesma carga com cortes retos (sempre a direção
 * que deixa os dois lados mais compactos). Cada parte sai em bloco, sem lojas
 * intercaladas.
 */
function blocosCortar(area, k) {
  if (k <= 1) {
    return [area];
  }
  var total = blocosPeso(area);
  var melhor = null;

  [Math.floor(k / 2), Math.ceil(k / 2)].forEach(function (k1, vez, metades) {
    if (vez === 1 && k1 === metades[0]) {
      return;
    }
    var alvo = (total * k1) / k;
    for (var grau = 0; grau < 180; grau += 15) {
      var cos = Math.cos((grau * Math.PI) / 180);
      var sen = Math.sin((grau * Math.PI) / 180);
      var fila = area.slice().sort(function (a, b) { return a.x * cos + a.y * sen - (b.x * cos + b.y * sen); });

      var acumulado = 0;
      var corte = 0;
      while (corte < fila.length && acumulado + fila[corte].w / 2 < alvo) {
        acumulado += fila[corte].w;
        corte++;
      }
      corte = Math.max(k1, Math.min(corte, fila.length - (k - k1)));
      var lado1 = fila.slice(0, corte);
      var lado2 = fila.slice(corte);
      var erro = Math.abs(blocosPeso(lado1) - alvo) / (total / k);
      var nota = (blocosDispersao(lado1) + blocosDispersao(lado2) + 1e-9) * (1 + 4 * erro);
      if (!melhor || nota < melhor.nota) {
        melhor = { nota: nota, lado1: lado1, lado2: lado2, k1: k1 };
      }
    }
  });

  return blocosCortar(melhor.lado1, melhor.k1).concat(blocosCortar(melhor.lado2, k - melhor.k1));
}

/* Divide uma ilha em k setores já ajustados; abre mais um só se não couber no teto. */
function blocosDividirIlha(ilha, k, raio, teto) {
  var vizinhos = blocosVizinhos(ilha);
  k = Math.max(1, Math.min(Math.max(k, blocosMinimo(ilha, teto)), ilha.length));
  function cabe(grupos) {
    return grupos.every(function (g) {
      return (!teto || g.length === 1 || blocosPeso(g) <= teto + 0.05) && (!isFinite(raio) || blocosRaio(g) <= raio + 1e-6);
    });
  }

  for (;;) {
    /* Dois pontos de partida (cortes por carga e células arredondadas); fica o de melhor nota. */
    var opcoes = [blocosAjustar(blocosCortar(ilha, k), vizinhos, raio, teto)];
    /* Em áreas muito grandes as células só entram se os cortes não couberem (são mais lentas). */
    var precisa = ilha.length <= BLOCOS_AREA_GRANDE || !cabe(opcoes[0].grupos);
    var celulas = precisa ? blocosDividirArea(ilha, k, raio) : [];
    if (celulas.length === k) {
      opcoes.push(blocosAjustar(celulas, vizinhos, raio, teto));
    }
    var validas = opcoes.filter(function (o) { return cabe(o.grupos); }).sort(function (x, y) { return x.nota - y.nota; });
    if (validas.length) {
      return validas[0].grupos;
    }
    if (k >= ilha.length) {
      return celulas.length ? celulas : opcoes[0].grupos;
    }
    k = Math.min(ilha.length, k + Math.max(1, Math.round(k * 0.02)));
  }
}

/* Quantos blocos uma área precisa, no mínimo, para respeitar o teto de carga. */
function blocosMinimo(pontos, pesoMax) {
  return pesoMax ? Math.ceil(blocosPeso(pontos) / pesoMax - 1e-9) || 1 : 1;
}

/* Divide uma área em k blocos, abrindo mais um enquanto o raio não couber. */
function blocosDividirArea(area, k, raio) {
  var n = area.length;
  k = Math.max(1, Math.min(k, n));

  if (k > BLOCOS_MAX_DIRETO) {
    var metade = Math.floor(k / 2);
    var lados = blocosCelulas(area, 2, [metade, k - metade]);
    if (lados.length === 2) {
      /* o maior lado (em carga) fica com a maior quantidade */
      lados.sort(function (a, b) { return blocosPeso(a) - blocosPeso(b); });
      return blocosDividirArea(lados[0], metade, raio).concat(blocosDividirArea(lados[1], k - metade, raio));
    }
  }

  var vizinhos = blocosVizinhos(area);
  for (;;) {
    var grupos = k === 1 ? [area.slice()]
      : k === n ? area.map(function (p) { return [p]; })
      : blocosEquilibrar(blocosCelulas(area, k), vizinhos, raio);
    var valido = grupos.every(function (g) {
      return !isFinite(raio) || blocosRaio(g) <= raio + 1e-6;
    });
    if (valido || k >= n) {
      return grupos;
    }
    k += 1;
  }
}

/* Reparte a quantidade pedida entre as ilhas (mínimo de 1): o próximo setor vai
   sempre para a ilha com a maior carga por setor, o que iguala os tamanhos. */
function blocosRepartir(ilhas, quantidade) {
  var partes = ilhas.map(function () { return 1; });
  var cargas = ilhas.map(blocosPeso);
  for (var sobra = quantidade - ilhas.length; sobra > 0; sobra--) {
    var escolhida = -1;
    for (var i = 0; i < ilhas.length; i++) {
      if (partes[i] < ilhas[i].length && (escolhida === -1 || cargas[i] / partes[i] > cargas[escolhida] / partes[escolhida])) {
        escolhida = i;
      }
    }
    if (escolhida === -1) {
      break;
    }
    partes[escolhida]++;
  }
  return partes;
}

/**
 * opcoes: { quantidade | pesoMax, peso(item), posicao(item): {lat, lon},
 *           regiao(item): texto, raioKm, pesoMinimo }
 * `pesoMax` é o teto de carga; com `quantidade`, só abre setor a mais se não couber.
 * Devolve a lista de grupos (listas de itens). Pode devolver MAIS grupos que
 * `quantidade` quando o raio ou a mesorregião não permitem menos.
 */
function formarBlocos(items, opcoes) {
  if (!items.length) {
    return [];
  }
  var raio = opcoes.raioKm > 0 ? opcoes.raioKm : Infinity;
  var ilhas = blocosIlhas(blocosPreparar(items, opcoes), raio);
  var partes = ilhas.map(function () { return 1; });
  if (opcoes.quantidade) {
    /* Grupo afastado que não atinge a carga mínima não consome um dos setores pedidos. */
    var cheias = [];
    ilhas.forEach(function (ilha, i) {
      if (blocosPeso(ilha) >= (opcoes.pesoMinimo || 0)) {
        cheias.push(i);
      }
    });
    if (cheias.length) {
      blocosRepartir(cheias.map(function (i) { return ilhas[i]; }), opcoes.quantidade).forEach(function (parte, j) {
        partes[cheias[j]] = parte;
      });
    }
  } else {
    partes = ilhas.map(function (ilha) { return blocosMinimo(ilha, opcoes.pesoMax); });
  }

  var grupos = [];
  ilhas.forEach(function (ilha, i) {
    grupos = grupos.concat(blocosDividirIlha(ilha, partes[i], raio, opcoes.pesoMax));
  });

  return grupos.map(function (g) {
    return g.map(function (p) { return p.item; });
  });
}

/**
 * Encaixa lojas que ficaram fora nos blocos já formados, a mais próxima
 * primeiro. Se o bloco vizinho está cheio, ele cede uma loja da borda para o
 * vizinho dele (cascata) e recebe a nova. Altera `blocos`; devolve as que não couberam.
 */
function absorverSobras(blocos, sobras, opcoes) {
  var todos = [];
  blocos.forEach(function (b) { todos = todos.concat(b); });
  todos = todos.concat(sobras);

  var pontos = blocosPreparar(todos, opcoes);
  var porItem = new Map();
  pontos.forEach(function (p) { porItem.set(p.item, p); });

  var grupos = blocos.map(function (b) { return b.map(function (item) { return porItem.get(item); }); });
  var fora = sobras.map(function (item) { return porItem.get(item); });
  var raio = opcoes.raioKm > 0 ? opcoes.raioKm : Infinity;
  var pesoMax = opcoes.pesoMax || Infinity;

  function proximidade(ponto, grupo) {
    return Math.min.apply(null, grupo.map(function (q) { return blocosDist2(ponto, q); }));
  }

  function recebe(grupo, ponto) {
    return grupo[0].regiao === ponto.regiao && blocosCabe(grupo, ponto, raio) && blocosPeso(grupo) + ponto.w <= pesoMax + 0.05;
  }

  /* Bloco cheio cede a loja mais perto de um vizinho com folga e fica com a nova. */
  function trocaEmCascata(grupo, ponto) {
    if (grupo[0].regiao !== ponto.regiao) {
      return false;
    }
    return grupo.slice().sort(function (a, b) { return blocosDist2(b, ponto) - blocosDist2(a, ponto); }).some(function (cedida) {
      var resto = grupo.filter(function (q) { return q !== cedida; });
      if (!resto.length || !recebe(resto, ponto)) {
        return false;
      }
      return grupos.some(function (outro) {
        if (outro === grupo || !recebe(outro, cedida) || proximidade(cedida, outro) > proximidade(cedida, resto) * 2.25) {
          return false;
        }
        outro.push(cedida);
        grupo.splice(grupo.indexOf(cedida), 1);
        grupo.push(ponto);
        return true;
      });
    });
  }

  var mudou = true;
  while (mudou && fora.length) {
    mudou = false;
    var fila = fora
      .map(function (p) {
        return { p: p, d: Math.min.apply(null, grupos.map(function (g) { return proximidade(p, g); }).concat([Infinity])) };
      })
      .sort(function (a, b) { return a.d - b.d; });

    for (var i = 0; i < fila.length; i++) {
      var ponto = fila[i].p;
      var encaixou = false;
      var candidatos = grupos
        .filter(function (g) { return proximidade(ponto, g) <= raio * raio; })
        .sort(function (a, b) { return proximidade(ponto, a) - proximidade(ponto, b); });

      for (var c = 0; c < candidatos.length && !encaixou; c++) {
        if (recebe(candidatos[c], ponto)) {
          candidatos[c].push(ponto);
          encaixou = true;
        } else if (c < 4) {
          encaixou = trocaEmCascata(candidatos[c], ponto);
        }
      }
      if (encaixou) {
        fora.splice(fora.indexOf(ponto), 1);
        mudou = true;
      }
    }
  }

  grupos.forEach(function (g, i) {
    blocos[i] = g.map(function (p) { return p.item; });
  });
  return fora.map(function (p) { return p.item; });
}
