// ============================================================
//  ARENA LAGO AZUL - Servidor dedicado 24/7 (Andrade Games)
// ------------------------------------------------------------
//  Backend de verdade do jogo, em Node.js usando SOMENTE os
//  módulos nativos (http, crypto, fs, path). Não precisa de
//  "npm install" de nada: é só rodar "node servidor.js" ou o
//  arquivo ArenaLagoAzulServidor.exe no Windows.
//
//  O que este servidor faz:
//   - Cadastro e login com nick + senha (senha guardada só
//     como hash forte scrypt, nunca em texto puro) NO SERVIDOR:
//     a mesma conta entra no PC e no celular
//   - ID numérico fixo de 8 dígitos para cada conta (conta local
//     antiga migra preservando o ID e todo o progresso)
//   - Perfil completo no banco do servidor: amigos, missões,
//     troféus, inventário/equipados, ranking e visual
//   - Amigos por ID com PEDIDO + ACEITE: adicionar manda o pedido,
//     a outra pessoa aceita ou recusa; só depois os dois se veem
//     na lista (online/offline) e podem chamar pro lobby. Amizade
//     é sempre dos dois lados, guardada aqui no servidor. Amigo que
//     ainda não migrou fica "aguardando cadastro" e recebe o pedido
//     ao entrar. Lista antiga vira pedido pendente, nunca some.
//   - Progresso NUNCA regride (1.6.0): perfil/ranking são mesclados
//     com o maior valor vencendo; aparelho vazio não apaga missões,
//     troféus, rank nem amigos. Rank antigo do mesmo nick sob outro
//     ID é recuperado pra conta atual ao logar/sincronizar.
//   - Login salvo: token de sessão de 180 dias que renova ao usar;
//     abrir já logado, sem senha toda vez (senha só como hash).
//   - Presença online (bolinha verde) em tempo real
//   - Convite direto para a sala (amigo online recebe na hora;
//     amigo offline recebe ao abrir o jogo, válido por 15 min)
//   - Salas com código de 5 letras e retransmissão (relay) das
//     mensagens da partida entre os jogadores via WebSocket.
//   - A SALA vive no servidor: ele guarda o último lobby e o
//     último snapshot de cada sala, os membros e a fila de
//     partida. Se o anfitrião sair ou cair, o servidor elege o
//     próximo jogador e manda host-migrate com o estado guardado;
//     quem assume continua a partida e ninguém cai. A simulação
//     (bots/dano) roda em quem está anfitrião no momento e migra
//     junto, sem depender do aparelho de quem criou a sala.
//   - Log claro na janela preta de quem entrou/saiu do jogo
//     (nick + ID) com o total de jogadores online, e página de
//     status com total online + lista de jogadores registrados
//     (só nick e ID, nunca senha/hash).
//   - Serve /versao.json e os arquivos da pasta "public"
//     (o jogo em HTML) para o sistema de atualização.
//   - Protocolo do jogo atual (1.18.0): canais WebSocket de
//     sala/presença/convite (hello-net/subscribe/publish com
//     retain), sincronização de conta local (/api/account),
//     ranking/liga (/api/rank) e resgate de código com
//     contagem global (/api/redeem, 1 por conta no mundo todo).
//   - ATUALIZAÇÃO AUTOMÁTICA: ao ligar e a cada 1 hora.
//     Sem atualização, NÃO reinicia: segue rodando direto.
//     Só reinicia sozinho quando há atualização nova, para
//     aplicar tudo automaticamente, sem esperar clique/tecla.
//   - VIGIA (supervisor): um processo pai religa o servidor
//     sozinho se ele cair, fechar ou sair para atualizar.
//     Nenhuma janela fica esperando "pressione uma tecla".
//     Conferência original: ao ligar e a cada 1 hora,
//     confere o servidor-versao.json do repositório público
//     kinhos91-bit/arena-lago-azul. Se houver servidor.js novo,
//     baixa, valida a sintaxe, faz backup do antigo em
//     dados/backups, troca o arquivo e reinicia sozinho,
//     mantendo dados/banco.json. Se a versão nova falhar ao
//     ligar, volta sozinho para o backup. Também atualiza
//     public/arena-lago-azul.html e public/versao.json quando
//     o jogo muda no repositório. O .exe carrega o servidor.js
//     que fica ao lado dele (o código embutido no .exe é só a
//     reserva), por isso atualizar não exige trocar o .exe.
//
//  Configuração por variáveis de ambiente:
//   PORT           porta do servidor (padrão 8080)
//   HOST           endereço de escuta (padrão 0.0.0.0 = todos)
//   ARENA_DADOS    pasta dos dados (padrão ./dados)
//   ARENA_PUBLIC   pasta dos arquivos públicos (padrão ./public)
//   ARENA_ATUALIZAR=0            desliga a atualização automática
//   ARENA_ATUALIZACAO_URL        endereço do servidor-versao.json
//   ARENA_ATUALIZACAO_INTERVALO_MS  intervalo entre conferências
// ============================================================

'use strict';

// ============================================================
//  Lançador + proteção da atualização automática
// ------------------------------------------------------------
//  Rodando pelo .exe: carrega o servidor.js que fica AO LADO do
//  .exe, para a atualização automática conseguir trocar o
//  código sem trocar o .exe. Se esse arquivo não existir ou
//  der erro ao carregar, usa o código embutido no .exe.
//  Depois de uma atualização, fica um marcador em
//  dados/atualizacao-pendente.json: se o servidor novo não
//  conseguir ligar em 2 tentativas, o backup volta sozinho.
//  Quando liga de verdade, o marcador é apagado (confirmado).
// ============================================================
const __arenaExternoCarregado = (function lancador() {
  const fsL = require('fs');
  const pathL = require('path');
  const exeNome = pathL.basename(process.execPath).toLowerCase();
  const ehExe = exeNome !== 'node' && exeNome !== 'node.exe';
  const pastaBaseL = ehExe ? pathL.dirname(process.execPath) : process.cwd();
  const pastaDadosL = process.env.ARENA_DADOS || pathL.join(pastaBaseL, 'dados');
  const arquivoServidorL = process.env.ARENA_SERVIDOR_ARQUIVO ||
    (ehExe ? pathL.join(pastaBaseL, 'servidor.js') : __filename);
  const marcadorL = pathL.join(pastaDadosL, 'atualizacao-pendente.json');

  function lerMarcador() {
    try { return JSON.parse(fsL.readFileSync(marcadorL, 'utf8')); } catch (e) { return null; }
  }
  function restaurarBackup(marcador) {
    if (!marcador || !marcador.backup || !fsL.existsSync(marcador.backup)) return false;
    try {
      fsL.copyFileSync(marcador.backup, arquivoServidorL);
      fsL.unlinkSync(marcadorL);
      console.log('[atualização] Versão nova falhou; backup restaurado:', marcador.backup);
      return true;
    } catch (e) { return false; }
  }
  function carregarExterno() {
    const codigo = fsL.readFileSync(arquivoServidorL, 'utf8');
    const modulo = { exports: {} };
    const funcao = new Function('exports', 'require', 'module', '__filename', '__dirname', codigo);
    funcao(modulo.exports, require('module').createRequire(arquivoServidorL),
      modulo, arquivoServidorL, pathL.dirname(arquivoServidorL));
  }

  // Contagem de tentativas da versão recém-atualizada (uma por
  // ligação). Só conta no código que vai rodar de verdade: no
  // .exe quem conta é o servidor.js externo ao ser carregado.
  if (!ehExe || process.env.ARENA_EXTERNO_CARREGADO) {
    const marcador = lerMarcador();
    if (marcador) {
      marcador.tentativas = (marcador.tentativas || 0) + 1;
      if (marcador.tentativas > 2 && restaurarBackup(marcador)) {
        if (!ehExe) {
          // Rodando via "node servidor.js": religa já no backup.
          const filho = require('child_process').spawn(
            process.execPath, [arquivoServidorL],
            { detached: true, stdio: 'inherit', env: process.env });
          filho.unref();
          process.exit(0);
        }
        // No .exe, quem chamou foi o lançador: ele recarrega o
        // arquivo restaurado quando este código der erro abaixo.
        throw new Error('atualização revertida para o backup');
      }
      try {
        fsL.mkdirSync(pastaDadosL, { recursive: true });
        fsL.writeFileSync(marcadorL, JSON.stringify(marcador, null, 2));
      } catch (e) { /* marcador é proteção extra, não trava o servidor */ }
    }
    return false;
  }

  // .exe sem o arquivo externo ainda: roda o código embutido.
  if (!fsL.existsSync(arquivoServidorL)) return false;
  process.env.ARENA_EXTERNO_CARREGADO = '1';
  try {
    carregarExterno();
  } catch (e) {
    console.log('[atualização] Erro ao carregar o servidor.js externo:', e.message);
    const marcador = lerMarcador();
    if (restaurarBackup(marcador)) {
      try {
        carregarExterno();
        return true; // backup no ar; embutido não roda
      } catch (e2) {
        console.log('[atualização] Backup também falhou:', e2.message);
      }
    }
    console.log('[atualização] Usando o código embutido no .exe.');
    return false; // segue para o código embutido abaixo
  }
  return true; // externo carregado: o embutido não roda
})();
if (__arenaExternoCarregado) return; // externo no ar: embutido não roda

