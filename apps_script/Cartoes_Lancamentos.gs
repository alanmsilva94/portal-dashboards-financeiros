/**
 * Cartões Corporativos — cadastro dos lançamentos (CRUD) direto no Portal.  (v11.0, 30/10/2026)
 *
 * Fonte única dos dados: Drive › Dashboards_PORTAL_dados/cartoes/
 *   base_de_dados.json          {abas:{'Base Dados':[cabeçalho, ...linhas]}, meta:{...}}   (lido pelo dashboard)
 *   manifest.json               regravado a cada mudança (geradoEm = chave de cache do Portal)
 *   historico_lancamentos.json  {itens:[{n, em, por, acao, id, motivo, antes, depois}]}   (rastreabilidade)
 *   arquivo/                    cópia da base antes da migração
 * A planilha base_de_dados.xlsx e o conversor Python deixaram de ser usados para os cartões.
 *
 * Quem pode gravar: EDITORES_CARTOES (Acessos.gs). Quem só tem acesso ao dashboard apenas consulta.
 * Concorrência: LockService + versão do registro (Alterado_em) conferida antes de alterar/excluir.
 */

const CT_ARQ = 'base_de_dados.json';
const CT_HIST = 'historico_lancamentos.json';
const CT_ABA = 'Base Dados';
const CT_COLS = ['Núm_Mês', 'Mês', 'Ano', 'Data', 'Bandeira', 'Cartão', 'Natureza', 'Descrição', 'Valor', 'Departamento', 'Status',
                 'Observação', 'ID', 'Criado_por', 'Criado_em', 'Alterado_por', 'Alterado_em'];
const CT_CAMPOS = ['numMes', 'mes', 'ano', 'data', 'bandeira', 'cartao', 'natureza', 'descricao', 'valor', 'depto', 'status',
                   'obs', 'id', 'criadoPor', 'criadoEm', 'alteradoPor', 'alteradoEm'];
const CT_MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const CT_STATUS = ['Pendente', 'Validado', 'Estornado'];
const CT_MARCA_DATA = '\u0001D:';
const CT_EDITAVEIS = ['data', 'bandeira', 'cartao', 'natureza', 'descricao', 'valor', 'depto', 'status', 'obs'];
const CT_ROTULO = { data: 'Data', bandeira: 'Bandeira', cartao: 'Cartão', natureza: 'Natureza', descricao: 'Descrição',
                    valor: 'Valor', depto: 'Departamento', status: 'Status', obs: 'Observação' };

/* ----------------------------- permissões ------------------------------ */

function ctPodeEditar_(email) {
  email = String(email || '').toLowerCase();
  return !!email && temAcesso_(email, 'cartoes') && (typeof EDITORES_CARTOES !== 'undefined') &&
    EDITORES_CARTOES.map(function (e) { return String(e).toLowerCase(); }).indexOf(email) >= 0;
}
function ctExigirEditor_() {
  const email = usuarioAtual_();
  if (!ctPodeEditar_(email)) throw new Error('Seu usuário não tem permissão para alterar os lançamentos dos cartões.');
  return email;
}

/* ------------------------------ utilidades ----------------------------- */

