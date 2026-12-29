#!/usr/bin/env bash
# ============================================================
#  ARENA LAGO AZUL - Instalador do servidor no Linux (Ubuntu)
#  Andrade Games
# ------------------------------------------------------------
#  O que este script faz (pode rodar de novo sem medo, ele
#  NAO apaga as contas/dados que ja estiverem no servidor):
#   1. Instala o Node.js LTS se ainda nao tiver
#   2. Cria a pasta /opt/arena-lago-azul (dados preservados)
#   3. Baixa servidor.js, servidor-versao.json e o jogo
#      (public/) do GitHub kinhos91-bit/arena-lago-azul
#   4. Cria o servico systemd "arena-lago-azul" que liga
#      sozinho com o servidor e religa se cair
#   5. Libera a porta 8080 no ufw (se o ufw existir)
#   6. Liga o servidor e mostra o endereco de status
#
#  Como usar (como root, no console/SSH da VPS):
#    bash instalar-servidor-linux.sh
# ============================================================
set -euo pipefail

PASTA="/opt/arena-lago-azul"
BASE="https://raw.githubusercontent.com/kinhos91-bit/arena-lago-azul/main"
PORTA="8080"

echo "=== Arena Lago Azul: instalando servidor Linux ==="

# Precisa ser root (ou rodar com sudo)
if [ "$(id -u)" -ne 0 ]; then
  echo "ERRO: rode como root ou com sudo:  sudo bash instalar-servidor-linux.sh"
  exit 1
fi

# 1) Node.js LTS, so se nao tiver
if command -v node >/dev/null 2>&1; then
  echo "Node ja instalado: $(node --version)"
else
  echo "Instalando Node.js LTS..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  # Repositorio oficial do NodeSource (LTS atual)
  curl -fsSL https://deb.nodesource.com/setup_lts.x | bash -
  apt-get install -y nodejs
  echo "Node instalado: $(node --version)"
fi

# curl tambem e usado para baixar os arquivos do jogo
if ! command -v curl >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y && apt-get install -y curl ca-certificates
fi

# 2) Pastas (dados/ NUNCA e apagada: contas ficam la)
mkdir -p "$PASTA/dados" "$PASTA/public"

# 3) Baixa os arquivos do GitHub (para arquivo temporario e
#    so troca se o download der certo, para nao quebrar nada)
baixar() {
  # $1 = nome no GitHub, $2 = destino
  echo "Baixando $1 ..."
  curl -fsSL "$BASE/$1" -o "$2.tmp"
  mv -f "$2.tmp" "$2"
}
baixar "servidor.js"          "$PASTA/servidor.js"
baixar "servidor-versao.json" "$PASTA/servidor-versao.json"
baixar "arena-lago-azul.html" "$PASTA/public/arena-lago-azul.html"
baixar "versao.json"          "$PASTA/public/versao.json"

# Confere se o servidor baixado esta integro (sintaxe)
node --check "$PASTA/servidor.js"

# 4) Servico systemd: liga com a maquina, religa se cair
cat > /etc/systemd/system/arena-lago-azul.service <<EOF
[Unit]
Description=Arena Lago Azul - servidor dedicado (Andrade Games)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$PASTA
Environment=PORT=$PORTA
Environment=HOST=0.0.0.0
Environment=ARENA_DADOS=$PASTA/dados
Environment=ARENA_PUBLIC=$PASTA/public
ExecStart=$(command -v node) $PASTA/servidor.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# 5) Porta 8080 no firewall ufw, se ele existir
if command -v ufw >/dev/null 2>&1; then
  ufw allow "$PORTA/tcp" >/dev/null 2>&1 || true
  echo "Porta $PORTA liberada no ufw."
fi

# 6) Liga (ou religa) o servico
systemctl daemon-reload
systemctl enable arena-lago-azul >/dev/null 2>&1 || true
systemctl restart arena-lago-azul

# Espera o servidor responder
echo "Esperando o servidor responder..."
OK=""
for i in $(seq 1 15); do
  if curl -fsS -m 3 "http://127.0.0.1:$PORTA/status" >/dev/null 2>&1; then
    OK="sim"; break
  fi
  sleep 1
done

IP="$(curl -fsS -m 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"

echo ""
if [ -n "$OK" ]; then
  echo "PRONTO! Servidor Arena Lago Azul no ar."
else
  echo "Servico ligado, mas ainda nao respondeu. Veja o log:"
  echo "  journalctl -u arena-lago-azul -n 50 --no-pager"
fi
echo "Status:  http://$IP:$PORTA/status"
echo "Jogo:    http://$IP:$PORTA/jogo"
echo ""
echo "Comandos uteis:"
echo "  systemctl status arena-lago-azul    (ver se esta rodando)"
echo "  journalctl -u arena-lago-azul -f    (ver o log ao vivo)"
echo "  systemctl restart arena-lago-azul   (religar)"
echo ""
echo "Ele atualiza sozinho pelo GitHub a cada 1 hora e liga"
echo "sozinho quando a VPS reiniciar. As contas ficam em"
echo "$PASTA/dados e nao sao apagadas ao rodar este script de novo."
