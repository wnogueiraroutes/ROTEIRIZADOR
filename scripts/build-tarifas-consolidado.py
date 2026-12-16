"""Regenerates js/tarifas-consolidado-data.js from Linhas_e_Tarifas_Consolidado.xlsx.

Run this whenever the spreadsheet itself is updated, so the Mobilidade
screen's fare fallback (see js/tarifas-consolidado.js) picks up the new
data. The spreadsheet is NOT parsed in the browser: pre-computing the two
lookup tables here and shipping them as a plain JS data file avoids
depending on fetch() of a local file, which browsers block under
file://.

Usage: python scripts/build-tarifas-consolidado.py
Requires: pip install openpyxl
"""

import json
import os
import unicodedata
from collections import Counter

import openpyxl

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
SRC = os.path.join(PROJECT_ROOT, "Linhas_e_Tarifas_Consolidado.xlsx")
OUT = os.path.join(PROJECT_ROOT, "js", "tarifas-consolidado-data.js")


def normalize_key(value):
    """Mirrors normalizeTarifaKey() in js/tarifas-consolidado.js: upper-case, trimmed, accent-stripped."""
    if value is None:
        return ""
    s = str(value).strip().upper()
    s = unicodedata.normalize("NFD", s)
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def main():
    wb = openpyxl.load_workbook(SRC, data_only=True, read_only=True)
    ws = wb["Consolidado"]

    by_line = {}
    city_values = {}
    idx = None

    for i, row in enumerate(ws.iter_rows(values_only=True)):
        if i == 0:
            idx = {h: j for j, h in enumerate(row)}
            continue

        uf = row[idx["UF"]]
        cidade = row[idx["Cidade"]]
        linha = row[idx["Linha"]]

        # Prefer "Tarifa unitária", fall back to "dinheiro" then "cartão
        # transporte" — same preference order as pickTarifaRowValue() in
        # js/tarifas-consolidado.js, kept here so the two never drift apart.
        tarifa = row[idx["Tarifa unitária (R$)"]]
        if tarifa is None:
            tarifa = row[idx["Tarifa dinheiro (R$)"]]
        if tarifa is None:
            tarifa = row[idx["Tarifa cartão transporte (R$)"]]
        if tarifa is None:
            continue
        try:
            tarifa = float(tarifa)
        except (TypeError, ValueError):
            continue

        city_key = normalize_key(uf) + "|" + normalize_key(cidade)
        city_values.setdefault(city_key, []).append(round(tarifa, 2))

        if linha is not None and str(linha).strip() != "":
            line_key = city_key + "|" + normalize_key(linha)
            # Several rows can share one (UF, Cidade, Linha) — the first
            # fare found wins rather than averaging duplicates, since a
            # line's own listed fare is meant to be one specific value.
            if line_key not in by_line:
                by_line[line_key] = round(tarifa, 2)

    # The MODE (most frequent fare value among a city's rows), not the
    # mean -- a handful of outlier lines (an express/intercity route
    # charging well above the norm) used to drag the average away from
    # what most riders actually pay. The value most lines agree on is a
    # more faithful stand-in for "the real fare" than an average that
    # can land on a number no single line actually charges. Ties (more
    # than one value sharing the top count) break toward whichever value
    # was seen FIRST in the spreadsheet, via Counter.most_common's own
    # stable order -- deterministic, even if not itself meaningful.
    #
    # A 0 fare is ambiguous on its own: it could be a genuinely free
    # line/city, or a blank cell the spreadsheet recorded as 0 instead of
    # leaving empty. Telling those apart city-by-city: if a city has ANY
    # non-zero fare on record, its zeros are treated as the latter (missing
    # data) and excluded from the mode entirely, so a handful of blank
    # rows can't make an otherwise-paid city look free. Only a city whose
    # EVERY recorded row is 0 is treated as genuinely fare-free end to
    # end, and flagged as such in city_free (rather than silently handed
    # out as an ordinary mode of 0.0) -- that's the one case no amount of
    # "ignore the zeros" logic can distinguish from the real thing, so it
    # is reported plainly instead of guessed away.
    city_mode = {}
    city_free = {}
    for k, values in city_values.items():
        nonzero_values = [v for v in values if v > 0]
        if nonzero_values:
            city_mode[k] = Counter(nonzero_values).most_common(1)[0][0]
        else:
            city_mode[k] = 0.0
            city_free[k] = True

    header_comment = (
        "/* =========================================================\n"
        "   EVER Routing System - Base de tarifas consolidada (dados)\n"
        "   TARIFAS_CONSOLIDADO_BY_LINE: tarifa de cada linha, por\n"
        "   cidade. TARIFAS_CONSOLIDADO_CITY_MODE: moda das tarifas de\n"
        "   cada cidade (zeros isolados sao tratados como dado ausente\n"
        "   e ignorados no calculo). TARIFAS_CONSOLIDADO_CITY_FREE:\n"
        "   cidades onde TODAS as linhas registradas sao 0 -- tarifa\n"
        "   genuinamente gratuita, nao dado faltante.\n"
        "   Gerado a partir de Linhas_e_Tarifas_Consolidado.xlsx (aba\n"
        '   "Consolidado"). Pre-computado em build time (nao parseado\n'
        "   no navegador a cada carregamento) para nao depender de\n"
        "   fetch() de um arquivo local, que falha sob file:// em\n"
        "   navegadores baseados em Chromium (CORS bloqueia fetch de\n"
        "   arquivo local a partir de uma pagina local). Chaves ja\n"
        "   normalizadas (ver normalizeTarifaKey em js/tarifas-\n"
        "   consolidado.js): UF/Cidade em maiusculas sem acento, no\n"
        '   formato "UF|CIDADE" ou "UF|CIDADE|LINHA".\n'
        "   Para regenerar após atualizar a planilha: python\n"
        "   scripts/build-tarifas-consolidado.py\n"
        "   ========================================================= */\n\n"
    )

    with open(OUT, "w", encoding="utf-8") as f:
        f.write(header_comment)
        f.write("var TARIFAS_CONSOLIDADO_BY_LINE = ")
        json.dump(by_line, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n\n")
        f.write("var TARIFAS_CONSOLIDADO_CITY_MODE = ")
        json.dump(city_mode, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n\n")
        f.write("var TARIFAS_CONSOLIDADO_CITY_FREE = ")
        json.dump(city_free, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print("by_line entries:", len(by_line))
    print("city_mode entries:", len(city_mode))
    print("city_free entries:", len(city_free), sorted(city_free.keys()))
    print("wrote", OUT)


if __name__ == "__main__":
    main()
