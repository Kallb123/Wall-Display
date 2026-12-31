#!/usr/bin/env bash
# Tests for wallcal-power-meter and install.sh. Needs no root and no Pi: vcgencmd is a fake that prints a file.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(dirname "$here")
meter=$src/wallcal-power-meter

tmp=$(mktemp -d)
pid=''
cleanup() {
  [[ -z $pid ]] || kill "$pid" 2>/dev/null || true
  rm -rf "${tmp:?}"
}
trap cleanup EXIT

passed=0
failed=0
assert_eq() { # name expected actual
  if [[ $2 == "$3" ]]; then
    printf 'ok - %s\n' "$1"
    passed=$((passed + 1))
  else
    printf 'not ok - %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
    failed=$((failed + 1))
  fi
}
exists() { if [[ -e $1 ]]; then echo yes; else echo no; fi; }

mkdir -p "$tmp/bin"
cat >"$tmp/bin/vcgencmd" <<FAKE
#!/usr/bin/env bash
[[ \$* == pmic_read_adc ]] || exit 1
cat '$tmp/readings'
FAKE
chmod 755 "$tmp/bin/vcgencmd"
export PATH="$tmp/bin:$PATH"
export WALLCAL_POWER_STATE_DIR=$tmp/state WALLCAL_POWER_UPTIME_PATH=$tmp/uptime WALLCAL_POWER_SAMPLE_SECONDS=0.05
echo '3600.12 7000.00' >"$tmp/uptime"

core() { # amps: one supply at 1 V, so amps are watts
  printf ' VDD_CORE_A current(7)=%sA\n VDD_CORE_V volt(15)=1.00000000V\n' "$1" >"$tmp/readings.new"
  mv "$tmp/readings.new" "$tmp/readings"
}
value() { sed -n "s/^$1=//p" "$tmp/state/status" 2>/dev/null || true; }
# Waits up to 5 seconds for the running meter to write this figure.
wait_for() { # milliwatts
  local _
  for _ in {1..100}; do
    [[ $(value milliwatts) == "$1" ]] && return 0
    sleep 0.05
  done
}

# 1. A real Pi 5's readings (from github.com/jfikar/RPi5-power): 12 supplies, and two voltages with no current.
cat >"$tmp/readings" <<'READINGS'
 3V7_WL_SW_A current(0)=0.00000000A
   3V3_SYS_A current(1)=0.06245952A
   1V8_SYS_A current(2)=0.16102850A
  DDR_VDD2_A current(3)=0.00780744A
  DDR_VDDQ_A current(4)=0.00000000A
   1V1_SYS_A current(5)=0.17566740A
    0V8_SW_A current(6)=0.32791250A
  VDD_CORE_A current(7)=10.87674000A
   3V3_DAC_A current(17)=0.00036630A
   3V3_ADC_A current(18)=0.00042735A
   0V8_AON_A current(16)=0.00579975A
      HDMI_A current(22)=0.01367520A
 3V7_WL_SW_V volt(8)=3.79999600V
   3V3_SYS_V volt(9)=3.30632200V
   1V8_SYS_V volt(10)=1.79828900V
  DDR_VDD2_V volt(11)=1.10292900V
  DDR_VDDQ_V volt(12)=0.60476130V
   1V1_SYS_V volt(13)=1.10439400V
    0V8_SW_V volt(14)=0.80256330V
  VDD_CORE_V volt(15)=0.89745940V
   3V3_DAC_V volt(20)=3.30494200V
   3V3_ADC_V volt(21)=3.30219400V
   0V8_AON_V volt(19)=0.79736190V
      HDMI_V volt(23)=5.07056000V
     EXT5V_V volt(24)=5.06788000V
      BATT_V volt(25)=3.01110800V
READINGS
assert_eq "adds up the 12 supplies" 10800 "$("$meter" --once)"

# 2. Not a Pi 5, or nothing to add up.
echo 'error=1 error_msg="Command not registered"' >"$tmp/readings"
rc=0
"$meter" --once >/dev/null 2>&1 || rc=$?
assert_eq "no power chip fails" 1 "$rc"
rc=0
"$meter" --nope >/dev/null 2>&1 || rc=$?
assert_eq "an unknown option is refused" 2 "$rc"

# 3. The service: nothing is written until there is a reading, then the average, which moves on as old ones drop out.
"$meter" >"$tmp/log" 2>&1 &
pid=$!
sleep 0.5
assert_eq "nothing is written without a reading" no "$(exists "$tmp/state/status")"
assert_eq "it says why once" 1 "$(grep -c "Can't read the power chip" "$tmp/log")"
core 2
wait_for 2000
assert_eq "writes the figure" 2000 "$(value milliwatts)"
assert_eq "writes the uptime" 3600 "$(value uptime)"
core 4
wait_for 4000
assert_eq "old readings drop out of the average" 4000 "$(value milliwatts)"
kill "$pid"
wait "$pid" 2>/dev/null || true
pid=''

# 4. The average itself: two readings of 1 W and 3 W, from a fake that changes after its first call.
cat >"$tmp/bin/vcgencmd" <<FAKE
#!/usr/bin/env bash
amps=3
[[ -e '$tmp/called' ]] || amps=1
touch '$tmp/called'
[[ ! -e '$tmp/two' ]] || exit 1
[[ \$amps == 1 ]] || touch '$tmp/two'
printf 'X_A current(0)=%s.0A\nX_V volt(1)=1.0V\n' "\$amps"
FAKE
rm -f "$tmp/state/status"
"$meter" >"$tmp/log" 2>&1 &
pid=$!
wait_for 2000
assert_eq "averages its readings" 2000 "$(value milliwatts)"
kill "$pid"
wait "$pid" 2>/dev/null || true
pid=''

# 5. install.sh
"$src/install.sh" --target "$tmp/root" >/dev/null
assert_eq "installs the script" yes "$(exists "$tmp/root/usr/local/bin/wallcal-power-meter")"
assert_eq "installs the service" yes "$(exists "$tmp/root/etc/systemd/system/wallcal-power-meter.service")"
"$src/install.sh" --target "$tmp/root" --uninstall >/dev/null
assert_eq "uninstalls the script" no "$(exists "$tmp/root/usr/local/bin/wallcal-power-meter")"
assert_eq "uninstalls the service" no "$(exists "$tmp/root/etc/systemd/system/wallcal-power-meter.service")"

printf '\n%s passed, %s failed\n' "$passed" "$failed"
((failed == 0))
