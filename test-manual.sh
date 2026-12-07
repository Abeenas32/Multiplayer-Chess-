#!/usr/bin/env bash
# Manual API Testing Script for Chess Backend
# Run: chmod +x test-manual.sh && ./test-manual.sh

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
WS_URL="${WS_URL:-ws://localhost:3000/ws}"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Store tokens
ACCESS_TOKEN=""
REFRESH_TOKEN=""
USER_ID=""
GAME_ID=""
OPPONENT_ID=""

log() { echo -e "${BLUE}[INFO]${NC} $*"; }
success() { echo -e "${GREEN}[OK]${NC} $*"; }
fail() { echo -e "${RED}[FAIL]${NC} $*"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }

# ============================================================
# HEALTH & METRICS
# ============================================================
test_health() {
  log "Testing GET /health"
  curl -s -w "\nHTTP %{http_code}" "$BASE_URL/health" | jq .
}

test_metrics() {
  log "Testing GET /metrics"
  curl -s -w "\nHTTP %{http_code}" "$BASE_URL/metrics" | jq .
}

# ============================================================
# AUTH ROUTES
# ============================================================
test_register() {
  log "Testing POST /auth/register"
  response=$(curl -s -w "\nHTTP %{http_code}" -X POST "$BASE_URL/auth/register" \
    -H "Content-Type: application/json" \
    -d '{"username":"testuser_'$(date +%s)'","password":"Test123!"}')

  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .

  if [[ "$http_code" == "201" ]]; then
    ACCESS_TOKEN=$(echo "$body" | jq -r .accessToken)
    REFRESH_TOKEN=$(echo "$body" | jq -r .refreshToken)
    success "Registered! Access token saved."
  else
    fail "Registration failed"
  fi
}

test_login() {
  log "Testing POST /auth/login"
  # Use a known test user or register first
  response=$(curl -s -w "\nHTTP %{http_code}" -X POST "$BASE_URL/auth/login" \
    -H "Content-Type: application/json" \
    -d '{"username":"testuser","password":"Test123!"}')

  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .

  if [[ "$http_code" == "200" ]]; then
    ACCESS_TOKEN=$(echo "$body" | jq -r .accessToken)
    REFRESH_TOKEN=$(echo "$body" | jq -r .refreshToken)
    success "Logged in! Tokens saved."
  else
    warn "Login failed (user may not exist). Try register first."
  fi
}

test_guest() {
  log "Testing POST /auth/guest"
  response=$(curl -s -w "\nHTTP %{http_code}" -X POST "$BASE_URL/auth/guest" \
    -H "Content-Type: application/json" \
    -d '{}')

  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .

  if [[ "$http_code" == "201" ]]; then
    ACCESS_TOKEN=$(echo "$body" | jq -r .accessToken)
    REFRESH_TOKEN=$(echo "$body" | jq -r .refreshToken)
    success "Guest created! Tokens saved."
  else
    fail "Guest creation failed"
  fi
}

test_refresh() {
  log "Testing POST /auth/refresh"
  if [[ -z "$REFRESH_TOKEN" ]]; then
    warn "No refresh token available. Run login/guest/register first."
    return
  fi

  response=$(curl -s -w "\nHTTP %{http_code}" -X POST "$BASE_URL/auth/refresh" \
    -H "Content-Type: application/json" \
    -d "{\"refreshToken\":\"$REFRESH_TOKEN\"}")

  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .

  if [[ "$http_code" == "200" ]]; then
    ACCESS_TOKEN=$(echo "$body" | jq -r .accessToken)
    REFRESH_TOKEN=$(echo "$body" | jq -r .refreshToken)
    success "Token refreshed! New tokens saved."
  else
    fail "Token refresh failed"
  fi
}