// ============================================================
//  Vigia (supervisor): nunca fica travado esperando clique
// ------------------------------------------------------------
//  O primeiro processo vira vigia e roda o servidor num filho.
//  - Filho caiu/fechou/erro: o vigia religa sozinho (com uma
//    espera curta que cresce se cair toda hora, para não
//    girar em loop apertado).
//  - Atualização nova: o filho sai com código 42 e o vigia
//    religa na hora, já com o código novo. Sem atualização,
//    ninguém reinicia: o servidor segue rodando direto.
//  - Para parar de verdade: crie o arquivo dados/parar.txt
//    ou feche a janela / pare a tarefa agendada.
//  ARENA_SEM_SUPERVISOR=1 desliga o vigia (testes).
// ============================================================
if (process.env.ARENA_SUPERVISOR !== 'filho' &&
    process.env.ARENA_SEM_SUPERVISOR !== '1') {
  const fsV = require('fs');
  const pathV = require('path');
  const { spawn: spawnV } = require('child_process');
  const exeNomeV = pathV.basename(process.execPath).toLowerCase();
  const ehExeV = exeNomeV !== 'node' && exeNomeV !== 'node.exe';
  const pastaBaseV = ehExeV ? pathV.dirname(process.execPath) : process.cwd();
  const pastaDadosV = process.env.ARENA_DADOS || pathV.join(pastaBaseV, 'dados');
  const arquivoPararV = pathV.join(pastaDadosV, 'parar.txt');
  try { fsV.mkdirSync(pastaDadosV, { recursive: true }); } catch (e) {}
  try { fsV.unlinkSync(arquivoPararV); } catch (e) {} // ligação nova limpa parada antiga
  let filhoV = null;
  let encerrandoV = false;
  let quedasSeguidasV = 0;
  function ligarFilhoV() {
    if (encerrandoV) return;
    const ambienteV = { ...process.env, ARENA_SUPERVISOR: 'filho' };
    delete ambienteV.ARENA_EXTERNO_CARREGADO; // filho decide o código de novo
    const argsV = ehExeV ? [] : [__filename];
    const nasceuV = Date.now();
    try {
      filhoV = spawnV(process.execPath, argsV, {
        stdio: 'inherit', cwd: pastaBaseV, env: ambienteV, windowsHide: false
      });
    } catch (e) {
      console.log('[vigia] Erro ao ligar o servidor:', e.message);
      setTimeout(ligarFilhoV, 5000);
      return;
    }
    filhoV.on('exit', (codigo, sinal) => {
      filhoV = null;
      if (encerrandoV) { process.exit(0); return; }
      if (fsV.existsSync(arquivoPararV)) {
        console.log('[vigia] Arquivo dados/parar.txt encontrado: não religo.');
        process.exit(0);
        return;
      }
      const viveuMs = Date.now() - nasceuV;
      if (viveuMs > 60000) quedasSeguidasV = 0; else quedasSeguidasV++;
      // Código 42 = saiu para aplicar atualização: religa já.
      const espera = codigo === 42 ? 500
        : Math.min(30000, 2000 * Math.pow(2, Math.min(quedasSeguidasV - 1, 4)));
      console.log('[vigia] Servidor saiu (código ' + codigo +
        (sinal ? ', sinal ' + sinal : '') + '). Religando sozinho em ' +
        Math.round(espera / 1000) + 's, sem esperar clique...');
      setTimeout(ligarFilhoV, espera);
    });
    filhoV.on('error', e => console.log('[vigia] Erro no processo do servidor:', e.message));
  }
  for (const sinalV of ['SIGINT', 'SIGTERM']) {
    process.on(sinalV, () => {
      encerrandoV = true;
      try { if (filhoV) filhoV.kill(sinalV); } catch (e) {}
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
  console.log('[vigia] Ligado: se o servidor cair ou atualizar, religa sozinho.');
  ligarFilhoV();
  return; // o vigia não roda o servidor; quem roda é o filho
}

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

// ---------------- Configuração ----------------
const PORTA = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
// Quando roda como .exe, a pasta de trabalho pode variar; por isso,
// se ARENA_DADOS não for definido, usamos a pasta do próprio programa
// quando ele não é o "node" comum, senão a pasta atual.
function pastaBase() {
  const exe = path.basename(process.execPath).toLowerCase();
  if (exe !== 'node' && exe !== 'node.exe') return path.dirname(process.execPath);
  return process.cwd();
}
const PASTA_DADOS = process.env.ARENA_DADOS || path.join(pastaBase(), 'dados');
const PASTA_PUBLIC = process.env.ARENA_PUBLIC || path.join(pastaBase(), 'public');
const ARQUIVO_BANCO = path.join(PASTA_DADOS, 'banco.json');
const ARQUIVO_LOG = path.join(PASTA_DADOS, 'servidor.log');
const VALIDADE_SESSAO_MS = 180 * 24 * 60 * 60 * 1000; // 180 dias (login salvo; renova ao usar)
const VALIDADE_CONVITE_MS = 15 * 60 * 1000;          // 15 minutos
const MAX_CORPO = 64 * 1024;                        // 64 KB por requisição
const MAX_MENSAGEM_WS = 256 * 1024;                 // 256 KB por mensagem

// ---------------- Atualização automática ----------------
const VERSAO_SERVIDOR = '1.6.2';
const BUILD_SERVIDOR = 9;
const REPO_RAW = 'https://raw.githubusercontent.com/kinhos91-bit/arena-lago-azul/main';
const URL_VERSAO_SERVIDOR = process.env.ARENA_ATUALIZACAO_URL ||
  (REPO_RAW + '/servidor-versao.json');
const ATUALIZACAO_LIGADA = process.env.ARENA_ATUALIZAR !== '0';
const INTERVALO_ATUALIZACAO_MS = parseInt(
  process.env.ARENA_ATUALIZACAO_INTERVALO_MS || String(60 * 60 * 1000), 10);
const ESPERA_PRIMEIRA_CONFERENCIA_MS = parseInt(
  process.env.ARENA_ATUALIZACAO_ESPERA_MS || '5000', 10);
function ehExecutavel() {
  const exe = path.basename(process.execPath).toLowerCase();
  return exe !== 'node' && exe !== 'node.exe';
}
const ARQUIVO_SERVIDOR = process.env.ARENA_SERVIDOR_ARQUIVO ||
  (ehExecutavel() ? path.join(pastaBase(), 'servidor.js') : __filename);
const ARQUIVO_MARCADOR_ATUALIZACAO =
  path.join(PASTA_DADOS, 'atualizacao-pendente.json');

fs.mkdirSync(PASTA_DADOS, { recursive: true });
fs.mkdirSync(PASTA_PUBLIC, { recursive: true });

// ---------------- Logs ----------------
function log(...partes) {
  const linha = `[${new Date().toISOString()}] ${partes.join(' ')}`;
  console.log(linha);
  try { fs.appendFileSync(ARQUIVO_LOG, linha + '\n'); } catch (e) { /* log é opcional */ }
}

// ---------------- Banco de dados (arquivo JSON) ----------------
// Estrutura: { contas: [...], sessoes: [...] }
// Escrita segura: grava em arquivo temporário e renomeia por cima,
// assim uma queda de energia no meio não corrompe o banco.
let banco = { contas: [], sessoes: [], resgates: [], ranking: {}, contasCliente: {} };
if (fs.existsSync(ARQUIVO_BANCO)) {
  try {
    banco = JSON.parse(fs.readFileSync(ARQUIVO_BANCO, 'utf8'));
    if (!Array.isArray(banco.contas)) banco.contas = [];
    if (!Array.isArray(banco.sessoes)) banco.sessoes = [];
    if (!Array.isArray(banco.resgates)) banco.resgates = [];
    if (!banco.ranking || typeof banco.ranking !== 'object') banco.ranking = {};
    if (!banco.contasCliente || typeof banco.contasCliente !== 'object') banco.contasCliente = {};
  } catch (e) {
    log('ERRO ao ler o banco, começando vazio. Guarde uma cópia do arquivo:', e.message);
    try { fs.renameSync(ARQUIVO_BANCO, ARQUIVO_BANCO + '.corrompido-' + Date.now()); } catch (_) {}
    banco = { contas: [], sessoes: [], resgates: [], ranking: {}, contasCliente: {} };
  }
}
let salvamentoAgendado = null;
function salvarBanco() {
  if (salvamentoAgendado) return;
  salvamentoAgendado = setTimeout(() => {
    salvamentoAgendado = null;
    const tmp = ARQUIVO_BANCO + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(banco, null, 2));
      fs.renameSync(tmp, ARQUIVO_BANCO);
    } catch (e) { log('ERRO ao salvar o banco:', e.message); }
  }, 200);
}
function salvarBancoAgora() {
  if (salvamentoAgendado) { clearTimeout(salvamentoAgendado); salvamentoAgendado = null; }
  const tmp = ARQUIVO_BANCO + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(banco, null, 2));
  fs.renameSync(tmp, ARQUIVO_BANCO);
}

// ---------------- Senhas e sessões ----------------
// scrypt: hash forte próprio para senha, com sal aleatório por conta.
function hashSenha(senha, sal) {
  return crypto.scryptSync(senha, sal, 64).toString('hex');
}
function conferirSenha(senha, conta) {
  const calculado = Buffer.from(hashSenha(senha, conta.sal), 'hex');
  const guardado = Buffer.from(conta.hash, 'hex');
  return calculado.length === guardado.length && crypto.timingSafeEqual(calculado, guardado);
}
function criarSessao(contaId) {
  const token = crypto.randomBytes(32).toString('hex');
  // Guardamos só o hash do token: se o banco vazar, ninguém entra com ele.
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  banco.sessoes.push({ tokenHash, contaId, expira: Date.now() + VALIDADE_SESSAO_MS });
  salvarBanco();
  return token;
}
function contaDaSessao(token) {
  if (!token || typeof token !== 'string') return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessao = banco.sessoes.find(s => s.tokenHash === tokenHash && s.expira > Date.now());
  if (!sessao) return null;
  // Login salvo: usar o jogo renova a sessão (token, nunca a senha),
  // então abrir já logado não pede senha toda vez. Só SAIR ou o
  // token expirar de verdade (180 dias sem abrir) pede login de novo.
  if (sessao.expira - Date.now() < VALIDADE_SESSAO_MS / 2) {
    sessao.expira = Date.now() + VALIDADE_SESSAO_MS;
    salvarBanco();
  }
  return banco.contas.find(c => c.id === sessao.contaId) || null;
}

