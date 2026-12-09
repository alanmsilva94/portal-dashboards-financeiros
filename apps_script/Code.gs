/**
 * Portal Financeiro - Web App (Google Apps Script)
 *
 * Rotas (?p=):
 *   login    -> tela de entrada (padrão quando não há ?p=)
 *   home     -> escolha do dashboard
 *   analise | cartoes | fluxo | maquinas -> dashboards
 *
 * Implantação: Executar como "Eu" / Acesso "Qualquer pessoa da organização empresa.exemplo.com".
 * Assim a pasta de dados no Drive fica só com o dono, e quem decide quem entra é Acessos.gs.
 */

const DASHBOARDS = {
  analise: { titulo: 'Análise Semanal',        desc: 'Pagamentos por semana, empresa, banco e departamento.', arquivo: 'dash_analise', pasta: 'analise_semanal', icone: '📅' },
  cartoes: { titulo: 'Cartões Corporativos',      desc: 'Controle de gastos do cartão de crédito.',              arquivo: 'dash_cartoes', pasta: 'cartoes',         icone: '💳' },
  fluxo:   { titulo: 'Fluxo de Caixa',         desc: 'Entradas e saídas, histórico desde 2018.',              arquivo: 'dash_fluxo',   pasta: 'fluxo_de_caixa',  icone: '💰' },
  maquinas: { titulo: 'Máquinas de Cartões',    desc: 'Receita por máquina, localidade e estado.',             arquivo: 'dash_maquinas', pasta: 'maquinas',         icone: '🗺️' }
};

function doGet(e) {
  const p = String((e && e.parameter && e.parameter.p) || 'login').toLowerCase();
  const email = usuarioAtual_();

  if (!email || !temAcesso_(email)) return pagina_('negado', { email: email });
  if (p === 'login') return pagina_('login', { email: email });
  if (p === 'home') return pagina_('home', { email: email, dashboards: dashboardsDoUsuario_(email) });

  const d = DASHBOARDS[p];
  if (!d) return pagina_('home', { email: email, dashboards: dashboardsDoUsuario_(email) });
  if (!temAcesso_(email, p)) return pagina_('negado', { email: email, dash: d.titulo });
  return pagina_(d.arquivo, { email: email, chave: p, dashboards: dashboardsDoUsuario_(email) });
}

function pagina_(arquivo, vars) {
  const t = HtmlService.createTemplateFromFile(arquivo);
  t.APP_URL = ScriptApp.getService().getUrl();
  t.EMAIL = (vars && vars.email) || '';
  t.CHAVE = (vars && vars.chave) || '';
  t.DASH = (vars && vars.dash) || '';
  t.DASHBOARDS = (vars && vars.dashboards) || [];
  return t.evaluate()
    .setTitle('Portal Financeiro · Dashboards')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Usado nos HTMLs: include('arquivo') dentro de uma diretiva de template.
 *  O parcial também é avaliado como template (APP_URL, EMAIL), por isso ele não pode
 *  conter diretivas literais nem em comentários. */
function include(nome) {
  const t = HtmlService.createTemplateFromFile(nome);
  t.APP_URL = ScriptApp.getService().getUrl();
  t.EMAIL = usuarioAtual_();
  return t.evaluate().getContent();
}

function usuarioAtual_() {
  return String(Session.getActiveUser().getEmail() || '').toLowerCase();
}

function dashboardsDoUsuario_(email) {
  return Object.keys(DASHBOARDS)
    .filter(function (k) { return temAcesso_(email, k); })
    .map(function (k) {
      const d = DASHBOARDS[k];
      return { chave: k, titulo: d.titulo, desc: d.desc, icone: d.icone };
    });
}

/* ------------------------------------------------------------------ *
 *  API de dados (chamada pelos dashboards com google.script.run)
 *  Os dados ficam na pasta do Drive indicada na propriedade do script
 *  PASTA_DADOS_ID, uma subpasta por dashboard, gerada pelo
 *  sincronizador (exportar_para_drive.py).
 * ------------------------------------------------------------------ */

function pastaDados_(chave) {
  const d = DASHBOARDS[chave];
  if (!d) throw new Error('Dashboard desconhecido.');
  const email = usuarioAtual_();
  if (!email || !temAcesso_(email, chave)) throw new Error('Sem acesso a este dashboard.');
  const raizId = PropertiesService.getScriptProperties().getProperty('PASTA_DADOS_ID');
  if (!raizId) throw new Error('Configure a propriedade PASTA_DADOS_ID (Configurações do projeto > Propriedades do script).');
  const it = DriveApp.getFolderById(raizId).getFoldersByName(d.pasta);
  if (!it.hasNext()) throw new Error('Pasta de dados não encontrada no Drive: ' + d.pasta);
  return it.next();
}

/** Se o mesmo nome foi enviado mais de uma vez ao Drive, usa a cópia mais recente (ou null). */
function maisRecente_(pasta, nomeArquivo) {
  const it = pasta.getFilesByName(nomeArquivo);
  let melhor = null;
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    if (!melhor || f.getLastUpdated().getTime() > melhor.getLastUpdated().getTime()) melhor = f;
  }
  return melhor;
}

