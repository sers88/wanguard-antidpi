# shellcheck shell=sh
# Sourced by the container test scripts. Shadows `apk` with a retrying
# wrapper: CI runners intermittently fail to fetch from the OpenWrt feed
# (`wget: exited with error 4`), which has nothing to do with the code under
# test. Only fetching subcommands are retried; the rest pass straight through.
#   APK_RETRIES  attempts in total (default 5)
#   APK_BACKOFF  first pause in seconds, doubled after each failure (default 3)

apk() {
	case "$1" in
	add | update | upgrade | fetch) ;;
	*)
		command apk "$@"
		return
		;;
	esac
	_apk_n=1
	_apk_max=${APK_RETRIES:-5}
	_apk_wait=${APK_BACKOFF:-3}
	while :; do
		command apk "$@" && return 0
		_apk_rc=$?
		[ "$_apk_n" -ge "$_apk_max" ] && {
			echo "apk-retry: 'apk $*' failed after $_apk_n attempts (rc=$_apk_rc)" >&2
			return "$_apk_rc"
		}
		echo "apk-retry: 'apk $*' rc=$_apk_rc, attempt $_apk_n/$_apk_max, retry in ${_apk_wait}s" >&2
		sleep "$_apk_wait"
		_apk_n=$((_apk_n + 1))
		_apk_wait=$((_apk_wait * 2))
	done
}