// ---------------- Contas e amigos ----------------
function gerarId() {
  let id;
  do { id = String(crypto.randomInt(10000000, 100000000)); } // 8 dígitos
  while (banco.contas.some(c => c.id === id));
  return id;
}
function contaPorId(id) { return banco.contas.find(c => c.id === String(id)) || null; }
function contaPorNick(nick) {
  const alvo = String(nick || '').trim().toLowerCase();
  return banco.contas.find(c => c.nick.toLowerCase() === alvo) || null;
}
function perfilPublico(conta) { return { id: conta.id, nick: conta.nick }; }
// Perfil completo do jogador guardado NO SERVIDOR (amigos detalhados,
// visual, missões/troféus/inventário/ranking): é o que faz a mesma
// conta valer no PC e no celular sem perder progresso.
function perfilLimpo(perfil) {
  if (!perfil || typeof perfil !== 'object') return null;
  try {
    const texto = JSON.stringify(perfil);
    if (texto.length > 300000) return null;
    const copia = JSON.parse(texto);
    if (!Array.isArray(copia.friends)) copia.friends = [];
    copia.friends = copia.friends.filter(f =>
      f && /^\d{8}$/.test(String(f.id || ''))).slice(0, 200)
      .map(f => ({ id: String(f.id),
        nick: String(f.nick || '').slice(0, 32),
        rankPts: Math.max(0, Math.min(1000000, Math.floor(+f.rankPts) || 0)) }));
    if (!copia.missions || typeof copia.missions !== 'object')
      copia.missions = null;
    return copia;
  } catch (e) { return null; }
}
// ---- Mescla de perfil: maior progresso vence, nunca regride ----
// Um aparelho com perfil vazio/novo NÃO apaga o progresso guardado:
// missões (progress/claimed/redeemed), troféus, rank (pts/vitórias/
// derrotas/best), amigos (união por ID) e equip/visual (só se não
// vazio) são mesclados campo a campo com o que já está no servidor.
function numeroSeguro(v) { return Math.max(0, Math.floor(+v) || 0); }
function objetoSeguro(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function mesclarMapaMaximo(antigo, novo) {
  const saida = {};
  for (const fonte of [objetoSeguro(antigo), objetoSeguro(novo)]) {
    for (const chave of Object.keys(fonte)) {
      saida[chave] = Math.max(numeroSeguro(saida[chave]), numeroSeguro(fonte[chave]));
    }
  }
  return saida;
}
function mesclarMissoes(antiga, nova) {
  if (!antiga && !nova) return null;
  const a = objetoSeguro(antiga), b = objetoSeguro(nova);
  const rankA = objetoSeguro(a.rank), rankB = objetoSeguro(b.rank);
  const ptsA = numeroSeguro(rankA.pts), ptsB = numeroSeguro(rankB.pts);
  const equipA = objetoSeguro(a.equip), equipB = objetoSeguro(b.equip);
  const equip = {};
  for (const campo of ['pet', 'skin', 'outfit']) {
    equip[campo] = String(equipB[campo] || equipA[campo] || '');
  }
  const logPorChave = new Map();
  for (const fonte of [a.log, b.log]) {
    if (!Array.isArray(fonte)) continue;
    for (const item of fonte) {
      if (!item || typeof item !== 'object') continue;
      const chave = String(item.id || '') + '|' + numeroSeguro(item.at);
      logPorChave.set(chave, { id: String(item.id || ''),
        reward: numeroSeguro(item.reward), at: numeroSeguro(item.at) });
    }
  }
  return {
    ...a, ...b,
    progress: mesclarMapaMaximo(a.progress, b.progress),
    claimed: mesclarMapaMaximo(a.claimed, b.claimed),
    redeemed: mesclarMapaMaximo(a.redeemed, b.redeemed),
    trophies: Math.max(numeroSeguro(a.trophies), numeroSeguro(b.trophies)),
    log: [...logPorChave.values()].sort((x, y) => x.at - y.at).slice(-30),
    lastRoundKey: String(b.lastRoundKey || a.lastRoundKey || ''),
    petEquipped: a.petEquipped !== false || b.petEquipped !== false,
    petAnnounced: !!(a.petAnnounced || b.petAnnounced),
    equip,
    rank: {
      pts: Math.max(ptsA, ptsB),
      wins: Math.max(numeroSeguro(rankA.wins), numeroSeguro(rankB.wins)),
      losses: Math.max(numeroSeguro(rankA.losses), numeroSeguro(rankB.losses)),
      best: Math.max(numeroSeguro(rankA.best), numeroSeguro(rankB.best), ptsA, ptsB),
      streak: ptsB > ptsA ? numeroSeguro(rankB.streak)
        : ptsA > ptsB ? numeroSeguro(rankA.streak)
        : Math.max(numeroSeguro(rankA.streak), numeroSeguro(rankB.streak))
    }
  };
}
function mesclarAmigosPerfil(antigos, novos) {
  const porId = new Map();
  for (const fonte of [antigos, novos]) {
    if (!Array.isArray(fonte)) continue;
    for (const f of fonte) {
      if (!f || !/^\d{8}$/.test(String(f.id || ''))) continue;
      const id = String(f.id);
      const atual = porId.get(id) || { id, nick: '', rankPts: 0 };
      const nick = String(f.nick || '').slice(0, 32);
      if (nick && !/^AMIGO \d{4}$/.test(nick)) atual.nick = nick;
      else if (!atual.nick) atual.nick = nick;
      atual.rankPts = Math.max(atual.rankPts, numeroSeguro(f.rankPts));
      porId.set(id, atual);
    }
  }
  return [...porId.values()].slice(0, 200);
}
function visualNaoVazio(look) {
  if (Array.isArray(look)) return look.length > 0;
  return !!(look && typeof look === 'object' && Object.keys(look).length > 0);
}
function mesclarPerfil(antigo, novo) {
  const a = objetoSeguro(antigo), b = objetoSeguro(novo);
  const saida = { ...a };
  for (const chave of Object.keys(b)) {
    if (chave === 'friends' || chave === 'missions' || chave === 'look') continue;
    const valor = b[chave];
    const vazio = valor === null || valor === undefined || valor === '' ||
      (Array.isArray(valor) && valor.length === 0);
    if (!vazio) saida[chave] = valor; // campo vazio não apaga o guardado
  }
  saida.friends = mesclarAmigosPerfil(a.friends, b.friends);
  saida.missions = mesclarMissoes(a.missions, b.missions);
  saida.look = visualNaoVazio(b.look) ? b.look
    : (visualNaoVazio(a.look) ? a.look : null);
  return saida;
}
function guardarPerfil(conta, perfil) {
  const limpo = perfilLimpo(perfil);
  if (!limpo) return false;
  conta.perfil = mesclarPerfil(conta.perfil, limpo);
  conta.perfilAtualizadoEm = Date.now();
  // Amizade NÃO vem do perfil do aparelho: ela é dos dois lados e
  // só muda por pedido/aceite/recusa/remover aqui no servidor.
  // (Antes o perfil sobrescrevia conta.amigos e quem adicionava
  // via o outro online, mas o outro nunca via quem adicionou.)
  // A lista antiga do perfil vira PEDIDO pendente (converter abaixo),
  // nunca amizade aceita inventada e nunca some.
  salvarBancoAgora(); // perfil é o progresso do jogador: grava já
  return true;
}
// Ranking guardado nunca regride: mesmo ID ou mesmo nick, o maior
// pts/vitórias/derrotas vence (aparelho zerado não zera a liga).
function guardarRanking(id, nick, pts, liga, vitorias, derrotas) {
  const idLimpo = String(id || '').trim();
  const nickLimpo = String(nick || '').trim().slice(0, 32);
  const anteriores = Object.values(banco.ranking).filter(r =>
    r && (r.id === idLimpo ||
      (nickLimpo && String(r.nick || '').toLowerCase() === nickLimpo.toLowerCase())));
  const contaRank = contaPorId(idLimpo);
  const rankPerfil = objetoSeguro(
    objetoSeguro(objetoSeguro(contaRank && contaRank.perfil).missions).rank);
  const maiorPts = Math.max(numeroSeguro(pts), numeroSeguro(rankPerfil.pts),
    ...anteriores.map(r => numeroSeguro(r.pts)), 0);
  const fonteMaior = anteriores.find(r => numeroSeguro(r.pts) === maiorPts);
  const entrada = {
    id: idLimpo,
    nick: nickLimpo || (fonteMaior && fonteMaior.nick) || '',
    pts: maiorPts,
    liga: numeroSeguro(pts) >= maiorPts
      ? String(liga || '').trim().slice(0, 24)
      : String((fonteMaior && fonteMaior.liga) || liga || '').slice(0, 24),
    vitorias: Math.max(numeroSeguro(vitorias), numeroSeguro(rankPerfil.wins),
      ...anteriores.map(r => numeroSeguro(r.vitorias)), 0),
    derrotas: Math.max(numeroSeguro(derrotas), numeroSeguro(rankPerfil.losses),
      ...anteriores.map(r => numeroSeguro(r.derrotas)), 0),
    atualizadoEm: new Date().toISOString()
  };
  banco.ranking[idLimpo] = entrada;
  // Reflete no perfil da conta do servidor, se existir (mescla, sem regredir).
  const conta = contaPorId(idLimpo);
  if (conta) {
    conta.perfil = mesclarPerfil(conta.perfil, { friends: [], look: null,
      missions: { progress: {}, claimed: {}, redeemed: {}, trophies: 0,
        rank: { pts: entrada.pts, wins: entrada.vitorias,
          losses: entrada.derrotas, best: entrada.pts, streak: 0 } } });
  }
  return entrada;
}
// Recuperação do progresso antigo (2026-12-29): a conta do servidor
// nasceu com ID novo e o rank antigo ficou sob outro ID do mesmo
// nick. Ao logar/sincronizar, o maior valor volta pra conta atual
// (perfil + ranking), sem apagar o registro antigo.
const AMIGOS_RECUPERACAO = {
  // Turma conhecida do dono antes da falha; volta como PEDIDO
  // pendente/aguardando (nunca aceito sem a outra pessoa aceitar).
  '93788729': [
    { id: '48652916', nick: 'DANIEL' },
    { id: '78466235', nick: 'TESTE' }
  ]
};
function recuperarProgressoAntigo(conta) {
  let mudou = false;
  const recuperacao = {};
  const antigos = Object.values(banco.ranking).filter(r =>
    r && r.id !== conta.id &&
    String(r.nick || '').toLowerCase() === conta.nick.toLowerCase());
  if (antigos.length) {
    const pts = Math.max(...antigos.map(r => numeroSeguro(r.pts)), 0);
    const wins = Math.max(...antigos.map(r => numeroSeguro(r.vitorias)), 0);
    const losses = Math.max(...antigos.map(r => numeroSeguro(r.derrotas)), 0);
    const rankAtual = objetoSeguro(objetoSeguro(objetoSeguro(conta.perfil).missions).rank);
    if (pts > numeroSeguro(rankAtual.pts) || wins > numeroSeguro(rankAtual.wins) ||
        losses > numeroSeguro(rankAtual.losses)) {
      conta.perfil = mesclarPerfil(conta.perfil, { friends: [], look: null,
        missions: { progress: {}, claimed: {}, redeemed: {}, trophies: 0,
          rank: { pts, wins, losses, best: pts, streak: 0 } } });
      conta.perfilAtualizadoEm = Date.now();
      recuperacao.rankAntigo = { pts, vitorias: wins, derrotas: losses,
        deIds: antigos.map(r => r.id) };
      mudou = true;
      log('♻️ RANK ANTIGO RECUPERADO:', conta.nick, '(ID ' + conta.id + ')',
        'voltou pra', pts, 'pts (registro antigo do mesmo nick, sem apagar o antigo)');
    }
    const entradaAtual = banco.ranking[conta.id];
    if (!entradaAtual || numeroSeguro(entradaAtual.pts) < pts ||
        numeroSeguro(entradaAtual.vitorias) < wins ||
        numeroSeguro(entradaAtual.derrotas) < losses) {
      guardarRanking(conta.id, conta.nick, pts, '', wins, losses);
      mudou = true;
    }
  }
  const idsAntigos = Object.values(banco.contasCliente)
    .filter(c => c && c.id !== conta.id &&
      String(c.nick || '').toLowerCase() === conta.nick.toLowerCase())
    .map(c => String(c.id));
  if (idsAntigos.length) {
    const antes = JSON.stringify(conta.idsAntigos || []);
    conta.idsAntigos = [...new Set([...(conta.idsAntigos || []), ...idsAntigos])];
    if (JSON.stringify(conta.idsAntigos) !== antes) mudou = true;
  }
  const turma = AMIGOS_RECUPERACAO[conta.id];
  if (turma && conta.nick.toUpperCase() === 'ANDRADE' &&
      !conta.recuperacaoAmigosAplicada) {
    conta.recuperacaoAmigosAplicada = true;
    garantirCamposAmizade(conta);
    const voltaram = [];
    for (const amigo of turma) {
      if (conta.amigos.includes(amigo.id)) continue;
      if (conta.amigosRemovidos.includes(amigo.id)) continue;
      const alvo = contaPorId(amigo.id);
      if (alvo) {
        garantirCamposAmizade(alvo);
        if (conta.pedidosRecebidos.includes(alvo.id)) aceitarAmizade(conta, alvo);
        else if (!alvo.amigos.includes(conta.id) &&
                 !alvo.pedidosRecebidos.includes(conta.id) &&
                 !alvo.pedidosRecusados.includes(conta.id)) {
          alvo.pedidosRecebidos.push(conta.id);
        }
      } else if (!conta.pedidosEnviadosSemConta.some(x => x.id === amigo.id)) {
        conta.pedidosEnviadosSemConta.push({ id: amigo.id, nick: amigo.nick });
      }
      voltaram.push(amigo.nick);
    }
    if (voltaram.length) {
      recuperacao.amigosPendentes = voltaram;
      log('♻️ AMIGOS DE VOLTA COMO PEDIDO PENDENTE:', conta.nick, '->',
        voltaram.join(', '), '(aguardando aceite/cadastro, nada aceito sozinho)');
    }
    mudou = true;
  }
  if (mudou) salvarBancoAgora();
  return Object.keys(recuperacao).length ? recuperacao : null;
}
// Pedido que estava "aguardando cadastro" é entregue quando a pessoa
// migra/cadastra (mesmo ID preservado) ou entra com o mesmo nick.
function entregarPedidosAguardando(conta) {
  garantirCamposAmizade(conta);
  let mudou = false;
  for (const outra of banco.contas) {
    if (outra.id === conta.id) continue;
    garantirCamposAmizade(outra);
    const restantes = [];
    for (const pendente of outra.pedidosEnviadosSemConta) {
      const ehEle = pendente.id === conta.id ||
        String(pendente.nick || '').toLowerCase() === conta.nick.toLowerCase();
      if (!ehEle) { restantes.push(pendente); continue; }
      mudou = true;
      if (conta.amigos.includes(outra.id)) continue;
      if (outra.pedidosRecebidos.includes(conta.id)) {
        aceitarAmizade(conta, outra);
        log('👥 AMIZADE ACEITA (pedido aguardando cadastro):',
          conta.nick, 'e', outra.nick);
      } else if (!conta.pedidosRecebidos.includes(outra.id) &&
                 !conta.pedidosRecusados.includes(outra.id) &&
                 !conta.amigosRemovidos.includes(outra.id)) {
        conta.pedidosRecebidos.push(outra.id);
        log('👥 PEDIDO DE AMIZADE ENTREGUE:', outra.nick, '->', conta.nick,
          '- esperando aceite');
        enviarParaConta(conta.id, { tipo: 'pedido-amizade', de: perfilPublico(outra) });
      }
    }
    outra.pedidosEnviadosSemConta = restantes;
  }
  if (mudou) salvarBancoAgora();
  return mudou;
}
// Lista antiga de amigos (perfil do aparelho/servidor) vira pedido
// pendente dos dois lados; quem ainda não tem conta no servidor fica
// como "aguardando cadastro" e recebe o pedido ao migrar/entrar.
function converterAmigosAntigosEmPedidos(conta) {
  garantirCamposAmizade(conta);
  const antigos = (conta.perfil && conta.perfil.friends) || [];
  let mudou = false;
  for (const f of antigos) {
    const id = String((f && f.id) || '');
    if (!/^\d{8}$/.test(id) || id === conta.id) continue;
    if (conta.amigos.includes(id)) continue;
    if (conta.amigosRemovidos.includes(id)) continue;
    if (conta.pedidosEnviadosSemConta.some(x => x.id === id)) continue;
    const alvo = contaPorId(id);
    if (alvo) {
      garantirCamposAmizade(alvo);
      if (conta.pedidosRecebidos.includes(alvo.id)) { aceitarAmizade(conta, alvo); mudou = true; }
      else if (!alvo.amigos.includes(conta.id) &&
               !alvo.pedidosRecebidos.includes(conta.id) &&
               !alvo.pedidosRecusados.includes(conta.id) &&
               !alvo.amigosRemovidos.includes(conta.id)) {
        alvo.pedidosRecebidos.push(conta.id); mudou = true;
        log('👥 PEDIDO DE AMIZADE (lista antiga restaurada):',
          conta.nick, '->', alvo.nick, '- esperando aceite');
      }
    } else if (banco.contasCliente[id] || banco.ranking[id]) {
      conta.pedidosEnviadosSemConta.push({
        id, nick: nickConhecido(id, f.nick) });
      mudou = true;
      log('👥 PEDIDO AGUARDANDO CADASTRO (lista antiga restaurada):',
        conta.nick, '->', nickConhecido(id, f.nick), '(ID ' + id + ')');
    }
  }
  if (mudou) salvarBancoAgora();
  return mudou;
}
function perfilDaConta(conta) {
  return {
    perfil: conta.perfil || null,
    perfilAtualizadoEm: conta.perfilAtualizadoEm || 0
  };
}

// Presença das contas deste servidor: contaId -> conexões WebSocket.
const presenca = new Map();

// Jogadores online no total, juntando os dois jeitos de entrar:
//  1) conta deste servidor com token (presença/amigos);
//  2) jogo atual pelos canais de presença (hello-net com
//     clientId "ala-presenca-<ID de 8 dígitos>-<n>").
// Um jogador com mais de uma conexão conta uma vez só.
const jogadoresOnline = new Map(); // id -> { id, nick, conexoes:Set }
function totalOnline() {
  return [...jogadoresOnline.values()].filter(j => j.conexoes.size > 0).length;
}
function nickConhecido(id, nick) {
  const limpo = String(nick || '').trim().slice(0, 32);
  if (limpo) return limpo;
  const cliente = banco.contasCliente[String(id)];
  if (cliente && cliente.nick) return cliente.nick;
  const conta = contaPorId(id);
  if (conta && conta.nick) return conta.nick;
  const rank = banco.ranking[String(id)];
  if (rank && rank.nick) return rank.nick;
  return '(sem nick)';
}
function registrarJogadorOnline(conexao, id, nick) {
  const idLimpo = String(id || '').trim();
  if (!/^\d{8}$/.test(idLimpo)) return false;
  if (conexao.jogadorOnlineId && conexao.jogadorOnlineId !== idLimpo) {
    removerJogadorOnline(conexao);
  }
  let jogador = jogadoresOnline.get(idLimpo);
  const eraOffline = !jogador || jogador.conexoes.size === 0;
  if (!jogador) {
    jogador = {
      id: idLimpo, nick: nickConhecido(idLimpo, nick),
      conexoes: new Set(), anunciado: false
    };
    jogadoresOnline.set(idLimpo, jogador);
  }
  const nickNovo = nickConhecido(idLimpo, nick);
  if (nickNovo !== '(sem nick)') jogador.nick = nickNovo;
  jogador.conexoes.add(conexao);
  conexao.jogadorOnlineId = idLimpo;
  // Se a presença conectar um instante antes de o nick chegar
  // (/api/account ou publicação de presença), espera o nick para
  // anunciar a entrada uma vez só, já com nick + ID.
  if ((eraOffline || !jogador.anunciado) && jogador.nick !== '(sem nick)') {
    jogador.anunciado = true;
    log('🟢 ENTROU NO JOGO:', jogador.nick, '(ID ' + jogador.id + ')',
      '| Online agora:', totalOnline(), 'jogador(es)');
  }
  return true;
}
function removerJogadorOnline(conexao) {
  const id = conexao.jogadorOnlineId;
  if (!id) return false;
  conexao.jogadorOnlineId = null;
  const jogador = jogadoresOnline.get(id);
  if (!jogador) return false;
  jogador.conexoes.delete(conexao);
  if (jogador.conexoes.size === 0) {
    jogadoresOnline.delete(id);
    if (jogador.anunciado) {
      log('🔴 SAIU DO JOGO:', jogador.nick, '(ID ' + jogador.id + ')',
        '| Online agora:', totalOnline(), 'jogador(es)');
    }
  }
  return true;
}
function estaOnline(contaId) {
  const jogador = jogadoresOnline.get(String(contaId));
  if (jogador && jogador.conexoes.size > 0) return true;
  const conjunto = presenca.get(contaId);
  return !!(conjunto && conjunto.size > 0);
}
function listaJogadoresOnline() {
  return [...jogadoresOnline.values()]
    .filter(j => j.conexoes.size > 0)
    .map(j => ({ id: j.id, nick: j.nick }))
    .sort((a, b) => a.nick.localeCompare(b.nick, 'pt-BR'));
}
function listaJogadoresRegistrados() {
  const porId = new Map();
  for (const conta of banco.contas) {
    porId.set(conta.id, {
      id: conta.id, nick: conta.nick,
      registradoEm: conta.criadaEm || null, vistoEm: null
    });
  }
  for (const cliente of Object.values(banco.contasCliente)) {
    if (!cliente || !/^\d{8}$/.test(String(cliente.id || ''))) continue;
    const anterior = porId.get(cliente.id) || {};
    porId.set(cliente.id, {
      id: cliente.id,
      nick: cliente.nick || anterior.nick || '(sem nick)',
      registradoEm: anterior.registradoEm || null,
      vistoEm: cliente.vistoEm || null
    });
  }
  return [...porId.values()]
    .map(j => ({ ...j, online: estaOnline(j.id) }))
    .sort((a, b) => Number(b.online) - Number(a.online) ||
      a.nick.localeCompare(b.nick, 'pt-BR'));
}
function listaAmigos(conta) {
  return (conta.amigos || []).map(id => {
    const amigo = contaPorId(id);
    return amigo ? { id: amigo.id, nick: amigo.nick, online: estaOnline(amigo.id) }
                 : { id, nick: '(conta removida)', online: false };
  });
}
// ---- Amizade dos dois lados: pedido -> aceite/recusa ----
// conta.amigos = só amizade ACEITA (sempre nos dois lados).
// conta.pedidosRecebidos = IDs de quem pediu pra ser amigo dela.
// conta.pedidosRecusados = quem ela recusou (o perfil antigo do
// aparelho não recria o pedido sozinho; pedir de novo na tela pode).
function garantirCamposAmizade(conta) {
  if (!Array.isArray(conta.amigos)) conta.amigos = [];
  if (!Array.isArray(conta.pedidosRecebidos)) conta.pedidosRecebidos = [];
  if (!Array.isArray(conta.pedidosRecusados)) conta.pedidosRecusados = [];
  if (!Array.isArray(conta.pedidosEnviadosSemConta)) conta.pedidosEnviadosSemConta = [];
  if (!Array.isArray(conta.amigosRemovidos)) conta.amigosRemovidos = [];
  conta.amigos = [...new Set(conta.amigos.filter(id => /^\d{8}$/.test(String(id))))];
  conta.pedidosRecebidos = [...new Set(conta.pedidosRecebidos.filter(id => /^\d{8}$/.test(String(id))))];
  conta.pedidosRecusados = [...new Set(conta.pedidosRecusados.filter(id => /^\d{8}$/.test(String(id))))];
  conta.amigosRemovidos = [...new Set(conta.amigosRemovidos.filter(id => /^\d{8}$/.test(String(id))))];
  const vistos = new Set();
  conta.pedidosEnviadosSemConta = conta.pedidosEnviadosSemConta.filter(x => {
    const id = String((x && x.id) || '');
    // NÃO descartar porque a conta nasceu: entregarPedidosAguardando
    // precisa ver o pedido pra entregar pra quem acabou de migrar.
    if (!/^\d{8}$/.test(id) || vistos.has(id)) return false;
    vistos.add(id); x.id = id; x.nick = String(x.nick || '').slice(0, 32);
    return true;
  });
}
function listaPedidosRecebidos(conta) {
  garantirCamposAmizade(conta);
  return conta.pedidosRecebidos.map(id => {
    const quem = contaPorId(id);
    return quem ? { id: quem.id, nick: quem.nick, online: estaOnline(quem.id) }
                : { id, nick: '(conta removida)', online: false };
  });
}
function listaPedidosEnviados(conta) {
  garantirCamposAmizade(conta);
  const comConta = banco.contas
    .filter(outra => { garantirCamposAmizade(outra);
      return outra.pedidosRecebidos.includes(conta.id); })
    .map(outra => ({ id: outra.id, nick: outra.nick, online: estaOnline(outra.id) }));
  const semConta = conta.pedidosEnviadosSemConta.map(x => ({
    id: x.id, nick: nickConhecido(x.id, x.nick),
    online: estaOnline(x.id), aguardandoCadastro: true }));
  return [...comConta, ...semConta];
}
function estadoAmigos(conta) {
  garantirCamposAmizade(conta);
  return { amigos: listaAmigos(conta),
    pedidosRecebidos: listaPedidosRecebidos(conta),
    pedidosEnviados: listaPedidosEnviados(conta) };
}
function aceitarAmizade(a, b) {
  garantirCamposAmizade(a); garantirCamposAmizade(b);
  if (!a.amigos.includes(b.id)) a.amigos.push(b.id);
  if (!b.amigos.includes(a.id)) b.amigos.push(a.id);
  a.pedidosRecebidos = a.pedidosRecebidos.filter(id => id !== b.id);
  b.pedidosRecebidos = b.pedidosRecebidos.filter(id => id !== a.id);
  a.pedidosRecusados = a.pedidosRecusados.filter(id => id !== b.id);
  b.pedidosRecusados = b.pedidosRecusados.filter(id => id !== a.id);
  a.amigosRemovidos = a.amigosRemovidos.filter(id => id !== b.id);
  b.amigosRemovidos = b.amigosRemovidos.filter(id => id !== a.id);
  a.pedidosEnviadosSemConta = a.pedidosEnviadosSemConta.filter(x => x.id !== b.id);
  b.pedidosEnviadosSemConta = b.pedidosEnviadosSemConta.filter(x => x.id !== a.id);
}
// Corrige o banco antigo: amizade de um lado só (quem adicionou via
// o outro, mas o outro não via quem adicionou) vira PEDIDO pendente
// pra outra pessoa aceitar. Amizade dos dois lados fica como está.
function reconciliarAmizades() {
  let mudou = false;
  for (const conta of banco.contas) garantirCamposAmizade(conta);
  for (const conta of banco.contas) {
    for (const id of [...conta.amigos]) {
      const amigo = contaPorId(id);
      if (!amigo || amigo.id === conta.id) {
        conta.amigos = conta.amigos.filter(x => x !== id); mudou = true; continue;
      }
      garantirCamposAmizade(amigo);
      if (!amigo.amigos.includes(conta.id)) {
        conta.amigos = conta.amigos.filter(x => x !== id);
        if (!amigo.pedidosRecebidos.includes(conta.id) &&
            !amigo.pedidosRecusados.includes(conta.id) &&
            !conta.amigosRemovidos.includes(id)) {
          amigo.pedidosRecebidos.push(conta.id);
          log('👥 PEDIDO DE AMIZADE (corrigindo lista antiga):',
            conta.nick, '->', amigo.nick, '- esperando aceite');
        }
        mudou = true;
      }
    }
    // pedido de quem já é amigo (ou de conta sumida) não fica pendente
    const antes = conta.pedidosRecebidos.length;
    conta.pedidosRecebidos = conta.pedidosRecebidos.filter(id =>
      id !== conta.id && contaPorId(id) && !conta.amigos.includes(id));
    if (conta.pedidosRecebidos.length !== antes) mudou = true;
  }
  if (mudou) salvarBancoAgora();
  return mudou;
}

reconciliarAmizades();

// Convites guardados para quem está offline: contaId -> [convites]
const convitesPendentes = new Map();

// Salas: codigo -> { codigo, anfitriaoId, membros: Map(contaId -> conexao) }
const salas = new Map();
function gerarCodigoSala() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // sem I e O, para não confundir
  let codigo;
  do {
    codigo = Array.from({ length: 5 }, () => letras[crypto.randomInt(letras.length)]).join('');
  } while (salas.has(codigo));
  return codigo;
}