function lerJson_(pasta, nomeArquivo) {
  const melhor = maisRecente_(pasta, nomeArquivo);
  if (!melhor) throw new Error('Arquivo de dados não encontrado: ' + nomeArquivo);
  return JSON.parse(melhor.getBlob().getDataAsString('UTF-8'));
}

/* ------------------------------------------------------------------ *
 *  Conferências compartilhadas (Google Sheets)
 *  Uma planilha 'Conferencias_Dashboards_PORTAL' é criada no Drive do dono
 *  na primeira gravação (ID guardado em CONFERENCIAS_SHEET_ID). Uma aba
 *  por dashboard: conf_<chave>. Colunas: k | v
 *    k = identificador da marca (definido pelo dashboard)
 *    v = situação da marca em JSON, ex.: {"e":"ok"} (definida pelo dashboard)
 *  Não se grava quem marcou nem quando: só a situação do botão.
 * ------------------------------------------------------------------ */

function abaConferencias_(chave) {
  const email = usuarioAtual_();
  if (!DASHBOARDS[chave] || !email || !temAcesso_(email, chave)) throw new Error('Sem acesso a este dashboard.');
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty('CONFERENCIAS_SHEET_ID');
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create('Conferencias_Dashboards_PORTAL');
    props.setProperty('CONFERENCIAS_SHEET_ID', ss.getId());
  }
  const nome = 'conf_' + chave;
  let aba = ss.getSheetByName(nome);
  if (!aba) {
    aba = ss.insertSheet(nome);
    aba.getRange(1, 1, 1, 2).setValues([['k', 'v']]).setFontWeight('bold');
    aba.setFrozenRows(1);
  }
  return aba;
}

function lerConferencias_(aba) {
  const n = aba.getLastRow() - 1;
  if (n < 1) return [];
  return aba.getRange(2, 1, n, 4).getValues().map(function (r) {
    return { k: String(r[0]), v: String(r[1]), por: '', em: '' };
  });
}

/** Devolve todas as marcas do dashboard: [{k, v}] (por/em vêm vazios) */
function api_conf_ler(chave) {
  return lerConferencias_(abaConferencias_(chave));
}

/** Grava marcas. itens: [{k, v}]; v = null remove a marca. Devolve a lista completa atualizada. */
function api_conf_salvar(chave, itens) {
  const aba = abaConferencias_(chave);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const atuais = lerConferencias_(aba);
    const mapa = {};
    atuais.forEach(function (x) { mapa[x.k] = x; });
    (itens || []).forEach(function (it) {
      const k = String(it.k);
      if (it.v === null || it.v === undefined) delete mapa[k];
      else mapa[k] = { k: k, v: String(it.v), por: '', em: '' };   // só a situação é guardada, sem quem/quando
    });
    const lista = Object.keys(mapa).map(function (k) { return mapa[k]; });
    if (aba.getLastRow() > 1) aba.getRange(2, 1, aba.getLastRow() - 1, 4).clearContent();
    if (lista.length) {
      aba.getRange(2, 1, lista.length, 2).setValues(lista.map(function (x) { return [x.k, x.v]; }));
    }
    return lista;
  } finally {
    lock.releaseLock();
  }
}

/** Manifesto do dashboard = manifest.json (sincronizador Python) + manifest_erp.json (gravado pelo ERP, opcional).
 *  O do ERP traz {geradoEm, arquivos, substitui:[nomes]}: os arquivos listados em 'substitui' saem da lista do Python
 *  (maquinas.json e igrejas.json, que agora vêm do ERP como maquinas_erp.json e igrejas_erp.json).
 *  Com os dois, geradoEm = hora da última gravação no Drive de qualquer um dos dois manifestos: muda sempre que
 *  o Python sobe arquivos ou o ERP publica (é a chave do cache do servidor e do navegador). */