test_logout() {
  log "Testing POST /auth/logout"
  if [[ -z "$REFRESH_TOKEN" ]] || [[ -z "$ACCESS_TOKEN" ]]; then
    warn "No tokens available. Run login first."
    return
  fi

  response=$(curl -s -w "\nHTTP %{http_code}" -X POST "$BASE_URL/auth/logout" \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer $ACCESS_TOKEN" \
    -d "{\"refreshToken\":\"$REFRESH_TOKEN\"}")

  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .

  if [[ "$http_code" == "200" ]]; then
    success "Logged out successfully"
    ACCESS_TOKEN=""
    REFRESH_TOKEN=""
  else
    fail "Logout failed"
  fi
}

# ============================================================
# USER ROUTES
# ============================================================
test_get_user() {
  log "Testing GET /users/:id"
  local target_id="${1:-$USER_ID}"

  if [[ -z "$target_id" ]]; then
    warn "No user ID provided. Usage: test_get_user <user_id>"
    return
  fi

  response=$(curl -s -w "\nHTTP %{http_code}" "$BASE_URL/users/$target_id")
  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .
}

test_get_user_games() {
  log "Testing GET /users/:id/games"
  local target_id="${1:-$USER_ID}"
  local cursor="${2:-}"
  local limit="${3:-20}"

  if [[ -z "$target_id" ]]; then
    warn "No user ID provided. Usage: test_get_user_games <user_id> [cursor] [limit]"
    return
  fi

  local url="$BASE_URL/users/$target_id/games?limit=$limit"
  [[ -n "$cursor" ]] && url="$url&cursor=$cursor"

  response=$(curl -s -w "\nHTTP %{http_code}" "$url")
  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .
}

# ============================================================
# GAME ROUTES
# ============================================================
test_get_game() {
  log "Testing GET /games/:id"
  local target_id="${1:-$GAME_ID}"

  if [[ -z "$target_id" ]]; then
    warn "No game ID provided. Usage: test_get_game <game_id>"
    return
  fi

  response=$(curl -s -w "\nHTTP %{http_code}" "$BASE_URL/games/$target_id")
  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .
}

test_get_pgn() {
  log "Testing GET /games/:id/pgn"
  local target_id="${1:-$GAME_ID}"

  if [[ -z "$target_id" ]]; then
    warn "No game ID provided. Usage: test_get_pgn <game_id>"
    return
  fi

  response=$(curl -s -w "\nHTTP %{http_code}" "$BASE_URL/games/$target_id/pgn")
  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  if [[ "$http_code" == "200" ]]; then
    echo "$body"
    success "PGN downloaded"
  else
    echo "$body" | jq .
  fi
}

# ============================================================
# LEADERBOARD
# ============================================================
test_leaderboard() {
  log "Testing GET /leaderboard"
  local bucket="${1:-blitz}"

  response=$(curl -s -w "\nHTTP %{http_code}" "$BASE_URL/leaderboard?bucket=$bucket")
  http_code=$(echo "$response" | tail -1 | awk '{print $2}')
  body=$(echo "$response" | head -n -1)

  echo "$body" | jq .
}

# ============================================================
# VALIDATION TESTS
# ============================================================
test_validation_errors() {
  log "Testing validation errors..."

  echo "--- Invalid UUID ---"
  curl -s "$BASE_URL/users/not-a-uuid" | jq .

  echo "--- Missing register fields ---"
  curl -s -X POST "$BASE_URL/auth/register" -H "Content-Type: application/json" -d '{}' | jq .

  echo "--- Weak password ---"
  curl -s -X POST "$BASE_URL/auth/register" -H "Content-Type: application/json" -d '{"username":"test","password":"weak"}' | jq .

  echo "--- Invalid bucket ---"
  curl -s "$BASE_URL/leaderboard?bucket=invalid" | jq .

  echo "--- Invalid limit ---"
  curl -s "$BASE_URL/users/$(uuidgen)/games?limit=999" | jq .
}

# ============================================================
# WEBSOCKET TEST (requires wscat: npm install -g wscat)
# ============================================================
test_websocket() {
  log "WebSocket test - requires wscat installed"
  log "Run manually:"
  echo "  wscat -c $WS_URL"
  echo ""
  echo "Then send these messages:"
  echo '  {"type":"auth","token":"'$ACCESS_TOKEN'"}'
  echo '  {"type":"queue.join","timeControl":"blitz"}'
  echo '  {"type":"game.join","gameId":"<GAME_ID_FROM_MATCH>"}'
  echo '  {"type":"game.move","gameId":"<GAME_ID>","move":"e2e4","ply":1}'
  echo '  {"type":"game.resign","gameId":"<GAME_ID>"}'
  echo '  {"type":"game.draw.offer","gameId":"<GAME_ID>"}'
  echo '  {"type":"game.draw.accept","gameId":"<GAME_ID>"}'
  echo '  {"type":"game.draw.decline","gameId":"<GAME_ID>"}'
  echo '  {"type":"queue.leave"}'
  echo '  {"type":"ping","ts":'$(date +%s)'}'
}

# ============================================================
# FULL FLOW TEST
# ============================================================
test_full_flow() {
  log "=== FULL AUTH FLOW ==="
  test_register
  sleep 1
  test_get_user
  sleep 1
  test_refresh
  sleep 1
  test_logout

  log "=== GUEST FLOW ==="
  test_guest
  sleep 1
  test_get_user
  sleep 1
  test_logout

  log "=== LEADERBOARD ==="
  test_leaderboard blitz
  test_leaderboard bullet
  test_leaderboard rapid

  log "=== VALIDATION ==="
  test_validation_errors
}

# ============================================================
# MENU
# ============================================================
show_menu() {
  echo ""
  echo "=========================================="
  echo "  Chess Backend Manual Test Menu"
  echo "=========================================="
  echo "  Base URL: $BASE_URL"
  echo "  WS URL:   $WS_URL"
  echo ""
  echo "  HEALTH:"
  echo "    1) Health check"
  echo "    2) Metrics"
  echo ""
  echo "  AUTH:"
  echo "    3) Register"
  echo "    4) Login"
  echo "    5) Guest"
  echo "    6) Refresh token"
  echo "    7) Logout"
  echo ""
  echo "  USERS:"
  echo "    8) Get user profile"
  echo "    9) Get user games (paginated)"
  echo ""
  echo "  GAMES:"
  echo "   10) Get finished game"
  echo "   11) Download PGN"
  echo ""
  echo "  LEADERBOARD:"
  echo "   12) Blitz leaderboard"
  echo "   13) Bullet leaderboard"
  echo "   14) Rapid leaderboard"
  echo ""
  echo "  TESTING:"
  echo "   15) Validation error tests"
  echo "   16) WebSocket guide"
  echo "   17) Full auth flow test"
  echo ""
  echo "   0) Exit"
  echo "=========================================="
  echo -n "Select option: "
}

# Main
if [[ $# -gt 0 ]]; then
  case "$1" in
    health) test_health ;;
    metrics) test_metrics ;;
    register) test_register ;;
    login) test_login ;;
    guest) test_guest ;;
    refresh) test_refresh ;;
    logout) test_logout ;;
    user) test_get_user "${2:-}" ;;
    games) test_get_user_games "${2:-}" "${3:-}" "${4:-}" ;;
    game) test_get_game "${2:-}" ;;
    pgn) test_get_pgn "${2:-}" ;;
    leaderboard) test_leaderboard "${2:-blitz}" ;;
    validation) test_validation_errors ;;
    ws) test_websocket ;;
    full) test_full_flow ;;
    *) echo "Unknown command: $1"; exit 1 ;;
  esac
  exit 0
fi

# Interactive menu
while true; do
  show_menu
  read -r choice
  case $choice in
    1) test_health ;;
    2) test_metrics ;;
    3) test_register ;;
    4) test_login ;;
    5) test_guest ;;
    6) test_refresh ;;
    7) test_logout ;;
    8) read -p "User ID (or Enter for current): " uid; test_get_user "${uid:-$USER_ID}" ;;
    9) read -p "User ID (or Enter for current): " uid; read -p "Cursor (optional): " cur; read -p "Limit (default 20): " lim; test_get_user_games "${uid:-$USER_ID}" "$cur" "${lim:-20}" ;;
    10) read -p "Game ID (or Enter for current): " gid; test_get_game "${gid:-$GAME_ID}" ;;
    11) read -p "Game ID (or Enter for current): " gid; test_get_pgn "${gid:-$GAME_ID}" ;;
    12) test_leaderboard blitz ;;
    13) test_leaderboard bullet ;;
    14) test_leaderboard rapid ;;
    15) test_validation_errors ;;
    16) test_websocket ;;
    17) test_full_flow ;;
    0) log "Bye!"; exit 0 ;;
    *) fail "Invalid option" ;;
  esac
  echo ""
  read -p "Press Enter to continue..."
done