// ---------------- Canais do jogo atual (sala/presença/convite) ----------------
// O cliente 1.18.0 fala por canais nomeados, igual ao MQTT de antes,
// mas direto neste servidor: assina canais, publica mensagens e pede
// retain para a última mensagem ficar guardada (presença/convite de
// quem está offline). Convite retido vale 15 minutos.
const canais = new Map();       // canal -> Set de conexões assinantes
const retidos = new Map();      // canal -> { msg, expira }
function canalValido(ch) {
  return typeof ch === 'string' && ch.length >= 3 && ch.length <= 120 &&
    /^[A-Za-z0-9_\-\/]+$/.test(ch);
}
// ---- Sala/lobby/fila guardados no servidor (troca de anfitrião) ----
// codigo -> { hostId, hostConn, membros:Map(id->conexao), players,
//             snap, started, map, gm, mid, qt, ts, qmode, timer }
const salasCanal = new Map();
// canal da fila -> Map(qid -> { msg, expira })
const filaCanal = new Map();
function salaCanal(codigo) {
  if (!salasCanal.has(codigo)) salasCanal.set(codigo, {
    codigo, hostId: null, hostConn: null, membros: new Map(),
    players: [], snap: null, started: false, map: null, gm: null,
    mid: 0, qt: null, ts: null, qmode: null, timer: null,
    atualizadoEm: Date.now()
  });
  return salasCanal.get(codigo);
}
function elegerNovoAnfitriao(sala, motivo) {
  if (sala.timer) { clearTimeout(sala.timer); sala.timer = null; }
  const antigo = sala.hostId;
  const candidatos = (sala.players || []).filter(pl =>
    pl && pl.id && pl.id !== antigo);
  const vivos = candidatos.filter(pl => {
    const c = sala.membros.get(pl.id);
    return c && !c.encerrada;
  });
  const pool = vivos.length ? vivos : candidatos;
  const escolhido = pool.find(pl => !pl.waiting) || pool[0] || null;
  if (!escolhido) {
    salasCanal.delete(sala.codigo);
    log('Sala', sala.codigo, 'fechou (sem jogadores pra assumir).');
    return;
  }
  sala.hostId = escolhido.id;
  sala.hostConn = sala.membros.get(escolhido.id) || null;
  sala.atualizadoEm = Date.now();
  log('Sala', sala.codigo, '- anfitrião saiu (' + motivo + '),',
    'novo anfitrião:', escolhido.name || escolhido.id);
  publicarCanal(null, 'arenalagoazul/' + sala.codigo + '/a', {
    t: 'host-migrate', from: 'servidor', oldHostId: antigo,
    newHostId: escolhido.id, players: sala.players, snap: sala.snap,
    started: sala.started, map: sala.map, gm: sala.gm, mid: sala.mid,
    qt: sala.qt, ts: sala.ts, qmode: sala.qmode
  }, false);
}
function observarCanal(deConexao, ch, msg) {
  if (!msg || typeof msg !== 'object') return;
  const fila = ch.match(/^arenalagoazul\/fila\/(\d)$/);
  if (fila) {
    if (!filaCanal.has(ch)) filaCanal.set(ch, new Map());
    const mapa = filaCanal.get(ch);
    if (msg.t === 'queue' && msg.qid)
      mapa.set(String(msg.qid), { msg, expira: Date.now() + 12000 });
    if (msg.t === 'queue-cancel' && msg.qid) mapa.delete(String(msg.qid));
    return;
  }
  const m = ch.match(/^arenalagoazul\/([a-z]{5})\/([ah])$/);
  if (!m) return;
  const sala = salaCanal(m[1]);
  sala.atualizadoEm = Date.now();
  const de = String(msg.from || msg.id || '');
  if (m[2] === 'h') {
    // convidado falando com o anfitrião: registra o membro
    if (de && deConexao) {
      if (msg.t === 'bye') sala.membros.delete(de);
      else sala.membros.set(de, deConexao);
    }
    return;
  }
  // canal de todos: mensagens do anfitrião guardam o estado da sala
  if (['lobby', 'snap', 'countdown', 'start', 'tolobby', 'end']
      .includes(msg.t) && de) {
    if (sala.timer && sala.hostId === de) {
      clearTimeout(sala.timer); sala.timer = null; // anfitrião voltou
    }
    sala.hostId = de;
    if (deConexao) sala.hostConn = deConexao;
    if (Array.isArray(msg.players) && msg.t !== 'snap')
      sala.players = msg.players;
    if (msg.t === 'snap') {
      sala.snap = msg; sala.started = true;
      if (Array.isArray(msg.players) && !sala.players.length)
        sala.players = msg.players;
    }
    if (msg.t === 'lobby') sala.started = !!msg.started;
    if (msg.t === 'start') sala.started = true;
    if (msg.t === 'tolobby' || msg.t === 'end') sala.started = false;
    if (msg.map) sala.map = msg.map;
    if (msg.gm) sala.gm = msg.gm;
    if (typeof msg.mid === 'number') sala.mid = msg.mid;
    if (msg.qt) sala.qt = msg.qt;
    if (msg.ts) sala.ts = msg.ts;
    if (msg.qmode) sala.qmode = msg.qmode;
    return;
  }
  if (msg.t === 'host-migrate' && msg.newHostId && deConexao) {
    // anfitrião saindo de propósito já passou a sala: só registra
    sala.hostId = String(msg.newHostId);
    sala.hostConn = sala.membros.get(sala.hostId) || null;
    if (Array.isArray(msg.players)) sala.players = msg.players;
    if (msg.snap) sala.snap = msg.snap;
    log('Sala', sala.codigo, '- anfitrião passou a sala pra',
      sala.hostId);
    return;
  }
  if (msg.t === 'hostbye') {
    // cliente antigo saindo: servidor elege quem assume
    if (!sala.timer)
      sala.timer = setTimeout(() => elegerNovoAnfitriao(sala, 'saiu'), 300);
  }
}
function conexaoCaiuNasSalas(conexao) {
  for (const sala of [...salasCanal.values()]) {
    for (const [id, c] of [...sala.membros])
      if (c === conexao) sala.membros.delete(id);
    if (sala.hostConn === conexao) {
      sala.hostConn = null;
      // espera um pouco: pode ser só reconexão do anfitrião
      if (!sala.timer)
        sala.timer = setTimeout(
          () => elegerNovoAnfitriao(sala, 'conexão caiu'), 3500);
    }
  }
}
function assinarCanais(conexao, lista) {
  if (!Array.isArray(lista)) return;
  for (const ch of lista.slice(0, 64)) {
    if (!canalValido(ch) || conexao.canais.has(ch)) continue;
    conexao.canais.add(ch);
    if (!canais.has(ch)) canais.set(ch, new Set());
    canais.get(ch).add(conexao);
    const retido = retidos.get(ch);
    if (retido && retido.expira > Date.now()) {
      let msgRetida = retido.msg;
      // Convite guardado dentro do prazo DO SERVIDOR: o relógio do
      // aparelho de quem recebe não pode fazer ele "vencer" na hora.
      if (msgRetida && msgRetida.t === 'invite')
        msgRetida = { ...msgRetida, _retainedValid: true, _srv: Date.now() };
      conexao.enviar({ ch, msg: msgRetida, retained: true });
    } else if (retido) retidos.delete(ch);
    const fila = filaCanal.get(ch);
    if (fila) for (const [qid, item] of [...fila]) {
      if (item.expira > Date.now())
        conexao.enviar({ ch, msg: item.msg, retained: true });
      else fila.delete(qid);
    }
  }
}
function publicarCanal(deConexao, ch, msg, retain) {
  if (!canalValido(ch) || msg === undefined || msg === null) return;
  if (msg && typeof msg === 'object' && msg.t === 'invite')
    msg = { ...msg, _srv: Date.now() };
  try { observarCanal(deConexao, ch, msg); } catch (e) {}
  if (retain) {
    const ehConvite = ch.includes('/c/');
    retidos.set(ch, { msg, expira: Date.now() + (ehConvite ? VALIDADE_CONVITE_MS : 7 * 24 * 60 * 60 * 1000) });
  }
  const assinantes = canais.get(ch);
  if (!assinantes) return;
  for (const conexao of assinantes) conexao.enviar({ ch, msg, retained: false });
}

