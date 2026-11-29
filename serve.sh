#!/usr/bin/env bash
set -euo pipefail

PORT="${1:-8000}"

echo "Serving 1RM Lift Calculator at http://localhost:${PORT}"
echo "Press Ctrl+C to stop."

python3 -m http.server "${PORT}"
