# Protocolos de segurança e LGPD | EVER Sistema de Roteirização

> **Este documento é um ponto de partida técnico, não um parecer jurídico.** Antes de usar com dados reais de terceiros, a EVER deve preencher os campos entre colchetes, nomear o encarregado (DPO) e pedir a revisão do jurídico. Prazos legais citados devem ser confirmados no momento do uso.

| Campo | Valor |
|---|---|
| Controlador | [RAZÃO SOCIAL] — CNPJ [CNPJ] |
| Encarregado (DPO) | [NOME] — [E-MAIL] |
| Responsável técnico | [NOME] |
| Versão da política | `2026-12` (`EVER_POLICY_VERSION` em `js/auth.js`) |
| Última revisão deste documento | [DATA] |

## 1. Mapa dos dados pessoais (registro das operações, art. 37)

| Dado | Titular | Onde fica | Finalidade | Base legal (art. 7º) | Retenção |
|---|---|---|---|---|---|
| Nome, e-mail, perfil, grupo, restrição de cliente | Usuário do sistema | `acessos`, Supabase Auth | Controle de acesso | V (contrato) e IX (legítimo interesse) | Até excluir o acesso |
| Aceite da política (versão e data) | Usuário | `aceites_privacidade` | Prova de ciência | II (obrigação legal/regulatória) e IX | Enquanto a conta existir |
| Ações sensíveis (quem, quando, o quê) | Usuário | `auditoria` | Segurança e responsabilização | IX; art. 46 | 12 meses |
| Nome, código, endereço residencial, coordenadas, contrato, modal | Colaborador de campo | `colaboradores` e `estudos.dados` | Alocar colaborador ao setor mais próximo | V e IX | Enquanto o estudo existir |
| Código, nome, endereço, CNPJ, coordenadas do PDV | Cliente / PDV (pode ser pessoa física em microempresa) | `pdvs` | Setorização e roteirização | V e IX | Enquanto o estudo existir |
| Cópia de estudo para link externo | Mistura dos anteriores, **sem endereço/coordenadas de colaboradores** | `links_externos` | Compartilhar leitura | IX | 7 dias (máx. 90) |
| Memória de trechos (resultado de consultas ao Google Routes) | Colaborador (trechos de/para casa: só o hash da chave, sem coordenadas) e PDV | `trechos_cache` | Não repetir chamadas pagas | IX | Trechos residenciais: 12 meses, na limpeza periódica |

Não há tratamento de dados sensíveis (art. 5º, II) nem de crianças e adolescentes.

**Ponto de atenção:** endereço residencial e coordenadas de colaboradores são dado pessoal de alto risco (revelam onde a pessoa mora). Mantenha o acesso restrito, não exporte para fora do necessário e prefira anonimizar quando o estudo terminar.

## 2. Controles implementados

| Princípio / requisito | Controle | Onde |
|---|---|---|
| Segurança em trânsito (art. 46) | HTTPS no site (GitHub Pages, **Enforce HTTPS**) e no banco (Supabase, sempre HTTPS) | Configuração do GitHub |
| Autenticação | Login individual com e-mail e senha; só e-mail cadastrado cria conta (trigger no banco); confirmação de e-mail | `supabase/schema.sql`, `js/login.js` |
| Autorização / menor privilégio | Perfis e restrição por cliente aplicados por RLS; Admin separado | `supabase/schema.sql` |
| Sessão | Encerra após 30 min sem uso | `js/auth.js` (`EVER_IDLE_MINUTES`) |
| Transparência (art. 9º) | Política de Privacidade pública e ciência registrada por versão | `privacidade.html`, `aceites_privacidade` |
| Minimização (art. 6º, III) | Link externo sem endereço/coordenadas de colaboradores; auditoria sem copiar planilhas | `js/mapa.js`, `supabase/lgpd.sql` |
| Responsabilização (art. 6º, X) | Trilha de auditoria imutável pela API, visível só ao Admin | `auditoria` |
| Direitos do titular (art. 18) | Exportar dados de usuário; buscar, exportar e anonimizar colaborador; excluir conta | Tela **Acessos** |
| Retenção (art. 15 e 16) | Limpeza por prazo: lixeira 30 dias, links vencidos, auditoria 12 meses | `manutencao_lgpd()` |
| Cadeia de suprimentos | Bibliotecas externas com versão fixa e verificação de integridade (SRI) | Tags `<script>` das páginas |
| Proteção contra injeção | `object-src 'none'` e `base-uri 'self'` (CSP), referrer restrito | `<meta>` das páginas |