// Códigos de resgate conhecidos (os mesmos do jogo). A contagem é
// global neste servidor: 1 resgate por conta, valendo também para o
// código irmão do mesmo prêmio, em qualquer celular.
const CODIGOS_RESGATE = {
  PETCEIFADOR2026: { premio: 'petCeifador', nome: 'Pet Ceifador + todas as missões' },
  ANDRADE2026: { premio: 'petCeifador', nome: 'Pet Ceifador + todas as missões' },
  PISTOLALENDARIA2026: { premio: 'pistolaLendaria', nome: 'Pistola Lendária do Dragão' },
  SOPHIA: { premio: 'skinSophia', nome: 'Skin Sophia Cowgirl' }
};

// ---------------- HTTP: utilidades ----------------
function responderJson(res, status, objeto) {
  const corpo = JSON.stringify(objeto);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(corpo);
}
function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let tamanho = 0; const partes = [];
    req.on('data', pedaco => {
      tamanho += pedaco.length;
      if (tamanho > MAX_CORPO) { reject(new Error('corpo grande demais')); req.destroy(); return; }
      partes.push(pedaco);
    });
    req.on('end', () => {
      if (!partes.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(partes).toString('utf8'))); }
      catch (e) { reject(new Error('JSON inválido')); }
    });
    req.on('error', reject);
  });
}
function tokenDaRequisicao(req, url) {
  const cabecalho = req.headers.authorization || '';
  if (cabecalho.startsWith('Bearer ')) return cabecalho.slice(7);
  return url.searchParams.get('token') || '';
}

// Limite simples contra força bruta no login/cadastro: por IP.
const tentativas = new Map();
function passouDoLimite(ip) {
  const agora = Date.now();
  const lista = (tentativas.get(ip) || []).filter(t => agora - t < 60 * 1000);
  lista.push(agora);
  tentativas.set(ip, lista);
  return lista.length > 30; // mais de 30 tentativas por minuto
}

