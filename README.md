# EVER | Sistema de Roteirização

Aplicação web para setorizar pontos de venda (PDVs), montar roteiros de visita e alocar a equipe de campo a partir de planilhas. Status: MVP em desenvolvimento.

O sistema é HTML, CSS e JavaScript puro, sem etapa de build. Os dados ficam no **Supabase** (Postgres), o login é do **Supabase Auth** e o site é publicado no **GitHub Pages**.

## Funcionalidades

| Tela | Arquivo | O que faz |
|---|---|---|
| Login | `login.html` | Entrar, primeiro acesso e recuperar senha |
| Início | `index.html` | Página inicial com atalhos |
| Menu Clientes | `clientes.html` | Importa estudos (Operacional, Comercial, Downtrade), mostra o histórico e a lixeira |
| Estudo | `estudo.html` | Edita a base de lojas e geocodifica endereços |
| Colaboradores | `colaboradores.html` | Importa e edita a equipe de um estudo |
| Mapa | `mapa.html` | Setorização, roteirização, alocação de equipe, ajustes manuais, exportação e link externo |
| Downtrade | `mapa-downtrade.html` | Motor próprio de setorização e roteirização para coleta de pedidos |
| Roteirização Vendas | `roteirizacao-vendas.html` | Fluxo independente, com importação, mapa e relatórios próprios |
| Mobilidade | `mobilidade.html` | Trajetos, linhas, tarifas e tempo de deslocamento por setor |
| Relatórios | `relatorios.html` | Indicadores por estudo e consolidado por UF |
| Acessos (só Admin) | `usuarios.html` | Cadastra quem pode entrar, perfil, restrição de cliente, limite semanal, convites e links externos |
| Migrar dados | `migrar-dados.html` | Envia os estudos do IndexedDB antigo do navegador para o Supabase |

## Colocando no ar (uma vez só)

### 1. Banco de dados (Supabase)

1. No painel do projeto, abra **SQL Editor > New query**, cole o conteúdo de `supabase/schema.sql` e clique em **Run**. Cria as tabelas, as regras de segurança (RLS) e as funções.
2. Ainda no SQL Editor, cadastre o **primeiro administrador** (e-mail em minúsculas):

   ```sql
   insert into public.acessos (email, nome, perfil)
   values ('seu.email@exemplo.com', 'Seu Nome', 'Admin');
   ```
3. Em **Project Settings > API**, copie a **Project URL** e a chave **anon / publishable** e cole em `js/supabase-config.js`. Essa chave é pública por desenho; quem protege os dados é o RLS. Nunca coloque a `service_role` nem a senha do banco no código.
4. Em **Authentication > URL Configuration**, defina o **Site URL** como o endereço do GitHub Pages (passo 2) e adicione-o em **Redirect URLs**. É para onde vão os links dos e-mails de confirmação e de redefinição de senha.

### 2. Site (GitHub Pages)

1. Crie o repositório no GitHub e envie esta pasta (branch `main`).
2. Em **Settings > Pages > Build and deployment**, escolha **Source: GitHub Actions**. O workflow `.github/workflows/pages.yml` publica o site a cada push.
3. O endereço fica `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`. Esse é o link que você compartilha.

### 3. Trazer os dados que já existem

Abra `migrar-dados.html` **pelo mesmo endereço que você usava antes** (o arquivo direto, `file://`, ou `http://localhost:3000`), entre com a sua conta e clique em **Enviar para o Supabase**. Rodar de novo não duplica estudos. Se os dados estiverem em outro endereço, use o backup `.json` da mesma tela.

## Segurança e LGPD

Depois do `schema.sql`, rode também `supabase/lgpd.sql` (SQL Editor). Ele cria a trilha de auditoria, o registro de ciência da política e as funções de direitos do titular e de retenção.

| Recurso | Onde |
|---|---|
| Cadeado (HTTPS) | GitHub Pages: Settings > Pages > **Enforce HTTPS** marcado |
| Política de Privacidade (preencha os dados do controlador em `js/privacidade.js`) | `privacidade.html` |
| Ciência obrigatória da política, por versão | `EVER_POLICY_VERSION` em `js/auth.js` |
| Sessão encerrada após 30 min sem uso | `EVER_IDLE_MINUTES` em `js/auth.js` |
| Direitos do titular, limpeza por prazo e auditoria | Tela **Acessos** |
| Link externo sem endereço/coordenadas de colaboradores | `minimizeEmployeesForShare` em `js/mapa.js` |
| Mapa de dados, checklist de painéis, rotinas e plano de incidentes | [docs/LGPD.md](docs/LGPD.md) |

Ao trocar uma biblioteca de CDN, recalcule o hash `integrity` da tag. Uma versão nova sem o hash novo é bloqueada pelo navegador.

