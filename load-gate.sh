#!/usr/bin/env bash
# Load average gate check, sourced by the justfile recipes.
#
# Reads the 1-minute load average from /proc/loadavg and compares it to
# OVERSOLVED_MAX_LOAD from the environment. When the threshold is set and
# the load is at or above it, load_check waits (polling every 10 seconds)
# until the load drops below the threshold. When the threshold is unset
# or malformed, it allows the gate immediately.
#
# This prevents starting heavy gates on an already-busy machine by waiting
# for the load to settle. Set OVERSOLVED_MAX_LOAD_WAIT to control the maximum
# wait time in seconds. Unset or 0 means wait indefinitely; a positive value
# is the timeout in seconds. If the wait timeout is reached, the gate is refused.
#
# Returns 0 if the gate may start, 1 if it should be refused.
#
# Tests override two seams after sourcing this file: load_gate_avg supplies
# the load reading and load_gate_sleep performs the wait between polls.

# The 1-minute load average, empty when it cannot be read. Its own function
# so tests can substitute a fixed load after sourcing this file.
load_gate_avg() {
  cut -d' ' -f1 /proc/loadavg 2>/dev/null
}

# Wait between polls. Its own function so tests can replace the wait after
# sourcing this file without changing the poll arithmetic.
load_gate_sleep() {
  sleep "$1"
}

load_check() {
  local threshold="${OVERSOLVED_MAX_LOAD:-}"

  # No threshold set, nothing to guard against.
  [ -n "$threshold" ] || return 0

  # A malformed threshold is a machine-setting typo: warn once and let the
  # gate run, the same policy OVERSOLVED_CPUS follows. It also keeps the
  # value out of the awk program below as anything but a number.
  # Accept: 5, 12, 1.5, 0.5. Reject: ., .5, 5., 1.2.3, abc, -1, " 5".
  case "$threshold" in
    *[!0-9.]*|*.*.*|.|.*|*.)
      echo "warning: ignoring OVERSOLVED_MAX_LOAD=$threshold, it is not a number" >&2
      return 0
      ;;
  esac

  # Maximum wait time in seconds. Unset or 0 means wait indefinitely.
  # Validate: must be a non-negative integer, or fall back to 600.
  local max_wait="${OVERSOLVED_MAX_LOAD_WAIT:-0}"
  case "$max_wait" in
    *[!0-9]*)
      echo "warning: ignoring OVERSOLVED_MAX_LOAD_WAIT=$max_wait, it is not a non-negative integer" >&2
      max_wait=600
      ;;
  esac
  local poll_interval=10  # seconds between checks
  local waited=0

  # Poll until load drops below threshold or timeout is reached
  while true; do
    local load
    load=$(load_gate_avg)

    # No readable load (missing /proc, unreadable): never block a gate on it.
    [ -n "$load" ] || return 0

    # Check if load is below threshold (gate may start)
    local over
    if command -v awk >/dev/null 2>&1; then
      over=$(awk "BEGIN {print ($load >= $threshold)}" 2>/dev/null) || over=""
    elif command -v bc >/dev/null 2>&1; then
      over=$(echo "$load >= $threshold" | bc 2>/dev/null) || over=""
    else
      return 0  # no comparator on this box: the guard cannot run, do not block
    fi

    # If load is below threshold, allow the gate
    if [ "$over" != "1" ]; then
      if [ "$waited" -gt 0 ]; then
        echo "load average dropped to $load (threshold: $threshold), proceeding after ${waited}s" >&2
      fi
      return 0
    fi

    # Load is still high, check if we've waited long enough (if timeout is set)
    if [ "$max_wait" -gt 0 ] && [ "$waited" -ge "$max_wait" ]; then
      echo "refusing: load average $load >= $threshold (OVERSOLVED_MAX_LOAD), waited ${waited}s" >&2
      return 1
    fi

    # Still waiting, inform the user and sleep
    if [ "$max_wait" -gt 0 ]; then
      echo "waiting for load to drop: $load >= $threshold (waited ${waited}s/${max_wait}s)..." >&2
    else
      echo "waiting for load to drop: $load >= $threshold (waited ${waited}s)..." >&2
    fi
    load_gate_sleep "$poll_interval"
    waited=$((waited + poll_interval))
  done
}
