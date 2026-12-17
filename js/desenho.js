/* =========================================================
   EVER Routing System - Desenho à mão livre (mouse, toque e caneta)

   Os mapas usam "pointer events" em vez de mousedown/mousemove: no celular
   e no tablet o dedo não gera eventos de mouse durante o arraste, então o
   laço nunca começava. Aqui o traço segue o dedo; o mapa só não anda
   enquanto o modo Desenhar está ligado.

   ligarDesenho(mapa, { ativo(), iniciar(latlng), mover(latlng), terminar() })
   devolve { modo(ligado) }: chame sempre que o modo Desenhar mudar.
   ========================================================= */

function ligarDesenho(mapa, acoes) {
  var container = mapa.getContainer();
  var ponteiro = null;

  function ponto(evento) {
    return mapa.containerPointToLatLng(mapa.mouseEventToContainerPoint(evento));
  }

  function aoPressionar(evento) {
    if (!acoes.ativo() || ponteiro !== null || !evento.isPrimary || (evento.pointerType === "mouse" && evento.button !== 0)) {
      return;
    }
    if (evento.target.closest && evento.target.closest(".leaflet-control, .leaflet-popup")) {
      return;
    }
    evento.preventDefault();
    evento.stopPropagation();
    ponteiro = evento.pointerId;
    try {
      container.setPointerCapture(evento.pointerId);
    } catch (erro) {
      /* captura é só um reforço */
    }
    acoes.iniciar(ponto(evento));
  }

  function aoMover(evento) {
    if (!acoes.ativo() || evento.pointerId !== ponteiro) {
      return;
    }
    evento.preventDefault();
    evento.stopPropagation();
    /* Um dedo rápido gera vários pontos por quadro; usa todos para o traço não ficar anguloso. */
    var amostras = evento.getCoalescedEvents ? evento.getCoalescedEvents() : [];
    (amostras.length ? amostras : [evento]).forEach(function (amostra) {
      acoes.mover(ponto(amostra));
    });
  }

  function aoSoltar(evento) {
    if (evento.pointerId !== ponteiro) {
      return;
    }
    evento.preventDefault();
    evento.stopPropagation();
    ponteiro = null;
    if (acoes.ativo()) {
      acoes.terminar();
    }
  }

  container.addEventListener("pointerdown", aoPressionar, true);
  container.addEventListener("pointermove", aoMover, true);
  container.addEventListener("pointerup", aoSoltar, true);
  container.addEventListener("pointercancel", aoSoltar, true);

  return {
    modo: function (ligado) {
      ponteiro = null;
      ["dragging", "touchZoom", "doubleClickZoom", "boxZoom"].forEach(function (nome) {
        if (mapa[nome]) {
          mapa[nome][ligado ? "disable" : "enable"]();
        }
      });
      container.style.cursor = ligado ? "crosshair" : "";
      /* Sem isso o navegador do celular rola a página em vez de entregar o toque. */
      container.style.touchAction = ligado ? "none" : "";
    }
  };
}