function lerManifesto_(pasta) {
  const m = lerJson_(pasta, 'manifest.json');
  const fe = maisRecente_(pasta, 'manifest_erp.json');
  if (!fe) return m;
  const e = JSON.parse(fe.getBlob().getDataAsString('UTF-8'));
  if (!Array.isArray(e.arquivos) || !e.arquivos.length) return m;
  const fora = {};
  (e.substitui || []).concat(e.arquivos.map(function (a) { return a.arquivo; })).forEach(function (n) { fora[n] = true; });
  const fm = maisRecente_(pasta, 'manifest.json');
  const ult = Math.max(fm.getLastUpdated().getTime(), fe.getLastUpdated().getTime());
  return {
    geradoEm: Utilities.formatDate(new Date(ult), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss"),
    arquivos: m.arquivos.filter(function (a) { return !fora[a.arquivo]; }).concat(e.arquivos)
  };
}

/** Lista os arquivos-base do dashboard: [{arquivo, relPath, mtime, linhas}] */
function api_listar(chave) {
  const m = lerManifesto_(pastaDados_(chave));
  return { geradoEm: m.geradoEm, arquivos: m.arquivos };
}

/* ------------------------------------------------------------------ *
 *  Leitura em lote (1 chamada por dashboard) + cache do servidor
 *  O cache fica no CacheService (até 6 h), em pedaços de 30 mil caracteres
 *  (limite de 100 KB por valor). A chave inclui 'geradoEm' do manifesto:
 *  quando o sincronizador exporta de novo, a chave muda e o cache antigo
 *  deixa de ser usado. O acesso do usuário é sempre conferido antes.
 * ------------------------------------------------------------------ */

const CACHE_TAM_PEDACO_ = 30000;
const CACHE_TTL_ = 21600;

function cacheLer_(prefixo) {
  try {
    const cache = CacheService.getScriptCache();
    const n = parseInt(cache.get(prefixo + ':n'), 10);
    if (!n) return null;
    const chaves = [];
    for (let i = 0; i < n; i++) chaves.push(prefixo + ':' + i);
    const got = cache.getAll(chaves);
    let texto = '';
    for (let i = 0; i < n; i++) {
      const p = got[prefixo + ':' + i];
      if (p == null) return null;
      texto += p;
    }
    return JSON.parse(texto);
  } catch (e) {
    return null;
  }
}

function cacheGravar_(prefixo, obj) {
  try {
    const texto = JSON.stringify(obj);
    const tudo = {};
    let n = 0;
    for (let i = 0; i < texto.length; i += CACHE_TAM_PEDACO_) {
      tudo[prefixo + ':' + n] = texto.substring(i, i + CACHE_TAM_PEDACO_);
      n++;
    }
    tudo[prefixo + ':n'] = String(n);
    CacheService.getScriptCache().putAll(tudo, CACHE_TTL_);
  } catch (e) {
    // sem cache (ex.: limite excedido): a leitura segue normal, só mais lenta
  }
}

/** Lê todos os arquivos do manifesto de uma vez.
 *  geradoEmCliente: 'geradoEm' que o navegador já tem guardado (ou vazio).
 *  Devolve { geradoEm, arquivos, igual, dados }:
 *    igual = true  -> o navegador já tem a versão atual; 'dados' vem null.
 *    igual = false -> 'dados' = { nomeDoArquivo: { nomeDaAba: [[linha], ...] } } */
function api_ler_tudo(chave, geradoEmCliente) {
  const pasta = pastaDados_(chave);               // confere o acesso do usuário
  const m = lerManifesto_(pasta);
  const resp = { geradoEm: m.geradoEm, arquivos: m.arquivos, igual: false, dados: null };
  if (geradoEmCliente && String(geradoEmCliente) === String(m.geradoEm)) {
    resp.igual = true;
    return resp;
  }
  const prefixo = 'portal2:' + chave + ':' + m.geradoEm;
  let dados = cacheLer_(prefixo);
  if (!dados) {
    dados = lerDadosManifesto_(pasta, m);
    cacheGravar_(prefixo, dados);
  }
  resp.dados = dados;
  return resp;
}

/** Lê do Drive todos os arquivos listados no manifesto: { nomeDoArquivo: { nomeDaAba: [[linha], ...] } } */
function lerDadosManifesto_(pasta, m) {
  const dados = {};
  m.arquivos.forEach(function (a) {
    (a.partes || [a.arquivo]).forEach(function (nome) {
      if (!dados[nome]) dados[nome] = lerJson_(pasta, nome).abas;
    });
  });
  return dados;
}

/* ------------------------------------------------------------------ *
 *  Cache sempre pronto (rotina automática)
 *  aquecerCache(): para cada dashboard, deixa os dados da versão atual no cache do servidor
 *  e renova o prazo (6 h). Assim nenhum usuário espera a leitura completa do Drive, que leva
 *  de 14 a 21 s quando o cache expira ou quando o sincronizador/ERP publica dados novos.
 *  Gatilho: editor › Acionadores › aquecerCache › baseado em tempo › contador de horas › a cada hora.
 *  Resultado da última execução: propriedade do script ULTIMO_AQUECIMENTO.
 * ------------------------------------------------------------------ */
const AQUECER_LIMITE_MS_ = 4 * 60 * 1000;  // para de iniciar novos dashboards após 4 min (limite do Google: 6 min)

/** Repete chamadas a serviços do Google que falham por instabilidade passageira ("server error"). */
function comRetry_(fn, tentativas) {
  tentativas = tentativas || 3;
  for (let i = 0; i < tentativas; i++) {
    try { return fn(); }
    catch (e) {
      if (i === tentativas - 1) throw e;
      Utilities.sleep(2000 * Math.pow(2, i));  // 2 s, 4 s
    }
  }
}

function aquecerCache() {
  const inicio = Date.now();
  const props = PropertiesService.getScriptProperties();
  const raizId = props.getProperty('PASTA_DADOS_ID');
  if (!raizId) throw new Error('Configure a propriedade PASTA_DADOS_ID.');
  const r = { em: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss"), dashboards: {} };
  try {
    const raiz = comRetry_(function () { return DriveApp.getFolderById(raizId); });
    Object.keys(DASHBOARDS).forEach(function (chave) {
      if (Date.now() - inicio > AQUECER_LIMITE_MS_) { r.dashboards[chave] = 'pulado: tempo esgotado (fica para a próxima hora)'; return; }
      const t0 = Date.now();
      try {
        const it = comRetry_(function () { return raiz.getFoldersByName(DASHBOARDS[chave].pasta); });
        if (!it.hasNext()) { r.dashboards[chave] = 'pasta não encontrada'; return; }
        const pasta = it.next();
        const m = comRetry_(function () { return lerManifesto_(pasta); });
        const prefixo = 'portal2:' + chave + ':' + m.geradoEm;
        let dados = cacheLer_(prefixo), acao = 'renovado';
        if (!dados) { dados = comRetry_(function () { return lerDadosManifesto_(pasta, m); }, 2); acao = 'lido do Drive'; }
        cacheGravar_(prefixo, dados);
        const ok = !!cacheLer_(prefixo);
        r.dashboards[chave] = (ok ? acao : 'NÃO coube no cache') + ' · versão ' + m.geradoEm + ' · ' +
          Math.round(JSON.stringify(dados).length / 1024) + ' KB · ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s';
      } catch (e) {
        r.dashboards[chave] = 'erro: ' + (e && e.message || e);
      }
    });
  } catch (e) {
    // Falha do Google ao abrir a pasta raiz: registra e deixa para a próxima execução (sem derrubar o acionador).
    r.erro = String(e && e.message || e);
    console.error('aquecerCache: ' + r.erro);
  }
  r.duracao = ((Date.now() - inicio) / 1000).toFixed(1) + ' s';
  try { comRetry_(function () { props.setProperty('ULTIMO_AQUECIMENTO', JSON.stringify(r)); }); }
  catch (e) { console.error('Não gravou ULTIMO_AQUECIMENTO: ' + (e && e.message || e)); }
  console.log(JSON.stringify(r));
  return r;
}

/** Devolve {abas: {nomeDaAba: [[linha], ...]}} de um arquivo listado no manifesto. */
function api_ler(chave, arquivo) {
  const pasta = pastaDados_(chave);
  const m = lerManifesto_(pasta);
  const ok = m.arquivos.some(function (a) {
    return a.arquivo === arquivo || (a.partes && a.partes.indexOf(arquivo) >= 0);
  });
  if (!ok) throw new Error('Arquivo não pertence ao manifesto.');
  return lerJson_(pasta, arquivo);
}