function ctAgora_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss.SSS"); }
function ctTexto_(v, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}
function ctChave_(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
function ctDataIso_(v) {          // '\u0001D:2026-10-26T00:00:00' | '2026-10-26' -> '2026-10-26'
  const s = String(v == null ? '' : v).replace(CT_MARCA_DATA, '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}
function ctNum_(v) {
  if (typeof v === 'number') return v;
  let s = String(v == null ? '' : v).replace(/[R$\s]/g, '');
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  return s === '' ? NaN : Number(s);
}

/** Linha do JSON (qualquer ordem de colunas, com ou sem as colunas novas) -> objeto. */
function ctLinhaParaObj_(cab, l) {
  const idx = {};
  cab.forEach(function (c, i) { idx[ctChave_(c)] = i; });
  const o = {};
  CT_COLS.forEach(function (c, k) {
    const i = idx[ctChave_(c)];
    o[CT_CAMPOS[k]] = i === undefined ? '' : (l[i] == null ? '' : l[i]);
  });
  o.data = ctDataIso_(o.data);
  o.valor = Math.round(ctNum_(o.valor) * 100) / 100;
  o.cartao = String(o.cartao);
  return o;
}
function ctObjParaLinha_(o) {
  const d = o.data;
  const mes = +d.slice(5, 7);
  const r = Object.assign({}, o, { numMes: mes, mes: CT_MESES[mes - 1], ano: +d.slice(0, 4), data: CT_MARCA_DATA + d + 'T00:00:00' });
  return CT_CAMPOS.map(function (k) { return r[k] === undefined ? '' : r[k]; });
}

/* ------------------------------ leitura -------------------------------- */

function ctPasta_() { return pastaDados_('cartoes'); }   // confere acesso ao dashboard

function ctLerBase_(pasta) {
  const f = maisRecente_(pasta, CT_ARQ);
  if (!f) throw new Error('Arquivo de dados não encontrado: ' + CT_ARQ);
  const j = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
  const abas = j.abas || {};
  const nomeAba = abas[CT_ABA] ? CT_ABA : Object.keys(abas)[0];
  const linhas = (nomeAba && abas[nomeAba]) || [[]];
  const cab = linhas[0] || [];
  const regs = linhas.slice(1).filter(function (l) { return l && l.length; }).map(function (l) { return ctLinhaParaObj_(cab, l); });
  const temId = cab.some(function (c) { return ctChave_(c) === 'id'; });
  return { arquivo: f, json: j, regs: regs, temId: temId && regs.every(function (r) { return r.id; }), meta: j.meta || {} };
}

function ctLerHist_(pasta) {
  const f = maisRecente_(pasta, CT_HIST);
  if (!f) return { arquivo: null, itens: [] };
  const j = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
  return { arquivo: f, itens: j.itens || [] };
}

/* ------------------------------ gravação ------------------------------- */

function ctGravar_(pasta, base, hist, novosHist) {
  // geradoEm precisa mudar a cada gravação (é a chave de cache do servidor e do navegador)
  let gerado = ctAgora_();
  for (let t = 0; t < 200 && base.meta.atualizadoEm && gerado <= base.meta.atualizadoEm; t++) { Utilities.sleep(5); gerado = ctAgora_(); }
  const agora = gerado;
  const abas = {};
  abas[CT_ABA] = [CT_COLS.slice()].concat(base.regs.map(ctObjParaLinha_));
  const meta = { origem: 'portal', versao: 1, proxId: base.meta.proxId || 1, atualizadoEm: gerado, atualizadoPor: usuarioAtual_() };
  base.regs.forEach(function (r) { const n = +String(r.id).replace(/\D/g, ''); if (n >= meta.proxId) meta.proxId = n + 1; });
  base.arquivo.setContent(JSON.stringify({ abas: abas, meta: meta }));

  if (novosHist && novosHist.length) {
    let n = hist.itens.reduce(function (m, h) { return Math.max(m, h.n || 0); }, 0);
    novosHist.forEach(function (h) { h.n = ++n; h.em = h.em || agora; h.por = h.por || usuarioAtual_(); hist.itens.push(h); });
    const texto = JSON.stringify({ itens: hist.itens });
    if (hist.arquivo) hist.arquivo.setContent(texto);
    else hist.arquivo = pasta.createFile(CT_HIST, texto, 'application/json');
  }

  const manifesto = { geradoEm: gerado, origem: 'portal',
    arquivos: [{ arquivo: CT_ARQ, relPath: CT_ARQ, mtime: Math.floor(Date.now() / 1000), linhas: base.regs.length + 1 }] };
  const fm = maisRecente_(pasta, 'manifest.json');
  if (fm) fm.setContent(JSON.stringify(manifesto)); else pasta.createFile('manifest.json', JSON.stringify(manifesto), 'application/json');

  // aquece o cache do servidor: a próxima leitura do dashboard não precisa ir ao Drive
  const dados = {}; dados[CT_ARQ] = abas;
  cacheGravar_('portal2:cartoes:' + gerado, dados);
  base.meta = meta;
  return gerado;
}

/** Na 1ª vez: dá ID (CRT-00001...) às linhas vindas da planilha e guarda uma cópia da base original. */
function ctMigrar_(pasta, base, hist, email) {
  if (base.temId) return false;
  const pastaArq = pasta.getFoldersByName('arquivo').hasNext() ? pasta.getFoldersByName('arquivo').next() : pasta.createFolder('arquivo');
  pastaArq.createFile('base_de_dados_planilha_' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmm') + '.json',
    base.arquivo.getBlob().getDataAsString('UTF-8'), 'application/json');
  const agora = ctAgora_();
  let prox = base.meta.proxId || 1;
  base.regs.forEach(function (r) {
    if (!r.id) r.id = 'CRT-' + ('0000' + prox++).slice(-5);
    r.criadoPor = r.criadoPor || 'planilha'; r.criadoEm = r.criadoEm || agora;
    r.alteradoPor = r.alteradoPor || ''; r.alteradoEm = r.alteradoEm || '';
    r.status = ctPadronizarStatus_(r.status);
  });
  base.meta.proxId = prox;
  ctGravar_(pasta, base, hist, [{ acao: 'migracao', por: email, motivo: 'Importação da planilha base_de_dados.xlsx (' + base.regs.length + ' lançamentos)' }]);
  return true;
}

function ctPadronizarStatus_(s) {
  const k = ctChave_(s);
  for (let i = 0; i < CT_STATUS.length; i++) if (ctChave_(CT_STATUS[i]) === k) return CT_STATUS[i];
  return ctTexto_(s, 30) || 'Pendente';
}

function ctComLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Outra gravação está em andamento. Tente de novo em alguns segundos.');
  try { return fn(); } finally { lock.releaseLock(); }
}

function ctVersao_(r) { return r.alteradoEm || r.criadoEm || ''; }

/** Valida e padroniza o que veio do formulário. Usa a grafia já existente na base (sem acento/maiúsculas). */
function ctValidar_(entrada, regs) {
  const e = entrada || {};
  const erros = [];
  const o = {};
  o.data = ctDataIso_(e.data);
  if (!o.data) erros.push('Data inválida.');
  else {
    const d = new Date(o.data + 'T12:00:00'), ano = d.getFullYear(), hoje = new Date();
    if (isNaN(d) || +o.data.slice(5, 7) !== d.getMonth() + 1) erros.push('Data inválida.');
    else if (ano < 2020 || ano > hoje.getFullYear() + 1) erros.push('Ano da data fora do intervalo permitido (2020 a ' + (hoje.getFullYear() + 1) + ').');
  }
  o.cartao = String(e.cartao == null ? '' : e.cartao).replace(/\D/g, '');
  if (!/^\d{4}$/.test(o.cartao)) erros.push('Cartão: informe os 4 últimos dígitos.');
  o.valor = Math.round(ctNum_(e.valor) * 100) / 100;
  if (!isFinite(o.valor) || o.valor === 0) erros.push('Valor inválido (use negativo para estorno/crédito).');
  else if (Math.abs(o.valor) > 10000000) erros.push('Valor muito alto: confira.');

  const canon = {};
  ['bandeira', 'natureza', 'descricao', 'depto'].forEach(function (k) {
    canon[k] = {};
    regs.forEach(function (r) { if (r[k]) canon[k][ctChave_(r[k])] = canon[k][ctChave_(r[k])] || String(r[k]); });
  });
  [['bandeira', 40], ['natureza', 80], ['descricao', 160], ['depto', 80]].forEach(function (p) {
    const k = p[0], v = ctTexto_(e[k], p[1]);
    if (!v) erros.push(CT_ROTULO[k === 'depto' ? 'depto' : k] + ' é obrigatório.');
    o[k] = canon[k][ctChave_(v)] || v;
  });
  o.status = ctPadronizarStatus_(e.status || 'Pendente');
  if (CT_STATUS.indexOf(o.status) < 0) erros.push('Status inválido: use Pendente, Validado ou Estornado.');
  o.obs = String(e.obs == null ? '' : e.obs).replace(/\r\n?/g, '\n').trim().slice(0, 1000);
  if (erros.length) throw new Error(erros.join(' '));
  return o;
}

function ctDiferencas_(antes, depois) {
  return CT_EDITAVEIS.filter(function (k) { return String(antes[k]) !== String(depois[k]); });
}

function ctPublico_(r) {
  const o = {};
  CT_CAMPOS.forEach(function (k) { o[k] = r[k]; });
  return o;
}

/* --------------------------------- API --------------------------------- */

/** Chamado ao abrir o dashboard. Faz a migração (só editor) e diz se o usuário pode editar. */
function api_cartoes_info() {
  const email = usuarioAtual_();
  const pode = ctPodeEditar_(email);
  const pasta = ctPasta_();
  let migrou = false;
  if (pode) {
    migrou = ctComLock_(function () {
      const base = ctLerBase_(pasta);
      return ctMigrar_(pasta, base, ctLerHist_(pasta), email);
    });
  }
  return { podeEditar: pode, email: email, migrou: migrou, status: CT_STATUS.slice() };
}

/**
 * Inclui (entrada.id vazio) ou altera um lançamento.
 * versao: Alterado_em/Criado_em que o navegador tinha (alteração). opcoes.confirmarDuplicado: grava mesmo se houver igual.
 * Devolve {ok, geradoEm, registro} ou {ok:false, aviso:'duplicado', iguais:[...]} (só na inclusão).
 */
function api_cartoes_salvar(entrada, versao, opcoes) {
  const email = ctExigirEditor_();
  opcoes = opcoes || {};
  const pasta = ctPasta_();
  return ctComLock_(function () {
    const base = ctLerBase_(pasta), hist = ctLerHist_(pasta);
    ctMigrar_(pasta, base, hist, email);
    const o = ctValidar_(entrada, base.regs);
    const agora = ctAgora_();
    const id = String((entrada && entrada.id) || '');

    if (!id) {
      const iguais = base.regs.filter(function (r) {
        return r.data === o.data && r.cartao === o.cartao && r.valor === o.valor && ctChave_(r.descricao) === ctChave_(o.descricao);
      });
      if (iguais.length && !opcoes.confirmarDuplicado) return { ok: false, aviso: 'duplicado', iguais: iguais.map(ctPublico_) };
      const n = base.meta.proxId || 1;
      const novo = Object.assign(o, { id: 'CRT-' + ('0000' + n).slice(-5), criadoPor: email, criadoEm: agora, alteradoPor: '', alteradoEm: '' });
      base.meta.proxId = n + 1;
      base.regs.push(novo);
      const gerado = ctGravar_(pasta, base, hist, [{ acao: 'incluir', id: novo.id, depois: ctPublico_(novo), em: agora, por: email }]);
      return { ok: true, geradoEm: gerado, registro: ctPublico_(novo) };
    }

    const i = base.regs.findIndex(function (r) { return r.id === id; });
    if (i < 0) throw new Error('Lançamento ' + id + ' não encontrado (pode ter sido excluído por outra pessoa). Atualize a página.');
    const atual = base.regs[i];
    if (versao !== undefined && versao !== null && String(versao) !== ctVersao_(atual)) {
      throw new Error('Este lançamento foi alterado por ' + (atual.alteradoPor || atual.criadoPor) + ' depois que você abriu a tela. Atualize e refaça a alteração.');
    }
    const novo = Object.assign({}, atual, o, { alteradoPor: email, alteradoEm: agora });
    const mud = ctDiferencas_(atual, novo);
    if (!mud.length) return { ok: true, semMudanca: true, geradoEm: base.meta.atualizadoEm || '', registro: ctPublico_(atual) };
    base.regs[i] = novo;
    const gerado = ctGravar_(pasta, base, hist, [{ acao: 'alterar', id: id, campos: mud, antes: ctPublico_(atual), depois: ctPublico_(novo),
      motivo: ctTexto_(opcoes.motivo, 300), em: agora, por: email }]);
    return { ok: true, geradoEm: gerado, registro: ctPublico_(novo) };
  });
}

/** Exclui um lançamento: sai da base e fica no histórico (pode ser restaurado). Motivo obrigatório. */
function api_cartoes_excluir(id, versao, motivo) {
  const email = ctExigirEditor_();
  motivo = ctTexto_(motivo, 300);
  if (motivo.length < 5) throw new Error('Informe o motivo da exclusão (mínimo 5 caracteres).');
  const pasta = ctPasta_();
  return ctComLock_(function () {
    const base = ctLerBase_(pasta), hist = ctLerHist_(pasta);
    ctMigrar_(pasta, base, hist, email);
    const i = base.regs.findIndex(function (r) { return r.id === String(id); });
    if (i < 0) throw new Error('Lançamento ' + id + ' não encontrado (pode já ter sido excluído). Atualize a página.');
    const atual = base.regs[i];
    if (versao !== undefined && versao !== null && String(versao) !== ctVersao_(atual)) {
      throw new Error('Este lançamento foi alterado por ' + (atual.alteradoPor || atual.criadoPor) + ' depois que você abriu a tela. Atualize e confira antes de excluir.');
    }
    base.regs.splice(i, 1);
    const gerado = ctGravar_(pasta, base, hist, [{ acao: 'excluir', id: atual.id, antes: ctPublico_(atual), motivo: motivo, por: email }]);
    return { ok: true, geradoEm: gerado, id: atual.id };
  });
}

/** Restaura um lançamento excluído, pelo nº da entrada de exclusão no histórico. */
function api_cartoes_restaurar(n) {
  const email = ctExigirEditor_();
  const pasta = ctPasta_();
  return ctComLock_(function () {
    const base = ctLerBase_(pasta), hist = ctLerHist_(pasta);
    ctMigrar_(pasta, base, hist, email);
    const h = hist.itens.find(function (x) { return x.n === +n; });
    if (!h || h.acao !== 'excluir' || !h.antes) throw new Error('Exclusão nº ' + n + ' não encontrada no histórico.');
    if (h.restauradoEm) throw new Error('Este lançamento já foi restaurado em ' + h.restauradoEm.slice(0, 16).replace('T', ' ') + '.');
    if (base.regs.some(function (r) { return r.id === h.antes.id; })) throw new Error('O lançamento ' + h.antes.id + ' já está na base.');
    const agora = ctAgora_();
    const reg = Object.assign({}, h.antes, { alteradoPor: email, alteradoEm: agora });
    base.regs.push(reg);
    h.restauradoEm = agora; h.restauradoPor = email;
    const gerado = ctGravar_(pasta, base, hist, [{ acao: 'restaurar', id: reg.id, depois: ctPublico_(reg), motivo: 'Restaurado da exclusão nº ' + h.n, em: agora, por: email }]);
    return { ok: true, geradoEm: gerado, registro: ctPublico_(reg) };
  });
}

/** Histórico (mais recente primeiro). id opcional = só daquele lançamento. Consulta: qualquer usuário do dashboard. */
function api_cartoes_historico(id, limite) {
  const pasta = ctPasta_();
  const itens = ctLerHist_(pasta).itens.filter(function (h) { return !id || h.id === id; });
  return itens.slice(-(limite || 300)).reverse();
}