const TIPOS_ARQUIVO = {
  '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive', '.txt': 'text/plain; charset=utf-8'
};
function servirArquivoPublico(res, nome) {
  // Só nome simples, sem subpastas, para ninguém sair da pasta public.
  const seguro = path.basename(nome);
  const caminho = path.join(PASTA_PUBLIC, seguro);
  if (!fs.existsSync(caminho) || !fs.statSync(caminho).isFile()) return false;
  const tipo = TIPOS_ARQUIVO[path.extname(seguro).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': tipo, 'Access-Control-Allow-Origin': '*' });
  fs.createReadStream(caminho).pipe(res);
  return true;
}

function escaparHtml(texto) {
  return String(texto || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function paginaStatus(res) {
  const online = totalOnline();
  const registrados = listaJogadoresRegistrados();
  const itens = registrados.length
    ? registrados.map(j =>
      `<li><span class="bolinha ${j.online ? 'on' : ''}"></span>` +
      `<strong>${escaparHtml(j.nick)}</strong> ` +
      `<span class="id">ID ${escaparHtml(j.id)}</span> ` +
      `<span class="estado">${j.online ? 'online agora' : 'offline'}</span></li>`).join('')
    : '<li>Nenhum jogador registrado ainda.</li>';
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Arena Lago Azul - Servidor</title>
<style>body{font-family:system-ui,sans-serif;background:#0b2a4a;color:#fff;text-align:center;padding:40px 16px}
.cartao{background:rgba(255,255,255,.1);border-radius:16px;padding:24px;max-width:520px;margin:0 auto}
.numero{font-size:40px;font-weight:800;margin:8px 0 0} a{color:#7dd3fc}
ul{list-style:none;padding:0;margin:16px 0;text-align:left}
li{padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.15)}
.bolinha{display:inline-block;width:11px;height:11px;border-radius:50%;background:#8a97a5;margin-right:8px}
.bolinha.on{background:#2ee66b;box-shadow:0 0 8px rgba(46,230,107,.9)}
.id{color:#7dd3fc}.estado{opacity:.75;font-size:.9em}</style></head><body>
<div class="cartao"><h1>🏟️ Arena Lago Azul</h1><p>Servidor online ✅</p>
<p class="numero">${online}</p><p>jogador(es) online agora (total)</p>
<p>${registrados.length} jogador(es) registrado(s) • ${salas.size} sala(s) aberta(s)</p>
<h2>Jogadores registrados</h2><ul>${itens}</ul>
<p><a href="/jogo">Abrir o jogo</a> • <a href="/versao.json">versao.json</a> • <a href="/status">status</a></p>
<p style="opacity:.7">Andrade Games • servidor ${VERSAO_SERVIDOR} (build ${BUILD_SERVIDOR})</p></div></body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

// ---------------- HTTP: rotas ----------------
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const rota = url.pathname;
  try {
    if (req.method === 'OPTIONS') return responderJson(res, 200, { ok: true });
    if (req.method === 'GET' && rota === '/') return paginaStatus(res);
    if (req.method === 'GET' && rota === '/status') {
      const registrados = listaJogadoresRegistrados();
      return responderJson(res, 200, {
        ok: true, jogo: 'Arena Lago Azul',
        online: totalOnline(),
        jogadoresOnline: listaJogadoresOnline(),
        contas: banco.contas.length,
        jogadoresRegistrados: registrados.length,
        registrados,
        salas: salas.size,
        canais: canais.size, resgates: banco.resgates.length,
        ranking: Object.keys(banco.ranking).length, versaoJogo: '1.18.0',
        versaoServidor: VERSAO_SERVIDOR, buildServidor: BUILD_SERVIDOR,
        atualizacaoAutomatica: ATUALIZACAO_LIGADA
      });
    }
    if (req.method === 'GET' && rota === '/versao.json') {
      if (servirArquivoPublico(res, 'versao.json')) return;
      return responderJson(res, 200, { versao: '1.18.0', build: 29, novidades: '' });
    }
    if (req.method === 'GET' && (rota === '/jogo' || rota === '/arena-lago-azul.html')) {
      if (servirArquivoPublico(res, 'arena-lago-azul.html')) return;
      return responderJson(res, 404, { erro: 'Arquivo do jogo não está na pasta public.' });
    }
    if (req.method === 'GET' && rota.startsWith('/public/')) {
      if (servirArquivoPublico(res, rota.slice('/public/'.length))) return;
      return responderJson(res, 404, { erro: 'Arquivo não encontrado.' });
    }

    // ---- Cadastro ----
    if (req.method === 'POST' && rota === '/api/cadastrar') {
      if (passouDoLimite(req.socket.remoteAddress)) return responderJson(res, 429, { erro: 'Muitas tentativas. Espera um minuto e tenta de novo.' });
      const corpoCad = await lerCorpo(req);
      const { nick, senha } = corpoCad;
      const nickLimpo = String(nick || '').trim();
      if (!/^[\p{L}\p{N}_ .-]{3,16}$/u.test(nickLimpo)) return responderJson(res, 400, { erro: 'Nick precisa ter de 3 a 16 letras ou números.' });
      if (!senha || String(senha).length < 4) return responderJson(res, 400, { erro: 'Senha precisa ter pelo menos 4 caracteres.' });
      if (contaPorNick(nickLimpo)) return responderJson(res, 409, { erro: 'Esse nick já existe no servidor. Entra com ele ou escolhe outro.' });
      const sal = crypto.randomBytes(16).toString('hex');
      // Migração da conta local antiga: preserva o ID de 8 dígitos
      // (amigos continuam achando ele) se ainda estiver livre.
      const idDesejado = String(corpoCad.idDesejado || '').trim();
      const idLivre = /^\d{8}$/.test(idDesejado) && !contaPorId(idDesejado);
      const conta = {
        id: idLivre ? idDesejado : gerarId(), nick: nickLimpo, sal,
        hash: hashSenha(String(senha), sal),
        amigos: [], pedidosRecebidos: [], pedidosRecusados: [],
        pedidosEnviadosSemConta: [], amigosRemovidos: [],
        criadaEm: new Date().toISOString(),
        perfil: null, perfilAtualizadoEm: 0
      };
      banco.contas.push(conta);
      entregarPedidosAguardando(conta);
      if (corpoCad.perfil) {
        guardarPerfil(conta, corpoCad.perfil);
        // Amigos da conta local antiga viram PEDIDO pra outra pessoa
        // aceitar (se ela já tinha pedido pra esta conta, aceita já);
        // quem ainda não migrou fica aguardando cadastro.
        converterAmigosAntigosEmPedidos(conta);
      }
      const recuperacaoCad = recuperarProgressoAntigo(conta);
      salvarBancoAgora();
      log('📝 CONTA CRIADA NO SERVIDOR:', conta.nick, '(ID ' + conta.id + ')',
        corpoCad.perfil ? '(migrada do aparelho, progresso preservado)' : '',
        '| Online agora:', totalOnline(), 'jogador(es)');
      return responderJson(res, 201, { ok: true, token: criarSessao(conta.id),
        ...perfilPublico(conta), ...estadoAmigos(conta),
        recuperacao: recuperacaoCad, ...perfilDaConta(conta) });
    }

    // ---- Login ----
    if (req.method === 'POST' && rota === '/api/entrar') {
      if (passouDoLimite(req.socket.remoteAddress)) return responderJson(res, 429, { erro: 'Muitas tentativas. Espera um minuto e tenta de novo.' });
      const { nick, senha } = await lerCorpo(req);
      const conta = contaPorNick(nick);
      if (!conta || !conferirSenha(String(senha || ''), conta)) {
        return responderJson(res, 401, { erro: 'Nick ou senha errados.' });
      }
      entregarPedidosAguardando(conta);
      converterAmigosAntigosEmPedidos(conta);
      const recuperacaoLogin = recuperarProgressoAntigo(conta);
      log('🔑 LOGIN:', conta.nick, '(ID ' + conta.id + ')',
        '| Online agora:', totalOnline(), 'jogador(es)');
      return responderJson(res, 200, { ok: true, token: criarSessao(conta.id),
        ...perfilPublico(conta), ...estadoAmigos(conta),
        recuperacao: recuperacaoLogin, ...perfilDaConta(conta) });
    }

    // ---- Sincronização do jogo atual (conta local do celular) ----
    // O jogo manda só nick + ID (nunca a senha). Serve para o servidor
    // conhecer as contas que existem e ligar ranking/resgate a elas.
    if (req.method === 'POST' && rota === '/api/account') {
      const { nick, id } = await lerCorpo(req);
      const idLimpo = String(id || '').trim();
      const nickLimpo = String(nick || '').trim().slice(0, 32);
      if (!/^\d{8}$/.test(idLimpo) || !nickLimpo) return responderJson(res, 400, { ok: false, erro: 'Conta inválida.' });
      const jaConhecido = !!banco.contasCliente[idLimpo] || !!contaPorId(idLimpo);
      banco.contasCliente[idLimpo] = { id: idLimpo, nick: nickLimpo, vistoEm: new Date().toISOString() };
      salvarBanco();
      const jogador = jogadoresOnline.get(idLimpo);
      if (jogador) {
        jogador.nick = nickLimpo;
        if (!jogador.anunciado && jogador.conexoes.size > 0) {
          jogador.anunciado = true;
          log('🟢 ENTROU NO JOGO:', jogador.nick, '(ID ' + jogador.id + ')',
            '| Online agora:', totalOnline(), 'jogador(es)');
        }
      }
      log(jaConhecido ? '👤 JOGADOR NO JOGO:' : '📝 JOGADOR REGISTRADO:',
        nickLimpo, '(ID ' + idLimpo + ')',
        '| Online agora:', totalOnline(), 'jogador(es)',
        '| Registrados:', listaJogadoresRegistrados().length);
      return responderJson(res, 200, {
        ok: true, id: idLimpo, nick: nickLimpo, online: totalOnline()
      });
    }
    // ---- Ranking / liga ----
    if (req.method === 'POST' && rota === '/api/rank') {
      const corpo = await lerCorpo(req);
      const idLimpo = String(corpo.id || '').trim();
      if (!/^\d{8}$/.test(idLimpo)) return responderJson(res, 400, { ok: false, erro: 'ID inválido.' });
      const pts = Math.max(0, Math.min(1000000, Math.floor(Number(corpo.pts) || 0)));
      // Nunca sobrescreve com menos: aparelho zerado não zera a liga.
      guardarRanking(idLimpo, corpo.nick, pts, corpo.league,
        corpo.wins, corpo.losses);
      salvarBanco();
      const top = Object.values(banco.ranking).sort((a, b) => b.pts - a.pts).slice(0, 20);
      return responderJson(res, 200, { ok: true, ranking: top });
    }
    if (req.method === 'GET' && rota === '/api/rank') {
      const top = Object.values(banco.ranking).sort((a, b) => b.pts - a.pts).slice(0, 50);
      return responderJson(res, 200, { ok: true, ranking: top });
    }
    // ---- Resgate de código com contagem global ----
    if (req.method === 'POST' && rota === '/api/redeem') {
      if (passouDoLimite(req.socket.remoteAddress)) return responderJson(res, 200, { ok: false, msg: '⚠️ Muitas tentativas. Espera um minuto e tenta de novo.' });
      const corpo = await lerCorpo(req);
      const codigo = String(corpo.code || '').trim().toUpperCase().replace(/\s+/g, '');
      const entrada = CODIGOS_RESGATE[codigo];
      if (!entrada) return responderJson(res, 200, { ok: false, msg: '❌ Código inválido. Confira as letras e tente de novo — nada foi liberado.' });
      const idLimpo = String(corpo.id || '').trim();
      const nickLimpo = String(corpo.nick || '').trim().slice(0, 32);
      const chaveConta = /^\d{8}$/.test(idLimpo) ? 'id:' + idLimpo
        : (nickLimpo ? 'nick:' + nickLimpo.toLowerCase() : '');
      if (!chaveConta) return responderJson(res, 200, { ok: false, msg: '⚠️ Entra na sua conta no jogo antes de resgatar o código.' });
      const jaResgatou = banco.resgates.some(r => r.conta === chaveConta && r.premio === entrada.premio);
      if (jaResgatou) {
        return responderJson(res, 200, { ok: false, already: true, reward: entrada.premio, name: entrada.nome, msg: '⚠️ Esse código já foi resgatado nesta conta — só vale 1 resgate por conta no mundo todo e os troféus não duplicam.' });
      }
      banco.resgates.push({ codigo, premio: entrada.premio, conta: chaveConta, nick: nickLimpo, em: new Date().toISOString() });
      salvarBancoAgora();
      log('Resgate global:', codigo, 'por', nickLimpo || chaveConta, '- total', banco.resgates.length);
      return responderJson(res, 200, { ok: true, reward: entrada.premio, name: entrada.nome, msg: '✅ Código resgatado no servidor! ' + entrada.nome + ' liberado.', total: banco.resgates.length });
    }

    // Daqui para baixo precisa estar logado.
    const conta = contaDaSessao(tokenDaRequisicao(req, url));
    if (rota.startsWith('/api/') && !conta) return responderJson(res, 401, { erro: 'Sessão inválida. Entra de novo no jogo.' });

    if (req.method === 'GET' && rota === '/api/eu') {
      entregarPedidosAguardando(conta);
      converterAmigosAntigosEmPedidos(conta);
      const recuperacaoEu = recuperarProgressoAntigo(conta);
      return responderJson(res, 200, { ok: true, ...perfilPublico(conta),
        ...estadoAmigos(conta), recuperacao: recuperacaoEu,
        ...perfilDaConta(conta) });
    }
    // Perfil completo (missões/inventário/rank/amigos/visual) no servidor
    if (req.method === 'POST' && rota === '/api/perfil') {
      const corpoPerfil = await lerCorpo(req);
      if (!guardarPerfil(conta, corpoPerfil.perfil))
        return responderJson(res, 400, { ok: false, erro: 'Perfil inválido.' });
      converterAmigosAntigosEmPedidos(conta);
      const recuperacaoPerfil = recuperarProgressoAntigo(conta);
      return responderJson(res, 200, { ok: true, ...estadoAmigos(conta),
        recuperacao: recuperacaoPerfil, ...perfilDaConta(conta) });
    }
    if (req.method === 'POST' && rota === '/api/sair') {
      const tokenHash = crypto.createHash('sha256').update(tokenDaRequisicao(req, url)).digest('hex');
      banco.sessoes = banco.sessoes.filter(s => s.tokenHash !== tokenHash);
      salvarBanco();
      return responderJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && rota === '/api/amigos') {
      reconciliarAmizades();
      entregarPedidosAguardando(conta);
      converterAmigosAntigosEmPedidos(conta);
      recuperarProgressoAntigo(conta);
      return responderJson(res, 200, { ok: true, ...estadoAmigos(conta) });
    }
    // Adicionar pelo ID = MANDAR PEDIDO de amizade. A outra pessoa
    // vê o pedido e aceita ou recusa; só depois os dois se veem na
    // lista e podem chamar um ao outro pro lobby.
    if (req.method === 'POST' && rota === '/api/amigos') {
      const corpoAmigo = await lerCorpo(req);
      const idLimpo = String(corpoAmigo.id || '').trim();
      if (!/^\d{8}$/.test(idLimpo)) return responderJson(res, 400, { erro: 'ID precisa ser o código de 8 números do amigo.' });
      if (idLimpo === conta.id) return responderJson(res, 400, { erro: 'Esse é o seu próprio ID.' });
      garantirCamposAmizade(conta);
      const amigo = contaPorId(idLimpo);
      if (!amigo) {
        // Amigo conhecido que ainda não migrou pro servidor: o pedido
        // fica AGUARDANDO e é entregue quando ele cadastrar/entrar.
        if (banco.contasCliente[idLimpo] || banco.ranking[idLimpo]) {
          const nickAmigo = nickConhecido(idLimpo, corpoAmigo.nick);
          conta.amigosRemovidos = conta.amigosRemovidos.filter(x => x !== idLimpo);
          if (!conta.pedidosEnviadosSemConta.some(x => x.id === idLimpo)) {
            conta.pedidosEnviadosSemConta.push({ id: idLimpo, nick: nickAmigo });
            log('👥 PEDIDO AGUARDANDO CADASTRO:', conta.nick, '->', nickAmigo,
              '(ID ' + idLimpo + ')');
          }
          salvarBancoAgora();
          return responderJson(res, 200, { ok: true, estado: 'aguardando-cadastro',
            amigo: { id: idLimpo, nick: nickAmigo, online: estaOnline(idLimpo),
              aguardandoCadastro: true },
            ...estadoAmigos(conta) });
        }
        return responderJson(res, 404, { erro: 'Não achei nenhuma conta com esse ID. Confere os 8 números.' });
      }
      garantirCamposAmizade(amigo);
      // Pedido automático (lista antiga) não recria o que foi recusado
      // nem o que a própria pessoa removeu; tocar em ADICIONAR pode.
      if (corpoAmigo.automatico &&
          (amigo.pedidosRecusados.includes(conta.id) ||
           conta.amigosRemovidos.includes(idLimpo))) {
        return responderJson(res, 200, { ok: true, estado: 'recusado',
          amigo: { id: amigo.id, nick: amigo.nick, online: estaOnline(amigo.id) },
          ...estadoAmigos(conta) });
      }
      conta.amigosRemovidos = conta.amigosRemovidos.filter(x => x !== idLimpo);
      if (conta.amigos.includes(idLimpo) && amigo.amigos.includes(conta.id))
        return responderJson(res, 409, { erro: amigo.nick + ' já está na sua lista de amigos.', ...estadoAmigos(conta) });
      // Ele já tinha pedido pra você: adicionar de volta = aceitar.
      if (conta.pedidosRecebidos.includes(idLimpo)) {
        aceitarAmizade(conta, amigo); salvarBancoAgora();
        log('👥 AMIZADE ACEITA:', conta.nick, 'e', amigo.nick, 'agora se veem na lista');
        enviarParaConta(amigo.id, { tipo: 'amizade-aceita', de: perfilPublico(conta) });
        return responderJson(res, 200, { ok: true, estado: 'aceito',
          amigo: { id: amigo.id, nick: amigo.nick, online: estaOnline(amigo.id) },
          ...estadoAmigos(conta) });
      }
      amigo.pedidosRecusados = amigo.pedidosRecusados.filter(x => x !== conta.id);
      if (!amigo.pedidosRecebidos.includes(conta.id)) {
        amigo.pedidosRecebidos.push(conta.id);
        log('👥 PEDIDO DE AMIZADE:', conta.nick, '->', amigo.nick, '- esperando aceite');
      }
      salvarBancoAgora();
      enviarParaConta(amigo.id, { tipo: 'pedido-amizade', de: perfilPublico(conta) });
      return responderJson(res, 200, { ok: true, estado: 'pendente',
        amigo: { id: amigo.id, nick: amigo.nick, online: estaOnline(amigo.id) },
        ...estadoAmigos(conta) });
    }
    if (req.method === 'POST' && rota === '/api/amigos/aceitar') {
      const { id } = await lerCorpo(req);
      const quem = contaPorId(String(id || '').trim());
      garantirCamposAmizade(conta);
      if (!quem || !conta.pedidosRecebidos.includes(quem.id))
        return responderJson(res, 404, { erro: 'Esse pedido de amizade não está mais pendente.', ...estadoAmigos(conta) });
      aceitarAmizade(conta, quem); salvarBancoAgora();
      log('👥 AMIZADE ACEITA:', conta.nick, 'aceitou', quem.nick, '- os dois se veem na lista');
      enviarParaConta(quem.id, { tipo: 'amizade-aceita', de: perfilPublico(conta) });
      return responderJson(res, 200, { ok: true, estado: 'aceito',
        amigo: { id: quem.id, nick: quem.nick, online: estaOnline(quem.id) },
        ...estadoAmigos(conta) });
    }
    if (req.method === 'POST' && rota === '/api/amigos/recusar') {
      const { id } = await lerCorpo(req);
      const quem = contaPorId(String(id || '').trim());
      garantirCamposAmizade(conta);
      if (!quem || !conta.pedidosRecebidos.includes(quem.id))
        return responderJson(res, 404, { erro: 'Esse pedido de amizade não está mais pendente.', ...estadoAmigos(conta) });
      conta.pedidosRecebidos = conta.pedidosRecebidos.filter(x => x !== quem.id);
      if (!conta.pedidosRecusados.includes(quem.id)) conta.pedidosRecusados.push(quem.id);
      salvarBancoAgora();
      log('👥 PEDIDO RECUSADO:', conta.nick, 'recusou o pedido de', quem.nick);
      return responderJson(res, 200, { ok: true, estado: 'recusado', ...estadoAmigos(conta) });
    }
    const remover = rota.match(/^\/api\/amigos\/(\d{8})$/);
    if (req.method === 'DELETE' && remover) {
      // Remover/cancelar vale pros DOIS lados e cancela pedido pendente.
      const outro = contaPorId(remover[1]);
      garantirCamposAmizade(conta);
      conta.amigos = conta.amigos.filter(id => id !== remover[1]);
      conta.pedidosRecebidos = conta.pedidosRecebidos.filter(id => id !== remover[1]);
      conta.pedidosEnviadosSemConta =
        conta.pedidosEnviadosSemConta.filter(x => x.id !== remover[1]);
      // Lápide: a lista antiga do perfil não recria quem foi removido.
      if (!conta.amigosRemovidos.includes(remover[1]))
        conta.amigosRemovidos.push(remover[1]);
      if (outro) {
        garantirCamposAmizade(outro);
        outro.amigos = outro.amigos.filter(id => id !== conta.id);
        outro.pedidosRecebidos = outro.pedidosRecebidos.filter(id => id !== conta.id);
        outro.pedidosEnviadosSemConta =
          outro.pedidosEnviadosSemConta.filter(x => x.id !== conta.id);
        if (!outro.amigosRemovidos.includes(conta.id))
          outro.amigosRemovidos.push(conta.id);
      }
      salvarBancoAgora();
      return responderJson(res, 200, { ok: true, ...estadoAmigos(conta) });
    }
    if (req.method === 'POST' && rota === '/api/convite') {
      const { paraId, codigoSala } = await lerCorpo(req);
      const resultado = enviarConvite(conta, String(paraId || ''), String(codigoSala || ''));
      return responderJson(res, resultado.ok ? 200 : 400, resultado);
    }

    return responderJson(res, 404, { erro: 'Rota não encontrada.' });
  } catch (e) {
    log('ERRO na requisição', req.method, rota, '-', e.message);
    return responderJson(res, 400, { erro: 'Pedido inválido.' });
  }
});

// ---------------- Convites ----------------
function enviarConvite(deConta, paraId, codigoSala) {
  const codigo = codigoSala.trim().toUpperCase();
  if (!/^[A-Z]{5}$/.test(codigo)) return { ok: false, erro: 'Código da sala inválido.' };
  const para = contaPorId(paraId);
  if (!para) return { ok: false, erro: 'Não achei nenhuma conta com esse ID.' };
  const convite = {
    tipo: 'convite', de: perfilPublico(deConta), codigoSala: codigo,
    enviadoEm: Date.now(), expira: Date.now() + VALIDADE_CONVITE_MS
  };
  if (estaOnline(para.id)) {
    enviarParaConta(para.id, convite);
    log('Convite de', deConta.nick, 'para', para.nick, '(online), sala', codigo);
    return { ok: true, entregue: 'agora' };
  }
  const lista = convitesPendentes.get(para.id) || [];
  lista.push(convite);
  convitesPendentes.set(para.id, lista.filter(c => c.expira > Date.now()));
  log('Convite de', deConta.nick, 'para', para.nick, '(offline, guardado por 15 min), sala', codigo);
  return { ok: true, entregue: 'quando abrir o jogo' };
}

// ---------------- WebSocket (implementação nativa) ----------------
// O Node não traz servidor WebSocket pronto, então implementamos o
// protocolo (RFC 6455) aqui mesmo: handshake, quadros com máscara do
// cliente, ping/pong, fechamento e mensagens em pedaços.
const GUID_WS = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

class ConexaoWS {
  constructor(socket, conta) {
    this.socket = socket;
    this.conta = conta;
    this.buffer = Buffer.alloc(0);
    this.fragmentos = [];
    this.salaCodigo = null;
    this.canais = new Set();
    this.clientId = null;
    this.jogadorOnlineId = null;
    this.viva = true;
    socket.on('data', dados => this.receber(dados));
    socket.on('close', () => this.encerrar());
    socket.on('error', () => this.encerrar());
  }
  receber(dados) {
    this.buffer = Buffer.concat([this.buffer, dados]);
    while (true) {
      if (this.buffer.length < 2) return;
      const b0 = this.buffer[0], b1 = this.buffer[1];
      const fim = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const mascarado = (b1 & 0x80) !== 0;
      let tamanho = b1 & 0x7f;
      let desloc = 2;
      if (tamanho === 126) {
        if (this.buffer.length < 4) return;
        tamanho = this.buffer.readUInt16BE(2); desloc = 4;
      } else if (tamanho === 127) {
        if (this.buffer.length < 10) return;
        const grande = this.buffer.readBigUInt64BE(2);
        if (grande > BigInt(MAX_MENSAGEM_WS)) return this.fechar();
        tamanho = Number(grande); desloc = 10;
      }
      if (tamanho > MAX_MENSAGEM_WS) return this.fechar();
      let mascara = null;
      if (mascarado) {
        if (this.buffer.length < desloc + 4) return;
        mascara = this.buffer.subarray(desloc, desloc + 4); desloc += 4;
      }
      if (this.buffer.length < desloc + tamanho) return;
      let carga = Buffer.from(this.buffer.subarray(desloc, desloc + tamanho));
      this.buffer = this.buffer.subarray(desloc + tamanho);
      if (mascara) for (let i = 0; i < carga.length; i++) carga[i] ^= mascara[i % 4];

      if (opcode === 0x8) return this.fechar();              // fechar
      if (opcode === 0x9) { this.enviarQuadro(0xA, carga); continue; } // ping -> pong
      if (opcode === 0xA) { this.viva = true; continue; }    // pong
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        this.fragmentos.push(carga);
        if (fim) {
          const completa = Buffer.concat(this.fragmentos);
          this.fragmentos = [];
          this.aoReceberMensagem(completa.toString('utf8'));
        }
      }
    }
  }
  enviarQuadro(opcode, carga) {
    if (this.socket.destroyed) return;
    const tamanho = carga.length;
    let cabecalho;
    if (tamanho < 126) {
      cabecalho = Buffer.from([0x80 | opcode, tamanho]);
    } else if (tamanho < 65536) {
      cabecalho = Buffer.alloc(4);
      cabecalho[0] = 0x80 | opcode; cabecalho[1] = 126;
      cabecalho.writeUInt16BE(tamanho, 2);
    } else {
      cabecalho = Buffer.alloc(10);
      cabecalho[0] = 0x80 | opcode; cabecalho[1] = 127;
      cabecalho.writeBigUInt64BE(BigInt(tamanho), 2);
    }
    try { this.socket.write(Buffer.concat([cabecalho, carga])); } catch (e) { /* conexão caiu */ }
  }
  enviar(objeto) { this.enviarQuadro(0x1, Buffer.from(JSON.stringify(objeto), 'utf8')); }
  fechar() {
    try { this.enviarQuadro(0x8, Buffer.alloc(0)); this.socket.end(); } catch (e) {}
    this.encerrar();
  }
  encerrar() {
    if (this.encerrada) return;
    this.encerrada = true;
    try { conexaoCaiuNasSalas(this); } catch (e) {}
    for (const ch of this.canais) {
      const assinantes = canais.get(ch);
      if (assinantes) { assinantes.delete(this); if (assinantes.size === 0) canais.delete(ch); }
    }
    this.canais.clear();
    removerJogadorOnline(this);
    if (!this.conta) return;
    sairDaSala(this);
    const conjunto = presenca.get(this.conta.id);
    if (conjunto) {
      conjunto.delete(this);
      if (conjunto.size === 0) {
        presenca.delete(this.conta.id);
        avisarPresenca(this.conta, false);
      }
    }
  }
  aoReceberMensagem(texto) {
    let msg;
    try { msg = JSON.parse(texto); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    // Protocolo de canais do jogo atual (sala/presença/convite).
    if (msg.t === 'hello-net') {
      this.clientId = String(msg.clientId || '').slice(0, 64);
      assinarCanais(this, msg.channels);
      // Conexão de presença do jogo atual: o ID vem no clientId
      // ("ala-presenca-<ID>-<n>"). Sala/convidado/anfitrião usam
      // outras conexões e não contam de novo.
      const presencaJogo = this.clientId.match(/^ala-presenca-(\d{8})-\d+$/);
      if (presencaJogo) registrarJogadorOnline(this, presencaJogo[1]);
      this.enviar({ t: 'ready' });
      return;
    }
    if (msg.t === 'subscribe') { assinarCanais(this, msg.channels); return; }
    if (msg.t === 'ping') { this.enviar({ t: 'pong' }); return; }
    if (typeof msg.ch === 'string' && 'msg' in msg) {
      // Publicação da própria presença: traz o nick e avisa
      // online/offline. Heartbeat repetido não gera log novo;
      // só a entrada e a saída são anunciadas.
      const presencaJogo = String(this.clientId || '')
        .match(/^ala-presenca-(\d{8})-\d+$/);
      if (presencaJogo && msg.ch.startsWith('arenalagoazul/p/') &&
          msg.msg && typeof msg.msg === 'object' && msg.msg.t === 'presence') {
        if (msg.msg.online) {
          registrarJogadorOnline(this, presencaJogo[1], msg.msg.nick);
        } else {
          removerJogadorOnline(this);
        }
      }
      publicarCanal(this, msg.ch, msg.msg, !!msg.retain);
      return;
    }
    if (!this.conta || typeof msg.tipo !== 'string') return;
    const conta = this.conta;
    switch (msg.tipo) {
      case 'ping':
        this.enviar({ tipo: 'pong' });
        break;
      case 'amigos':
        this.enviar({ tipo: 'amigos', ...estadoAmigos(conta) });
        break;
      case 'convite': {
        const resultado = enviarConvite(conta, String(msg.paraId || ''), String(msg.codigoSala || ''));
        this.enviar({ tipo: 'convite-resultado', ...resultado });
        break;
      }
      case 'convite-resposta': {
        const para = contaPorId(String(msg.paraId || ''));
        if (para) enviarParaConta(para.id, {
          tipo: 'convite-resposta', de: perfilPublico(conta),
          aceitou: !!msg.aceitou, codigoSala: String(msg.codigoSala || '')
        });
        break;
      }
      case 'sala-criar': {
        sairDaSala(this);
        const codigo = gerarCodigoSala();
        salas.set(codigo, { codigo, anfitriaoId: conta.id, membros: new Map([[conta.id, this]]) });
        this.salaCodigo = codigo;
        log('Sala criada:', codigo, 'por', conta.nick);
        this.enviar({ tipo: 'sala-criada', codigoSala: codigo, anfitriao: perfilPublico(conta) });
        break;
      }
      case 'sala-entrar': {
        const codigo = String(msg.codigoSala || '').trim().toUpperCase();
        const sala = salas.get(codigo);
        if (!sala) { this.enviar({ tipo: 'erro', erro: 'Sala não encontrada. Confere o código.' }); break; }
        sairDaSala(this);
        sala.membros.set(conta.id, this);
        this.salaCodigo = codigo;
        const membros = [...sala.membros.keys()].map(id => perfilPublico(contaPorId(id)));
        log(conta.nick, 'entrou na sala', codigo);
        this.enviar({ tipo: 'sala-entrou', codigoSala: codigo, anfitriaoId: sala.anfitriaoId, membros });
        for (const [id, conexao] of sala.membros) {
          if (id !== conta.id) conexao.enviar({ tipo: 'sala-membro-entrou', membro: perfilPublico(conta), membros });
        }
        break;
      }
      case 'sala-msg': {
        // Retransmissão da partida: passa a mensagem para os outros da sala.
        const sala = salas.get(this.salaCodigo);
        if (!sala) break;
        for (const [id, conexao] of sala.membros) {
          if (id !== conta.id) conexao.enviar({ tipo: 'sala-msg', de: perfilPublico(conta), dados: msg.dados });
        }
        break;
      }
      case 'sala-sair':
        sairDaSala(this);
        this.enviar({ tipo: 'sala-saiu' });
        break;
    }
  }
}

function sairDaSala(conexao) {
  const codigo = conexao.salaCodigo;
  if (!codigo) return;
  conexao.salaCodigo = null;
  const sala = salas.get(codigo);
  if (!sala) return;
  sala.membros.delete(conexao.conta.id);
  const membros = [...sala.membros.keys()].map(id => perfilPublico(contaPorId(id)));
  for (const outra of sala.membros.values()) {
    outra.enviar({ tipo: 'sala-membro-saiu', membro: perfilPublico(conexao.conta), membros });
  }
  if (sala.membros.size === 0) {
    salas.delete(codigo);
    log('Sala fechada:', codigo);
  } else if (sala.anfitriaoId === conexao.conta.id) {
    // Anfitrião saiu: o próximo membro vira anfitrião da sala.
    sala.anfitriaoId = [...sala.membros.keys()][0];
    const novo = contaPorId(sala.anfitriaoId);
    for (const outra of sala.membros.values()) {
      outra.enviar({ tipo: 'sala-novo-anfitriao', anfitriao: perfilPublico(novo) });
    }
    log('Sala', codigo, '- novo anfitrião:', novo.nick);
  }
}

function enviarParaConta(contaId, objeto) {
  const conjunto = presenca.get(contaId);
  if (!conjunto) return;
  for (const conexao of conjunto) conexao.enviar(objeto);
}
function avisarPresenca(conta, online) {
  // Avisa quem tem esta conta na lista de amigos.
  for (const outra of banco.contas) {
    if (outra.amigos.includes(conta.id) && estaOnline(outra.id)) {
      enviarParaConta(outra.id, { tipo: 'presenca', id: conta.id, nick: conta.nick, online });
    }
  }
}

servidor.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  // O jogo atual conecta direto no endereço do servidor (sem /ws e sem
  // token) e fala pelo protocolo de canais. Com token válido, entra
  // também o modo conta/amigos/presença deste servidor.
  const conta = contaDaSessao(tokenDaRequisicao(req, url));
  const chave = req.headers['sec-websocket-key'];
  if (!chave) { socket.destroy(); return; }
  const aceite = crypto.createHash('sha1').update(chave + GUID_WS).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + aceite + '\r\n\r\n'
  );
  socket.setNoDelay(true);
  const conexao = new ConexaoWS(socket, conta);
  if (!conta) return; // modo canais: espera o hello-net do jogo
  const eraOffline = !estaOnline(conta.id);
  if (!presenca.has(conta.id)) presenca.set(conta.id, new Set());
  presenca.get(conta.id).add(conexao);
  registrarJogadorOnline(conexao, conta.id, conta.nick);
  if (eraOffline) avisarPresenca(conta, true);
  conexao.enviar({ tipo: 'bem-vindo', ...perfilPublico(conta), ...estadoAmigos(conta) });
  // Entrega convites guardados enquanto estava offline (dentro dos 15 min).
  const pendentes = (convitesPendentes.get(conta.id) || []).filter(c => c.expira > Date.now());
  convitesPendentes.delete(conta.id);
  for (const convite of pendentes) conexao.enviar(convite);
});

// Ping de manutenção: derruba conexão morta para a bolinha não mentir.
setInterval(() => {
  const todas = new Set();
  for (const conjunto of presenca.values()) for (const c of conjunto) todas.add(c);
  for (const conjunto of canais.values()) for (const c of conjunto) todas.add(c);
  for (const conexao of todas) {
    if (!conexao.viva) { conexao.fechar(); continue; }
    conexao.viva = false;
    conexao.enviarQuadro(0x9, Buffer.alloc(0));
  }
  // Limpa sessões vencidas de vez em quando.
  const antes = banco.sessoes.length;
  banco.sessoes = banco.sessoes.filter(s => s.expira > Date.now());
  if (banco.sessoes.length !== antes) salvarBanco();
}, 30000).unref();


// ============================================================
//  Atualização automática do servidor e do jogo (public)
// ============================================================
function baixarUrl(url, limiteBytes, redirecionamentos) {
  return new Promise((resolve, reject) => {
    let alvo;
    try { alvo = new URL(url); } catch (e) { return reject(new Error('URL inválida: ' + url)); }
    const separador = alvo.search ? '&' : '?';
    alvo = new URL(alvo.href + separador + 't=' + Date.now()); // sem cache velho
    const lib = alvo.protocol === 'https:' ? https : http;
    const req = lib.get(alvo, { headers: { 'User-Agent': 'ArenaLagoAzulServidor/' + VERSAO_SERVIDOR } }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if ((redirecionamentos || 0) >= 5) return reject(new Error('redirecionamentos demais'));
        return resolve(baixarUrl(new URL(res.headers.location, alvo).href, limiteBytes, (redirecionamentos || 0) + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' em ' + url));
      }
      const partes = []; let tamanho = 0;
      res.on('data', pedaco => {
        tamanho += pedaco.length;
        if (tamanho > limiteBytes) { req.destroy(); reject(new Error('arquivo grande demais: ' + url)); return; }
        partes.push(pedaco);
      });
      res.on('end', () => resolve(Buffer.concat(partes)));
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error('tempo esgotado baixando ' + url)));
    req.on('error', reject);
  });
}
function compararVersoes(a, b) {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
function fazerBackup(arquivo, rotulo) {
  if (!fs.existsSync(arquivo)) return null;
  const pasta = path.join(PASTA_DADOS, 'backups');
  fs.mkdirSync(pasta, { recursive: true });
  const carimbo = new Date().toISOString().replace(/[:.]/g, '-');
  const destino = path.join(pasta,
    path.basename(arquivo) + '.' + rotulo + '-' + carimbo + '.bak');
  fs.copyFileSync(arquivo, destino);
  // Guarda só os 5 backups mais novos de cada arquivo.
  const prefixo = path.basename(arquivo) + '.';
  const antigos = fs.readdirSync(pasta)
    .filter(nome => nome.startsWith(prefixo) && nome.endsWith('.bak')).sort();
  while (antigos.length > 5) {
    try { fs.unlinkSync(path.join(pasta, antigos.shift())); } catch (e) {}
  }
  return destino;
}
function gravarAtomico(arquivo, conteudo) {
  const tmp = arquivo + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, conteudo);
  fs.renameSync(tmp, arquivo);
}
function reiniciarServidor(motivo) {
  log('Reiniciando o servidor (' + motivo + ')...');
  try { salvarBancoAgora(); } catch (e) { log('ERRO ao salvar antes de reiniciar:', e.message); }
  if (process.env.ARENA_SUPERVISOR === 'filho') {
    // Tem vigia: sair com 42 e ele religa na hora, já no código
    // novo. Nada de janela esperando tecla.
    let saiu = false;
    const sair = () => { if (!saiu) { saiu = true; process.exit(42); } };
    try {
      servidor.close(sair);
      if (servidor.closeAllConnections) servidor.closeAllConnections();
    } catch (e) { sair(); }
    setTimeout(sair, 3000).unref();
    return;
  }
  const ambiente = { ...process.env };
  delete ambiente.ARENA_EXTERNO_CARREGADO; // o novo processo decide de novo
  const args = ehExecutavel() ? [] : [ARQUIVO_SERVIDOR];
  let jaReiniciou = false;
  const ligarNovo = () => {
    if (jaReiniciou) return; jaReiniciou = true;
    try {
      const filho = spawn(process.execPath, args, {
        detached: true, stdio: 'inherit', cwd: pastaBase(), env: ambiente
      });
      filho.unref();
    } catch (e) { log('ERRO ao religar o servidor:', e.message); }
    setTimeout(() => process.exit(0), 300);
  };
  try {
    servidor.close(ligarNovo);
    if (servidor.closeAllConnections) servidor.closeAllConnections();
  } catch (e) { ligarNovo(); }
  setTimeout(ligarNovo, 3000).unref(); // se algo travar o fechamento
}
async function atualizarJogoPublico(info) {
  const urlVersaoJogo = info.jogoVersao || (REPO_RAW + '/versao.json');
  const urlHtmlJogo = info.jogoHtml || (REPO_RAW + '/arena-lago-azul.html');
  const versaoNova = JSON.parse((await baixarUrl(urlVersaoJogo, 64 * 1024)).toString('utf8'));
  let buildAtual = 0;
  try {
    buildAtual = JSON.parse(fs.readFileSync(path.join(PASTA_PUBLIC, 'versao.json'), 'utf8')).build || 0;
  } catch (e) { /* sem versao.json local: baixa */ }
  if (!(versaoNova.build > buildAtual)) return false;
  const html = await baixarUrl(urlHtmlJogo, 16 * 1024 * 1024);
  if (html.length < 100 * 1024 || !/arena lago azul/i.test(html.toString('utf8', 0, 200000))) {
    throw new Error('HTML do jogo baixado não parece ser o Arena Lago Azul');
  }
  fazerBackup(path.join(PASTA_PUBLIC, 'arena-lago-azul.html'), 'jogo-build-' + buildAtual);
  gravarAtomico(path.join(PASTA_PUBLIC, 'arena-lago-azul.html'), html);
  gravarAtomico(path.join(PASTA_PUBLIC, 'versao.json'),
    JSON.stringify(versaoNova, null, 2) + '\n');
  log('Jogo atualizado na pasta public:', versaoNova.versao, 'build', versaoNova.build);
  return true;
}
let conferindoAtualizacao = false;
async function verificarAtualizacoes() {
  if (!ATUALIZACAO_LIGADA || conferindoAtualizacao) return;
  conferindoAtualizacao = true;
  try {
    const info = JSON.parse((await baixarUrl(URL_VERSAO_SERVIDOR, 64 * 1024)).toString('utf8'));
    // Jogo (public) primeiro: não precisa reiniciar.
    try { await atualizarJogoPublico(info); }
    catch (e) { log('Atualização do jogo (public) falhou:', e.message); }

    const buildNovo = parseInt(info.buildServidor, 10) || 0;
    const versaoNova = info.versaoServidor || '0';
    const temNova = buildNovo > BUILD_SERVIDOR ||
      (buildNovo === BUILD_SERVIDOR && compararVersoes(versaoNova, VERSAO_SERVIDOR) > 0);
    if (!temNova) return;
    log('Atualização do servidor encontrada:', VERSAO_SERVIDOR, '->', versaoNova,
      '(build', BUILD_SERVIDOR, '->', buildNovo + '). Baixando...');
    const codigo = await baixarUrl(info.servidor || (REPO_RAW + '/servidor.js'), 2 * 1024 * 1024);
    const texto = codigo.toString('utf8');
    if (!texto.includes('ARENA LAGO AZUL') || !texto.includes('VERSAO_SERVIDOR')) {
      throw new Error('servidor.js baixado não parece ser deste servidor');
    }
    const achouVersao = texto.match(/VERSAO_SERVIDOR\s*=\s*'([^']+)'/);
    const achouBuild = texto.match(/BUILD_SERVIDOR\s*=\s*(\d+)/);
    if (!achouVersao || compararVersoes(achouVersao[1], versaoNova) !== 0 ||
        !achouBuild || parseInt(achouBuild[1], 10) !== buildNovo) {
      throw new Error('versão dentro do servidor.js não bate com o servidor-versao.json');
    }
    if (info.sha256Servidor) {
      const hash = crypto.createHash('sha256').update(codigo).digest('hex');
      if (hash !== String(info.sha256Servidor).toLowerCase()) {
        throw new Error('sha256 do servidor.js não confere; atualização cancelada');
      }
    }
    // Valida a sintaxe (embrulhado como módulo, igual ao Node roda).
    new vm.Script('(function (exports, require, module, __filename, __dirname) {\n' +
      texto + '\n})', { filename: 'servidor.js' });
    const backup = fazerBackup(ARQUIVO_SERVIDOR, 'servidor-' + VERSAO_SERVIDOR);
    gravarAtomico(ARQUIVO_SERVIDOR, codigo);
    // Marcador: se a versão nova não ligar em 2 tentativas, o
    // lançador restaura este backup sozinho.
    gravarAtomico(ARQUIVO_MARCADOR_ATUALIZACAO, JSON.stringify({
      de: VERSAO_SERVIDOR, para: versaoNova, build: buildNovo,
      backup, tentativas: 0, quando: new Date().toISOString()
    }, null, 2));
    log('Servidor atualizado para', versaoNova + '. Backup do antigo em', backup);
    reiniciarServidor('atualização para ' + versaoNova);
  } catch (e) {
    log('Conferência de atualização falhou (segue na versão atual):', e.message);
  } finally {
    conferindoAtualizacao = false;
  }
}
function agendarAtualizacoes() {
  if (!ATUALIZACAO_LIGADA) {
    log('Atualização automática desligada (ARENA_ATUALIZAR=0).');
    return;
  }
  setTimeout(verificarAtualizacoes, ESPERA_PRIMEIRA_CONFERENCIA_MS).unref();
  setInterval(verificarAtualizacoes, INTERVALO_ATUALIZACAO_MS).unref();
  log('Atualização automática ligada: confere ao ligar e a cada',
    Math.round(INTERVALO_ATUALIZACAO_MS / 60000), 'minuto(s).');
}