## Dando acesso a outras pessoas

1. Entre como Admin e abra **Acessos**.
2. Cadastre nome, e-mail, perfil e, se quiser, a restrição de cliente e o limite semanal.
3. Clique em **Copiar convite** na linha da pessoa e envie a mensagem (ela traz o link do sistema).
4. A pessoa abre o link, vai em **Primeiro acesso**, cria a senha com o mesmo e-mail e confirma o e-mail recebido.

Só e-mails cadastrados conseguem criar conta (o banco recusa os demais). **Desativar** ou **Excluir** o acesso tira a pessoa do sistema na hora.

| Regra | Onde é aplicada |
|---|---|
| Só e-mail cadastrado cria conta e entra | Trigger no banco |
| Restrição de cliente: a pessoa só vê os estudos daquele cliente | RLS em `estudos`, `pdvs`, `colaboradores` |
| Limite de estudos por semana (Admin é ilimitado) | Trigger em `estudos` |
| Tela de Acessos e cadastro de acessos só para Admin | RLS em `acessos` e redirecionamento |

Estudos de **Roteirização Vendas** não têm cliente, então usuários com restrição de cliente não os enxergam.

## Editando direto no Supabase

No **Table Editor**:

| Tabela | Conteúdo |
|---|---|
| `estudos` | Um estudo por linha: tipo, cliente, nome, arquivo, lixeira. `dados` guarda parâmetros e resultados (setores, premissas, roteirização) |
| `pdvs` | Uma loja por linha, com as colunas principais (`codigo_pdv`, `uf`, `cidade`, `setor`, `cnpj`, `rede`, `nome_pdv`, `latitude`, `longitude`…). Colunas extras da planilha ficam em `dados` |
| `colaboradores` | Um colaborador por linha |
| `clientes` | Clientes digitados pelo usuário |
| `acessos` | Quem pode entrar e com qual perfil |
| `links_externos` | Links somente-leitura gerados no mapa |

Ao editar à mão:

- Ao salvar, o app só envia as lojas e colaboradores que **ele** alterou. Uma linha que você editou no painel e o app não tocou continua como está. Se os dois alterarem a mesma linha, vale quem gravou por último.
- `estudos.total_pdvs` e `total_colabs` alimentam as contagens do Menu Clientes. Se você inserir ou apagar linhas direto em `pdvs`, ajuste esses números (ou abra e salve o estudo no app, que os recalcula).
- Não mude `posicao`: ela define a ordem das linhas.

## Como executar localmente

É necessário acesso à internet: as bibliotecas vêm de CDN e o mapa usa serviços externos. Sirva a pasta com qualquer servidor estático (por exemplo `npx serve .`) e abra `login.html`. Abrir o arquivo direto (`file://`) funciona para usar o sistema, mas o botão **Gerar link externo** exige o endereço publicado.

## Fluxo principal (Operacional / Comercial)

1. Em **Menu Clientes**, escolha a classificação e o cliente, e envie a planilha (`.xlsx`, `.xls` ou `.csv`).
2. Em **Estudo**, corrija os dados e preencha as coordenadas que faltarem.
3. Em **Colaboradores**, importe a equipe.
4. Em **Mapa**, rode a setorização, depois a roteirização e a alocação.
5. Exporte para Excel ou gere um link externo.

### Colunas da base de lojas

`CODIGO PDV`, `UF`, `CIDADE`, `SETOR`, `CNPJ`, `REDE`, `NOME PDV`, `PRIORIZAÇÃO`, `FREQUENCIA`, `DESLOCAMENTO`, `TEMPO VISITA`, `ENDEREÇO`, `LATITUDE`, `LONGITUDE`

### Colunas da base de colaboradores

`CODIGO`, `NOME COLABORADOR`, `UF`, `CIDADE`, `LOGRADOURO`, `BAIRRO`, `CONTRATO`, `MODAL`, `LATITUDE`, `LONGITUDE`

As colunas de Downtrade e de Roteirização Vendas estão em `js/downtrade-schema.js` e `js/vendas-schema.js`. Para Downtrade, há um botão que baixa o modelo de planilha.

## Regras de negócio

- **Setorização operacional:** heurística gulosa por vizinho mais próximo, na ordem Full Time VT, Part Time VT, Full Time Motorizado e Sem Setor.
- **Parâmetros padrão do mapa:** Full Time até 42h, Part Time até 30h, mínimo de 24h, raio de 12 km (VT) e 50 km (Motorizado), raio do colaborador de 30 km.
- **Alocação:** um colaborador por setor, com mesmo contrato e mesmo modal, dentro do raio máximo.
- **Downtrade:** ciclo de 4 semanas, limite diário de 8,4h e clusters Diamante, Ouro, Prata, Bronze e Ferro. O tempo entre lojas é estimado pela distância em linha reta.
- **Vendas:** clusters A+, A, B, C e D, com quantidade de setores definida pelo HC de cada macro regional.

