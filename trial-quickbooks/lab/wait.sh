#!/bin/bash
# wait.sh FILE [SECONDS]   waits until FILE exists (an agent writes it when its day is done)
for i in $(seq 1 "${2:-110}"); do [ -e "$1" ] && echo "there after $i s" && exit 0; sleep 1; done; echo "not yet: $1"; ls -t /root/office/to-dana/* | head -5; tail -1 /root/play/door.jsonl | cut -c1-200
