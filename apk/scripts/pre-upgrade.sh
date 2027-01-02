#!/bin/sh
# #165: up to 1.0.9-r8 the package OWNED /etc/config/wanguard-antidpi (every
# upgrade left a .apk-new). From r9 the file is user state; keep a copy across
# the ownership handover in case apk drops the formerly owned file.
[ -f /etc/config/wanguard-antidpi ] && cp -p /etc/config/wanguard-antidpi /tmp/.wanguard-antidpi.conf.upgrade
exit 0