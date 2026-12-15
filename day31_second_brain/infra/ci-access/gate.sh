#!/bin/sh
# OpenSSH supplies the original command; the protocol payload stays on stdin.
[ "$#" -eq 0 ] || exit 126
case ${SSH_ORIGINAL_COMMAND-} in
    day31-deploy-v1) ;;
    *) exit 126 ;;
esac

exec /usr/bin/env -i /usr/bin/sudo -n -- /opt/second-brain/deploy.sh
