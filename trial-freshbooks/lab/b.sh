#!/bin/bash
# b.sh CMD...: run in the cure tree with the pinned toolchain
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack"; cd ${TREE:-$HOME/cure}; exec "$@"
