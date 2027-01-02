#!/bin/sh
# #165: the config is user state, not a package file. Restore the pre-upgrade
# copy if the ownership handover removed it; create it from the packaged
# default only when there is none (first install).
C=/etc/config/wanguard-antidpi
T=/tmp/.wanguard-antidpi.conf.upgrade
if [ ! -f "$C" ] && [ -f "$T" ]; then
	cp -p "$T" "$C"
elif [ ! -f "$C" ]; then
	cp /usr/share/wanguard-antidpi/config.default "$C"
	chmod 644 "$C"
fi
rm -f "$T"
# the stale default a conffile-era upgrade left behind (never user state)
rm -f "$C.apk-new"
exit 0