#!/usr/bin/env bash
# The per-run CPU budget for the gates, sourced by the justfile recipes.
#
# `set dotenv-load` in the justfile hands every recipe the OVERSOLVED_CPUS line
# of the optional, gitignored .env at the repo root (just walks up, so a worktree
# uses the main tree's file), and an OVERSOLVED_CPUS already in the environment
# wins over it. Sourced with tool variable names, it exports each of them from
# the budget unless the caller set it already; an empty value is never exported,
# since cargo rejects one. An unset budget leaves every gate at its own default,
# and a value that is not a positive integer is ignored with one warning line: a
# bad machine setting must never fail a gate.
#
# The budget is a ceiling. budget_width lowers a requested width to it and never
# raises one, so a recipe argument still asks for its own width and the file only
# takes that away. Contract and the orchestrator rule: "Machine budget" in
# AGENTS.md.

# The budget when it is a positive integer, nothing otherwise.
budget_value() {
  local value="${OVERSOLVED_CPUS:-}"
  if [ -z "$value" ]; then
    return 1
  fi
  case "$value" in
    *[!0-9]*|0*)
      echo "warning: ignoring OVERSOLVED_CPUS=$value, it is not a positive integer" >&2
      return 1
      ;;
  esac
  echo "$value"
}

# Give each named tool limit the budget unless the caller set it already.
budget_export() {
  local budget name
  budget=$(budget_value) || return 0
  for name in "$@"; do
    if [ -z "${!name:-}" ]; then
      export "$name=$budget"
    fi
  done
}

# A requested width clamped to the budget, and to budget - reserve when cores
# are held back for another process (the vitest fork the fuzz pool runs under).
budget_width() {
  local want="${1:-$2}"
  local reserve="${3:-0}"
  local budget limit
  budget=$(budget_value) || { echo "$want"; return 0; }
  limit=$((budget - reserve))
  [ "$limit" -ge 1 ] || limit=1
  [ "$want" -gt "$limit" ] && want="$limit"
  echo "$want"
}

if [ "$#" -gt 0 ]; then
  budget_export "$@"
fi