## 3. Configurações que dependem do painel (faça uma vez)

Marque cada item depois de conferir.

**GitHub**
- [ ] Settings > Pages > **Enforce HTTPS** marcado (é o que garante o cadeado).
- [ ] Conta com **autenticação em dois fatores** ligada (https://github.com/settings/security).
- [ ] Ninguém além dos responsáveis com permissão de escrita no repositório (quem escreve no repositório publica código que roda no navegador de todos).
- [ ] Branch `main` protegida (Settings > Branches), se houver mais de uma pessoa.

**Supabase** (https://supabase.com/dashboard/project/awjlwqitkrlrrjagwzrx)
- [ ] Authentication > Sign In / Providers > Email: **Confirm email** ligado.
- [ ] Authentication > Policies (ou Sign In): tamanho mínimo da senha **10 ou mais**.
- [ ] Authentication > **Multi-Factor** (TOTP) disponível; exija para contas Admin.
- [ ] Authentication > Rate Limits: manter os limites padrão ou mais rígidos.
- [ ] Authentication > URL Configuration: **Site URL** e **Redirect URLs** só com o endereço do site.
- [ ] Authentication > SMTP Settings: e-mail próprio da empresa para os convites (evita spam e limite baixo).
- [ ] Project Settings > General: anote a **região** do banco. Fora do Brasil conta como transferência internacional.
- [ ] Database > Backups: confirmar o plano de backup (o grátis não tem backup diário; considerar o plano Pro).
- [ ] Conta Supabase da empresa com 2FA, e ninguém usando a chave `service_role` fora de servidor.
- [ ] Rodar `supabase/schema.sql` e depois `supabase/lgpd.sql`.

**Google Cloud**
- [ ] Chave da Routes API restrita por **HTTP referrer** (`wnogueiraroutes.github.io/*`) e somente à Routes API.
- [ ] Alerta de orçamento (a chave exposta no navegador pode ser abusada).

## 4. Rotinas periódicas

| Quando | O quê | Quem |
|---|---|---|
| Todo mês | **Acessos > Executar limpeza de dados** (lixeira, links vencidos, auditoria antiga) | Admin |
| Todo mês | Revisar a lista de acessos: desativar quem saiu ou mudou de função | Admin |
| A cada trimestre | Ler a auditoria em busca de ações estranhas (exclusões, mudanças de perfil, muitos links) | Admin / DPO |
| Ao fim de cada estudo | Excluir ou anonimizar colaboradores que não precisam mais constar | Analista responsável |
| Ao mudar a política | Atualizar o texto e `EVER_POLICY_VERSION`; todos aceitam de novo | DPO |
| A cada 6 meses | Revisar este documento e os operadores da seção 6 | DPO |

## 5. Atendimento aos direitos do titular (art. 18)

1. O pedido chega ao encarregado ([E-MAIL]). Registre data, solicitante e tipo de pedido.
2. **Confirme a identidade** da pessoa antes de entregar qualquer dado.
3. Atenda na tela **Acessos**:
   - *Usuário do sistema:* **Exportar dados** (JSON com acesso, aceites e ações). **Excluir** apaga a conta e o acesso.
   - *Colaborador de campo:* caixa **LGPD: direitos do titular**. Busque por nome ou código, exporte e, se for o caso, **anonimize** (apaga nome, endereço e coordenadas).
4. Responda dentro do prazo legal (a confirmação de tratamento é imediata ou em até 15 dias; confirme os prazos no jurídico).
5. **Limites conhecidos:** a anonimização atua na tabela `colaboradores`. O nome do colaborador alocado também pode aparecer dentro do resultado de setores do estudo (`estudos.dados`). Para eliminar isso, reabra o estudo e refaça a alocação, ou exclua o estudo. A trilha de auditoria é mantida pelo prazo de 12 meses por segurança e obrigação legal, e não contém planilhas.

## 6. Operadores e compartilhamento (art. 39)

| Operador | Dados | Observação |
|---|---|---|
| Supabase | Todos | Contrato/DPA do provedor; confirmar região |
| GitHub | Nenhum dado de estudo | Só código público |
| Google Routes API | Coordenadas de trajetos | Dados saem do navegador do usuário direto para o Google |
| OpenStreetMap Nominatim | **Endereços (inclui endereço residencial de colaborador, se geocodificado)** | Serviço público, sem contrato. **Risco:** prefira não geocodificar endereço de colaborador por esse serviço |
| OSRM (demo) e CARTO | Coordenadas e IP | Serviços públicos |
| jsDelivr e unpkg | IP de quem abre o site | Bibliotecas do site |

**Recomendação:** substituir Nominatim e OSRM públicos por um serviço contratado com DPA (ou hospedado pela EVER) antes de processar endereços residenciais em escala. Os links externos já omitem esses dados.

## 7. Plano de resposta a incidentes (art. 48)

**Exemplos:** vazamento de link externo, conta de Admin comprometida, exportação indevida, chave ou senha exposta, acesso de ex-funcionário.

1. **Conter (primeiras horas)**
   - Conta comprometida: **Desativar** o acesso em *Acessos* e trocar a senha no Supabase (Authentication > Users).
   - Link vazado: **Revogar** em *Acessos > Links externos ativos*.
   - Chave exposta: gerar nova chave no painel do provedor e atualizar `js/supabase-config.js`.
   - Em caso extremo, pausar o projeto no Supabase (Project Settings > General > Pause).
2. **Avaliar:** consulte *Acessos > Auditoria* e os logs do Supabase (Logs > Auth e API). Defina quais dados e quantos titulares foram afetados e se há risco ou dano relevante.
3. **Comunicar:** se houver risco ou dano relevante, o controlador comunica a **ANPD** e os **titulares**. A ANPD fixou prazo curto (confirme o vigente; a Resolução CD/ANPD nº 15/2024 fala em 3 dias úteis). Comunique o encarregado imediatamente.
4. **Corrigir e registrar:** corrija a causa, registre o incidente (data, descrição, dados, medidas) e revise os controles.

Contatos de emergência: encarregado [E-MAIL / TELEFONE] e responsável técnico [E-MAIL / TELEFONE].

## 8. Riscos conhecidos e melhorias sugeridas

| Risco | Situação | Sugestão |
|---|---|---|
| Quem tem o link externo vê o estudo até expirar | Mitigado (validade curta, sem dados residenciais, revogação) | Reduzir a validade padrão para 3 dias |
| CSP só bloqueia `object` e `base` (GitHub Pages não permite cabeçalhos HTTP) | Parcial | Hospedar atrás de um serviço com cabeçalhos (Cloudflare, Netlify) para CSP completa e HSTS |
| Chaves do Google e do CARTO ficam visíveis no navegador | Aceito com restrição por referrer | Mover para função servidor (Supabase Edge Function) |
| Geocodificação de endereço residencial por serviço público | Aberto | Ver seção 6 |
| Backups do plano gratuito | Aberto | Plano Pro com backups diários |
| MFA opcional | Aberto | Tornar obrigatório para Admin |
| Estudos exportados para Excel saem do sistema | Fora do controle técnico | Orientar equipe: arquivos com dados de colaboradores não devem ser enviados por canais abertos |