Os detalhes de cada algoritmo estão nos comentários no topo dos arquivos em `js/`.

## Serviços externos

| Serviço | Uso | Chave |
|---|---|---|
| Supabase | Banco, login e links externos | Chave anon no código (pública, protegida por RLS) |
| Leaflet e Leaflet Routing Machine (unpkg) | Mapas e rotas | Não |
| SheetJS e supabase-js (jsDelivr) | Planilhas e acesso ao Supabase | Não |
| CARTO | Mapa base | Sim, no código |
| Nominatim (OpenStreetMap) | Geocodificação de endereços | Não |
| OSRM (servidor público de demonstração) | Traçado de rotas | Não |
| Google Routes API | Mobilidade (cobrada por trecho consultado) | Sim, em `js/mobilidade.js` |

As chaves do Google e do CARTO vão para o navegador de quem usa o sistema, e ficam visíveis em um repositório público. Restrinja a do Google no Google Cloud Console por HTTP referrer (o domínio do GitHub Pages) e somente à Routes API.

## Estrutura

```text
.
├── *.html                  Telas
├── css/style.css           Estilos
├── js/                     Lógica das telas e motores de cálculo
│   ├── supabase-config.js              URL e chave anon do projeto
│   ├── auth.js                         Cliente Supabase, login obrigatório, barra do usuário
│   ├── db.js, vendas-db.js             Acesso aos dados (Supabase)
│   ├── legacy-idb.js                   Leitura do IndexedDB antigo (só para migrar)
│   ├── schema.js, *-schema.js          Colunas das planilhas
│   ├── sectorization.js, routing.js    Motor operacional
│   ├── downtrade-*.js                  Motor Downtrade
│   └── vendas-*.js                     Motor Vendas
├── supabase/schema.sql     Tabelas, RLS, triggers e funções
├── .github/workflows/      Publicação no GitHub Pages
├── scripts/                Geração da base de tarifas
├── server/                 Servidor Node antigo de links externos (substituído pelo Supabase; pode ser removido)
└── Linhas_e_Tarifas_Consolidado.xlsx   Linhas e tarifas de ônibus
```

## Atualizar a base de tarifas

A tela Mobilidade usa essa base quando o Google não retorna a tarifa. Depois de alterar a planilha, gere de novo o arquivo `js/tarifas-consolidado-data.js`:

## Memória de trechos (Mobilidade)

Antes de chamar a API paga do Google, a tela procura o trecho no banco (`trechos_cache`, criado por `supabase/mobilidade.sql`). "Mesmo trecho" = mesmo modo e latitude/longitude de origem e destino com os mesmos 5 primeiros dígitos (3 casas decimais, cerca de 110 m, sem arredondar). O sentido inverso é outro trecho; o horário de partida não diferencia. Cada registro vale 365 dias. Respostas com erro não são gravadas.

Essas regras ficam na tabela `configuracoes_mobilidade` (uma linha, só o administrador altera) e não aparecem na tela. Quando as tarifas forem reajustadas, rode no SQL Editor para que os preços vindos do Google sejam consultados de novo:

```sql
update public.configuracoes_mobilidade set tarifas_atualizadas_em = now() where id = 1;
```

```powershell
pip install openpyxl
```

```powershell
python scripts/build-tarifas-consolidado.py
```

## Links externos

No mapa, **Gerar link externo** grava uma cópia somente-leitura do estudo em `links_externos` e devolve um endereço `mapa.html?linkId=...` e um **código de acesso** (XXXX-XXXX-XXXX-XXXX) que deve ser enviado por outro canal; quem abre digita o código e entra **sem login**. O código aparece só ao gerar o link e não fica gravado (só o SHA-256). Cinco códigos errados bloqueiam o link por 15 minutos. Rode `supabase/links-codigo.sql` uma vez, antes de publicar esta versão. Vale 7 dias (máximo 90) e não acompanha alterações posteriores no estudo. O Admin lista e revoga os links em **Acessos**.

A leitura pública passa só pela função `obter_link_externo`, que exige o link e o código corretos; a tabela em si não é legível sem login.

## Limitações conhecidas

- Quem tem o link externo e o código vê o estudo até ele expirar ou ser revogado.
- Os dados antigos continuam no IndexedDB do navegador depois de migrados; nada é apagado de lá.
- O app grava o estudo inteiro (setores e parâmetros) a cada alteração; as lojas e colaboradores são enviados só quando mudam.