let tentativasDePorta = 0;
function ligarServidor() {
  servidor.listen(PORTA, HOST, () => {
  log('==================================================');
  log(' ARENA LAGO AZUL - servidor dedicado ligado (servidor ' + VERSAO_SERVIDOR + ', build ' + BUILD_SERVIDOR + ')');
  log(' Porta:', PORTA, '| Dados em:', PASTA_DADOS);
  log(' Página de status: http://localhost:' + PORTA + '/');
  log(' Jogo:             http://localhost:' + PORTA + '/jogo');
  log(' Jogadores registrados:', listaJogadoresRegistrados().length,
    '| Online agora:', totalOnline());
  log(' Para parar: Ctrl+C (ou feche a janela)');
  log('==================================================');
  // Ligou de verdade: confirma a atualização e apaga o marcador.
  try { fs.unlinkSync(ARQUIVO_MARCADOR_ATUALIZACAO); } catch (e) {}
  agendarAtualizacoes();
  });
}
servidor.on('error', erro => {
  // No reinício da atualização, o processo antigo pode demorar
  // um instante para soltar a porta: tenta de novo por ~15s.
  if (erro.code === 'EADDRINUSE' && tentativasDePorta < 30) {
    tentativasDePorta++;
    setTimeout(ligarServidor, 500);
    return;
  }
  log('ERRO no servidor:', erro.message);
  process.exit(1);
});
ligarServidor();

for (const sinal of ['SIGINT', 'SIGTERM']) {
  process.on(sinal, () => {
    log('Desligando e salvando os dados...');
    try { salvarBancoAgora(); } catch (e) {}
    process.exit(0);
  });
}


// Se algo inesperado derrubar o servidor, salva e sai: o vigia
// religa sozinho em segundos. Sem vigia, pelo menos não fica
// uma janela travada esperando alguém apertar uma tecla.
process.on('uncaughtException', erro => {
  try { log('ERRO inesperado (o vigia vai religar):', erro && erro.stack || erro); } catch (e) {}
  try { salvarBancoAgora(); } catch (e) {}
  process.exit(1);
});
process.on('unhandledRejection', erro => {
  try { log('ERRO inesperado (promessa; o vigia vai religar):', erro && erro.stack || erro); } catch (e) {}
  try { salvarBancoAgora(); } catch (e) {}
  process.exit(1);
});
