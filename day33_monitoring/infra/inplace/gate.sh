#!/bin/sh
# OpenSSH executes this forced command for the dedicated day33-ci key.
# The original command string is not interpreted; only the exact literal
# day33-deploy-v1 is accepted. The protected deploy receives stdin only.
[ "$#" -eq 0 ] || exit 126
case ${SSH_ORIGINAL_COMMAND-} in
    day33-deploy-v1) ;;
    *) exit 126 ;;
esac

exec /usr/bin/env -i /usr/bin/sudo -n -- /opt/second-brain/inplace/deploy.sh
