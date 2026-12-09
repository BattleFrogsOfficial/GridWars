#!/usr/bin/env bash
# Makes the certificates for HTTPS on your local network (phones only allow the camera on HTTPS).
#
#   certs/ca.crt      your own little certificate authority: install this ONCE on each phone
#   certs/server.crt  the Pi's certificate, signed by that authority
#
# Run it again whenever the Pi's IP address changes: the authority is kept, so phones that
# already trust it keep working. Extra names or IPs can be given as arguments:
#   tools/make-certs.sh 192.168.1.50 sorcerers-duel.local
set -euo pipefail
# Git Bash / MSYS on Windows rewrites arguments that look like Unix paths, which mangles the
# certificate names below ("/CN=…" became "C:/Program Files/Git/CN=…"): turn that off.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
cd "$(dirname "$0")/.."
mkdir -p certs
cd certs

if [ ! -f ca.key ] || [ ! -f ca.crt ]; then     # (also redo a half-made authority from a failed run)
  echo "Creating the game's certificate authority (certs/ca.crt)…"
  openssl genrsa -out ca.key 2048 2>/dev/null
  openssl req -x509 -new -key ca.key -sha256 -days 3650 -out ca.crt \
    -subj "/CN=Sorcerers Duel Local CA/O=The Sorcerers Duel" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
fi

# Names the server answers to: localhost, this machine's name, every LAN IPv4, plus arguments.
dns=("localhost" "$(hostname)" "$(hostname).local")
ips=("127.0.0.1")
# (asked of Node, which the game needs anyway: works on Linux, macOS and Windows Git Bash alike)
lan=$(node -e 'for (const l of Object.values(require("os").networkInterfaces())) for (const a of l) if (a.family === "IPv4" && !a.internal) console.log(a.address)' 2>/dev/null || hostname -I 2>/dev/null || true)
for ip in $lan; do
  [[ "$ip" == *.*.*.* ]] && ips+=("$ip")
done
for extra in "$@"; do
  if [[ "$extra" =~ ^[0-9.]+$ ]]; then ips+=("$extra"); else dns+=("$extra"); fi
done
san=""
for n in "${dns[@]}"; do san+="DNS:$n,"; done
for n in "${ips[@]}"; do san+="IP:$n,"; done
san="${san%,}"

# iPhones reject server certificates valid for more than 825 days or without serverAuth/SAN.
openssl genrsa -out server.key 2048 2>/dev/null
openssl req -new -key server.key -out server.csr -subj "/CN=The Sorcerers Duel"
cat > server.ext <<EOF
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$san
EOF
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 825 -sha256 -extfile server.ext 2>/dev/null
rm -f server.csr server.ext
chmod 600 ca.key server.key

echo "Done. The server certificate covers: ${san//,/ }"
echo "Restart the server (npm start); phones install the authority from http://<pi-address>:3000/"
