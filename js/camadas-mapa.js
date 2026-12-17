/* =========================================================
   EVER Routing System - Camadas de mapa-base

   Positron (claro, padrão) e Voyager (vias principais em destaque), do
   mesmo provedor (CARTO). A escolha fica salva neste navegador.
   ========================================================= */

var MAPA_BASE_CHAVE = "ever-mapa-base";

function adicionarCamadasBase(mapa) {
  var opcoes = {
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
    maxZoom: 19
  };
  var sufixo = "{z}/{x}/{y}{r}.png?key=cb1_440o_1_ea8bb55dea996152fbf70e89";

  var camadas = {
    "Positron (claro)": L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/" + sufixo, opcoes),
    "Voyager (vias em destaque)": L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/" + sufixo, opcoes)
  };

  var escolhida = "";
  try {
    escolhida = window.localStorage.getItem(MAPA_BASE_CHAVE) || "";
  } catch (erro) {}
  if (!camadas[escolhida]) {
    escolhida = "Positron (claro)";
  }

  camadas[escolhida].addTo(mapa);
  L.control.layers(camadas, null, { position: "topright", collapsed: true }).addTo(mapa);

  mapa.on("baselayerchange", function (evento) {
    try {
      window.localStorage.setItem(MAPA_BASE_CHAVE, evento.name);
    } catch (erro) {}
  });
}
