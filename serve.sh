#!/usr/bin/env bash
set -euo pipefail

PORT="${1:-8000}"

echo "Serving Lift Calculator at http://localhost:${PORT}"
echo "Press Ctrl+C to stop."

python3 -m http.server "${PORT}"
